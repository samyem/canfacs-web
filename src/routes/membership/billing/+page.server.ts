import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	createMembershipPayment,
	getDb,
	getMemberById,
	getMembershipPaymentsByMemberId,
	updateMemberBilling
} from '$lib/server/db';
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
	LIFE_MEMBERSHIP_FEE_CAD
} from '$lib/server/membership';
import { sendRenewalSuccessEmail } from '$lib/server/email';

export const load: PageServerLoad = async ({ locals, platform }) => {
	if (!locals.user) {
		throw redirect(303, '/login');
	}

	const db = getDb(platform, locals);
	const member = await getMemberById(db, locals.user.id);
	if (!member) {
		throw redirect(303, '/login');
	}

	const payments = await getMembershipPaymentsByMemberId(db, member.id);
	const square = getSquareConfig(platform);
	let resolvedLocationId = square.locationId;
	if (square.isConfigured && !resolvedLocationId) {
		resolvedLocationId = await getOrFetchLocationId(square);
	}

	return {
		member: {
			id: member.id,
			fullName: member.full_name,
			email: member.email,
			membershipType: member.membership_type || 'general',
			membershipFeeStatus: member.membership_fee_status || 'unpaid',
			membershipPaidAt: member.membership_paid_at || null,
			membershipExpiresAt: member.membership_expires_at || null,
			cardBrand: member.card_brand || null,
			cardLast4: member.card_last4 || null,
			cardExpMonth: member.card_exp_month || null,
			cardExpYear: member.card_exp_year || null,
			autoRenew: member.auto_renew !== 0 && member.auto_renew !== false,
			squareReceiptUrl: member.square_receipt_url || null
		},
		payments,
		generalFeeCAD: GENERAL_MEMBERSHIP_FEE_CAD,
		lifeFeeCAD: LIFE_MEMBERSHIP_FEE_CAD,
		square: {
			applicationId: square.applicationId,
			locationId: resolvedLocationId,
			isConfigured: square.isConfigured,
			isSandbox: square.isSandbox,
			sdkUrl: square.sdkUrl
		}
	};
};

export const actions: Actions = {
	updateCard: async ({ request, locals, platform }) => {
		if (!locals.user) {
			return fail(401, { error: 'Please sign in to manage your billing.' });
		}

		const db = getDb(platform, locals);
		const member = await getMemberById(db, locals.user.id);
		if (!member) {
			return fail(404, { error: 'Member record not found.' });
		}

		const formData = await request.formData();
		const paymentToken = formData.get('payment_token')?.toString().trim() || '';
		if (!paymentToken) {
			return fail(400, { error: 'Please enter valid card details before saving.' });
		}

		try {
			let customerId = member.square_customer_id || '';
			if (!customerId) {
				const cust = await createSquareCustomer({
					platform,
					fullName: member.full_name,
					email: member.email,
					phone: member.phone
				});
				customerId = cust.customerId;
			}

			const savedCard = await createSquareCardOnFile({
				platform,
				sourceId: paymentToken,
				customerId,
				cardholderName: member.full_name
			});

			await updateMemberBilling(db, member.id, {
				square_customer_id: customerId,
				square_card_id: savedCard.cardId,
				card_brand: savedCard.cardBrand,
				card_last4: savedCard.last4,
				card_exp_month: savedCard.expMonth,
				card_exp_year: savedCard.expYear,
				auto_renew: 1
			});

			const now = new Date();
			const isExpired =
				member.membership_expires_at && new Date(member.membership_expires_at).getTime() <= now.getTime();
			const needsCharge =
				member.membership_type !== 'life' &&
				(member.membership_fee_status === 'on_hold' ||
					member.membership_fee_status === 'unpaid' ||
					Boolean(isExpired));

			if (needsCharge) {
				const payment = await processSquarePayment({
					platform,
					sourceId: savedCard.cardId,
					customerId,
					amountCAD: GENERAL_MEMBERSHIP_FEE_CAD,
					donorName: member.full_name,
					email: member.email,
					note: `CANFACS General Membership Reactivation ($${GENERAL_MEMBERSHIP_FEE_CAD} CAD) - ${member.full_name}`,
					referenceId: `membership:react:${member.id}`.slice(0, 40),
					idempotencyKey: `react_${member.id}_${crypto.randomUUID().slice(0, 8)}`
				});

				const nowIso = now.toISOString();
				const nextExpiry = calculateAnnualExpiryIso(now);

				await updateMemberBilling(db, member.id, {
					membership_fee_status: 'paid',
					membership_paid_at: nowIso,
					membership_expires_at: nextExpiry,
					square_payment_id: payment.paymentId,
					square_receipt_url: payment.receiptUrl || null,
					renewal_reminder_sent_at: null,
					card_expiry_alert_sent_at: null
				});

				await createMembershipPayment(db, {
					member_id: member.id,
					amount: GENERAL_MEMBERSHIP_FEE_CAD,
					currency: 'CAD',
					payment_method: 'square_reactivation',
					square_payment_id: payment.paymentId,
					receipt_url: payment.receiptUrl || null,
					period_start: nowIso,
					period_end: nextExpiry,
					status: 'completed'
				});

				await sendRenewalSuccessEmail(
					{
						to: member.email,
						memberName: member.full_name,
						amountCAD: GENERAL_MEMBERSHIP_FEE_CAD,
						nextExpiryDate: nextExpiry,
						transactionId: payment.paymentId,
						receiptUrl: payment.receiptUrl
					},
					platform?.env as Record<string, any> | undefined
				).catch(() => {});

				return {
					success: true,
					message: `Card updated (${savedCard.cardBrand || 'Card'} •••• ${savedCard.last4}) and $${GENERAL_MEMBERSHIP_FEE_CAD} CAD charged to reactivate your membership!`
				};
			}

			return {
				success: true,
				message: `Your payment card on file has been updated (${savedCard.cardBrand || 'Card'} •••• ${savedCard.last4}).`
			};
		} catch (err: any) {
			console.error('Billing card update error:', err);
			return fail(400, {
				error: err?.message || 'Unable to update your card on file. Please verify your card details.'
			});
		}
	}
};
