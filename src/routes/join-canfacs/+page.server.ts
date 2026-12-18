import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	createMember,
	createMembershipPayment,
	getAdminEmails,
	getDb,
	getMemberByEmail
} from '$lib/server/db';
import {
	sendNewMemberAdminNotificationEmail,
	sendPendingMemberConfirmationEmail
} from '$lib/server/email';
import { validateMembershipSubmission } from '$lib/server/spamFilter';
import { checkRegistrationRateLimit } from '$lib/server/rateLimit';
import {
	createSquareCardOnFile,
	createSquareCustomer,
	getOrFetchLocationId,
	getSquareConfig,
	processSquarePayment
} from '$lib/server/square';
import {
	calculateAnnualExpiryIso,
	GENERAL_MEMBERSHIP_FEE_CAD,
	LIFE_EXCLUSIVE_BENEFITS,
	LIFE_MEMBERSHIP_FEE_CAD,
	SHARED_MEMBERSHIP_BENEFITS
} from '$lib/server/membership';

export const load: PageServerLoad = async ({ platform, url }) => {
	// Generates a base64 encoded timestamp token to evaluate submission timing
	const submissionToken = btoa(Date.now().toString());
	const square = getSquareConfig(platform);

	let resolvedLocationId = square.locationId;
	if (square.isConfigured && !resolvedLocationId) {
		resolvedLocationId = await getOrFetchLocationId(square);
	}

	return {
		submissionToken,
		lifeFeeCAD: LIFE_MEMBERSHIP_FEE_CAD,
		generalFeeCAD: GENERAL_MEMBERSHIP_FEE_CAD,
		sharedBenefits: [...SHARED_MEMBERSHIP_BENEFITS],
		lifeExclusiveBenefits: [...LIFE_EXCLUSIVE_BENEFITS],
		square: {
			applicationId: square.applicationId,
			locationId: resolvedLocationId,
			isConfigured: square.isConfigured,
			isSandbox: square.isSandbox,
			sdkUrl: square.sdkUrl
		},
		prefill: {
			fullName: url.searchParams.get('name') || '',
			email: url.searchParams.get('email') || '',
			notice: url.searchParams.get('notice') || ''
		}
	};
};

export const actions: Actions = {
	default: async ({ request, platform, url, getClientAddress }) => {
		// 1. IP Rate Limiting & Throttling Check (Cloudflare Workers + Sliding Window)
		const rateLimit = await checkRegistrationRateLimit(
			{ request, platform, getClientAddress },
			{ maxRequests: 5, windowSeconds: 600 } // Max 5 attempts per 10 minutes per IP
		);

		if (!rateLimit.allowed) {
			console.warn(
				`[CANFACS Throttling] Loop attempts blocked for IP ${rateLimit.clientIp}: ${rateLimit.reason}`
			);
			return fail(429, {
				error: `Too many registration attempts from this IP address. Please wait ${rateLimit.retryAfterSeconds || 60} seconds before trying again.`
			});
		}

		const formData = await request.formData();
		const fullName = formData.get('fullName')?.toString().trim();
		const email = formData.get('email')?.toString().trim();
		const phone = formData.get('phone')?.toString().trim();
		const profession = formData.get('profession')?.toString().trim();
		const city = formData.get('city')?.toString().trim();
		const province = formData.get('province')?.toString().trim();
		const bio = formData.get('bio')?.toString().trim();
		const honeypot = formData.get('contact_preferred_website')?.toString().trim();
		const submissionStart = formData.get('_submission_start')?.toString().trim();

		const rawPlan = formData.get('membershipPlan')?.toString().trim();
		const membershipPlan: 'life' | 'general' = rawPlan === 'life' ? 'life' : 'general';
		const paymentToken = formData.get('payment_token')?.toString().trim() || '';

		const values = {
			fullName: fullName || '',
			email: email || '',
			phone: phone || '',
			profession: profession || '',
			city: city || '',
			province: province || 'BC',
			bio: bio || '',
			membershipPlan
		};

		// 2. Validate against spam payloads, HTML tags, JavaScript code, URLs, and bot traps
		const spamCheck = validateMembershipSubmission({
			fullName: fullName || '',
			email: email || '',
			phone,
			profession,
			city,
			province,
			bio,
			honeypot,
			submissionStart
		});

		if (!spamCheck.isValid) {
			console.warn(
				`[CANFACS Spam Filter] Blocked registration attempt from IP ${rateLimit.clientIp}: ${spamCheck.reason}`
			);
			return fail(400, {
				error: spamCheck.isSpam
					? 'Unusual activity detected in registration submission. HTML tags, JavaScript code, external links, and automated submissions are strictly prohibited.'
					: spamCheck.reason || 'Invalid form submission.',
				values
			});
		}

		if (!fullName || !email) {
			return fail(400, {
				error: 'Full Name and Email are required fields.',
				values
			});
		}

		const db = getDb(platform);
		const existing = await getMemberByEmail(db, email);
		if (existing) {
			return fail(400, {
				error: 'An application or member account already exists with this email address.',
				values
			});
		}

		if (!paymentToken) {
			return fail(400, {
				error: 'Please enter your payment card details before submitting your membership application.',
				values
			});
		}

		// 3. Process Square payment (Life $100 one-time OR General $10/yr with Card on File)
		const now = new Date();
		const nowIso = now.toISOString();
		const amountCAD =
			membershipPlan === 'life' ? LIFE_MEMBERSHIP_FEE_CAD : GENERAL_MEMBERSHIP_FEE_CAD;

		let membershipExpiresAt: string | null = null;
		let squarePaymentId: string | null = null;
		let squareReceiptUrl: string | null = null;
		let squareCustomerId: string | null = null;
		let squareCardId: string | null = null;
		let cardBrand: string | null = null;
		let cardLast4: string | null = null;
		let cardExpMonth: number | null = null;
		let cardExpYear: number | null = null;

		try {
			if (membershipPlan === 'life') {
				const paymentResult = await processSquarePayment({
					platform,
					sourceId: paymentToken,
					amountCAD: LIFE_MEMBERSHIP_FEE_CAD,
					donorName: fullName,
					email,
					note: `CANFACS Life Membership ($${LIFE_MEMBERSHIP_FEE_CAD} CAD) - ${fullName}`,
					referenceId: `membership:life:${email.slice(0, 23)}`,
					idempotencyKey: `life_${crypto.randomUUID()}`
				});
				squarePaymentId = paymentResult.paymentId;
				squareReceiptUrl = paymentResult.receiptUrl || null;
				membershipExpiresAt = null;
			} else {
				const customer = await createSquareCustomer({
					platform,
					fullName,
					email,
					phone
				});
				squareCustomerId = customer.customerId;

				const savedCard = await createSquareCardOnFile({
					platform,
					sourceId: paymentToken,
					customerId: squareCustomerId,
					cardholderName: fullName
				});
				squareCardId = savedCard.cardId;
				cardBrand = savedCard.cardBrand;
				cardLast4 = savedCard.last4;
				cardExpMonth = savedCard.expMonth;
				cardExpYear = savedCard.expYear;

				const paymentResult = await processSquarePayment({
					platform,
					sourceId: squareCardId,
					customerId: squareCustomerId,
					amountCAD: GENERAL_MEMBERSHIP_FEE_CAD,
					donorName: fullName,
					email,
					note: `CANFACS General Membership ($${GENERAL_MEMBERSHIP_FEE_CAD} CAD/yr) - ${fullName}`,
					referenceId: `membership:gen:${email.slice(0, 24)}`,
					idempotencyKey: `gen_${crypto.randomUUID()}`
				});
				squarePaymentId = paymentResult.paymentId;
				squareReceiptUrl = paymentResult.receiptUrl || null;
				membershipExpiresAt = calculateAnnualExpiryIso(now);
			}
		} catch (err: any) {
			console.error('Square membership payment processing error:', err);
			return fail(400, {
				error: `Payment failed: ${err?.message || 'Unable to process card payment. Please verify your card details and try again.'}`,
				values
			});
		}

		// 4. Create member and membership payment audit record
		const newMember = await createMember(db, {
			full_name: fullName,
			email,
			phone: phone || null,
			profession: profession || null,
			city: city || null,
			province: province || null,
			bio: bio || null,
			membership_type: membershipPlan,
			membership_fee_status: 'paid',
			membership_paid_at: nowIso,
			membership_expires_at: membershipExpiresAt,
			square_payment_id: squarePaymentId,
			square_receipt_url: squareReceiptUrl,
			square_customer_id: squareCustomerId,
			square_card_id: squareCardId,
			card_brand: cardBrand,
			card_last4: cardLast4,
			card_exp_month: cardExpMonth,
			card_exp_year: cardExpYear,
			auto_renew: membershipPlan === 'general' ? 1 : 0
		});

		await createMembershipPayment(db, {
			member_id: newMember.id,
			amount: amountCAD,
			currency: 'CAD',
			payment_method: membershipPlan === 'life' ? 'square_life' : 'square_subscription',
			square_payment_id: squarePaymentId,
			receipt_url: squareReceiptUrl,
			period_start: nowIso,
			period_end: membershipExpiresAt,
			status: 'completed'
		});

		// Dispatch notifications to admins and the applicant
		const adminEmails = await getAdminEmails(db);
		const reviewUrl = `${url.origin}/admin/members?tab=pending`;

		try {
			await Promise.allSettled([
				sendNewMemberAdminNotificationEmail(
					{
						applicant: newMember,
						adminEmails,
						reviewUrl
					},
					platform?.env
				),
				sendPendingMemberConfirmationEmail(
					{
						applicant: newMember
					},
					platform?.env
				)
			]);
		} catch (emailErr) {
			console.warn(
				'[CANFACS] Non-blocking error sending application notification emails:',
				emailErr
			);
		}

		return {
			success: true,
			membershipType: membershipPlan,
			amountCAD,
			paymentId: squarePaymentId,
			receiptUrl: squareReceiptUrl,
			membershipExpiresAt,
			cardLast4,
			cardBrand,
			message:
				membershipPlan === 'life'
					? `Your $${LIFE_MEMBERSHIP_FEE_CAD} CAD Life Membership payment has been processed and your application is submitted! An administrator will review your application and provide login credentials upon approval.`
					: `Your $${GENERAL_MEMBERSHIP_FEE_CAD} CAD/year General Membership subscription has been activated and your application is submitted! An administrator will review your application and provide login credentials upon approval.`
		};
	}
};
