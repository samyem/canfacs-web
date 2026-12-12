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
import { getOrFetchLocationId, getSquareConfig, processSquarePayment } from '$lib/server/square';
import {
	ANNUAL_MEMBERSHIP_FEE_CAD,
	calculateAnnualExpiryIso,
	validateHonorCode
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
		membershipFeeCAD: ANNUAL_MEMBERSHIP_FEE_CAD,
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

		const rawOption = formData.get('paymentOption')?.toString().trim();
		const paymentOption: 'square' | 'honor_code' =
			rawOption === 'honor_code' ? 'honor_code' : 'square';
		const paymentToken = formData.get('payment_token')?.toString().trim() || '';
		const honorCode = formData.get('honorCode')?.toString().trim() || '';

		const values = {
			fullName: fullName || '',
			email: email || '',
			phone: phone || '',
			profession: profession || '',
			city: city || '',
			province: province || 'BC',
			bio: bio || '',
			paymentOption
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

		// 3. Process Membership Fee ($10 CAD/year via Square) OR VIP Honor Code Waiver
		const now = new Date();
		const nowIso = now.toISOString();

		let membershipType: 'regular' | 'vip' = 'regular';
		let membershipFeeStatus: 'paid' | 'waived_vip' = 'paid';
		let membershipExpiresAt: string | null = null;
		let squarePaymentId: string | null = null;
		let squareReceiptUrl: string | null = null;

		if (paymentOption === 'honor_code') {
			const honorResult = validateHonorCode(honorCode, platform);
			if (!honorResult.valid) {
				return fail(400, {
					error: honorResult.reason || 'Invalid VIP Honor Code.',
					values
				});
			}
			membershipType = 'vip';
			membershipFeeStatus = 'waived_vip';
			membershipExpiresAt = null;
		} else {
			if (!paymentToken) {
				return fail(400, {
					error:
						'Please complete the $10 CAD card payment details before submitting, or enter a valid VIP Honor Code.',
					values
				});
			}

			try {
				const paymentResult = await processSquarePayment({
					platform,
					sourceId: paymentToken,
					amountCAD: ANNUAL_MEMBERSHIP_FEE_CAD,
					donorName: fullName,
					email,
					note: `CANFACS Annual Membership ($${ANNUAL_MEMBERSHIP_FEE_CAD} CAD) - ${fullName}`,
					referenceId: `membership:${email.slice(0, 28)}`,
					idempotencyKey: `mem_${crypto.randomUUID()}`
				});

				squarePaymentId = paymentResult.paymentId;
				squareReceiptUrl = paymentResult.receiptUrl || null;
				membershipType = 'regular';
				membershipFeeStatus = 'paid';
				membershipExpiresAt = calculateAnnualExpiryIso(now);
			} catch (err: any) {
				console.error('Square membership payment processing error:', err);
				return fail(400, {
					error: `Payment failed: ${err?.message || 'Unable to process card payment. Please verify your card details or use a valid VIP Honor Code.'}`,
					values
				});
			}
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
			membership_type: membershipType,
			membership_fee_status: membershipFeeStatus,
			membership_paid_at: nowIso,
			membership_expires_at: membershipExpiresAt,
			square_payment_id: squarePaymentId,
			square_receipt_url: squareReceiptUrl
		});

		await createMembershipPayment(db, {
			member_id: newMember.id,
			amount: paymentOption === 'honor_code' ? 0 : ANNUAL_MEMBERSHIP_FEE_CAD,
			currency: 'CAD',
			payment_method: paymentOption === 'honor_code' ? 'honor_code' : 'square',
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
			membershipType,
			paymentId: squarePaymentId,
			receiptUrl: squareReceiptUrl,
			membershipExpiresAt,
			message:
				membershipType === 'vip'
					? 'Your VIP membership application (Honor Code verified) has been submitted! An administrator will review your application and provide login credentials upon approval.'
					: `Your $${ANNUAL_MEMBERSHIP_FEE_CAD} CAD annual membership payment has been processed and your application is submitted! An administrator will review your application and provide login credentials upon approval.`
		};
	}
};
