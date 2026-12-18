import {
	createMembershipPayment,
	getGeneralMembersForRenewal,
	updateMemberBilling
} from './db';
import {
	sendCardExpiringEmail,
	sendMembershipOnHoldEmail,
	sendRenewalReminderEmail,
	sendRenewalSuccessEmail
} from './email';
import {
	calculateAnnualExpiryIso,
	GENERAL_MEMBERSHIP_FEE_CAD,
	isCardExpiredForDate
} from './membership';
import { processSquarePayment } from './square';

export interface RenewalJobResult {
	checked: number;
	remindersSent: number;
	cardExpiryAlerts: number;
	renewed: number;
	putOnHold: number;
	errors: string[];
}

function wasSentWithinDays(iso: string | null | undefined, now: Date, days: number): boolean {
	if (!iso) return false;
	const ts = Date.parse(iso);
	if (Number.isNaN(ts)) return false;
	const diffDays = (now.getTime() - ts) / 86_400_000;
	return diffDays >= 0 && diffDays < days;
}

export async function runMembershipRenewalJob(
	db: any,
	platform?: App.Platform,
	options: { origin?: string; now?: Date } = {}
): Promise<RenewalJobResult> {
	const origin = (options.origin || 'https://canfacs.org').replace(/\/+$/, '');
	const billingUrl = `${origin}/membership/billing`;
	const now = options.now || new Date();
	const nowIso = now.toISOString();
	const env = platform?.env as Record<string, any> | undefined;

	const members = await getGeneralMembersForRenewal(db);
	const result: RenewalJobResult = {
		checked: members.length,
		remindersSent: 0,
		cardExpiryAlerts: 0,
		renewed: 0,
		putOnHold: 0,
		errors: []
	};

	for (const member of members) {
		if (!member.membership_expires_at || member.membership_fee_status !== 'paid') {
			continue;
		}

		const expiresAt = new Date(member.membership_expires_at);
		if (Number.isNaN(expiresAt.getTime())) {
			continue;
		}

		const daysUntilExpiry = (expiresAt.getTime() - now.getTime()) / 86_400_000;

		try {
			// Case 1: Upcoming renewal within 14 days
			if (daysUntilExpiry > 0 && daysUntilExpiry <= 14) {
				const cardWillBeExpired = isCardExpiredForDate(
					member.card_exp_month,
					member.card_exp_year,
					expiresAt
				);

				if (cardWillBeExpired && !wasSentWithinDays(member.card_expiry_alert_sent_at, now, 20)) {
					await sendCardExpiringEmail(
						{
							to: member.email,
							memberName: member.full_name,
							renewalDate: member.membership_expires_at,
							cardBrand: member.card_brand,
							cardLast4: member.card_last4,
							expMonth: member.card_exp_month,
							expYear: member.card_exp_year,
							billingUrl
						},
						env
					);
					await updateMemberBilling(db, member.id, { card_expiry_alert_sent_at: nowIso });
					result.cardExpiryAlerts++;
				} else if (!wasSentWithinDays(member.renewal_reminder_sent_at, now, 20)) {
					await sendRenewalReminderEmail(
						{
							to: member.email,
							memberName: member.full_name,
							renewalDate: member.membership_expires_at,
							amountCAD: GENERAL_MEMBERSHIP_FEE_CAD,
							cardBrand: member.card_brand,
							cardLast4: member.card_last4,
							billingUrl
						},
						env
					);
					await updateMemberBilling(db, member.id, { renewal_reminder_sent_at: nowIso });
					result.remindersSent++;
				}
				continue;
			}

			// Case 2: Due or past expiry
			if (daysUntilExpiry <= 0) {
				const autoRenewEnabled = member.auto_renew !== 0 && member.auto_renew !== false;
				const hasCardOnFile = Boolean(member.square_customer_id && member.square_card_id);

				if (autoRenewEnabled && hasCardOnFile) {
					const cardExpiredNow = isCardExpiredForDate(
						member.card_exp_month,
						member.card_exp_year,
						now
					);

					if (cardExpiredNow) {
						await updateMemberBilling(db, member.id, { membership_fee_status: 'on_hold' });
						await Promise.allSettled([
							sendCardExpiringEmail(
								{
									to: member.email,
									memberName: member.full_name,
									renewalDate: member.membership_expires_at,
									cardBrand: member.card_brand,
									cardLast4: member.card_last4,
									expMonth: member.card_exp_month,
									expYear: member.card_exp_year,
									billingUrl
								},
								env
							),
							sendMembershipOnHoldEmail(
								{
									to: member.email,
									memberName: member.full_name,
									reason: 'your card on file has expired',
									billingUrl
								},
								env
							)
						]);
						result.putOnHold++;
						continue;
					}

					try {
						const payment = await processSquarePayment({
							platform,
							sourceId: member.square_card_id!,
							customerId: member.square_customer_id!,
							amountCAD: GENERAL_MEMBERSHIP_FEE_CAD,
							donorName: member.full_name,
							email: member.email,
							note: `CANFACS General Membership Auto-Renewal ($${GENERAL_MEMBERSHIP_FEE_CAD} CAD) - ${member.full_name}`,
							referenceId: `membership:renew:${member.id}`.slice(0, 40),
							idempotencyKey: `ren_${member.id}_${expiresAt.toISOString().slice(0, 10)}`
						});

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
							payment_method: 'square_auto_renewal',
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
							env
						);

						result.renewed++;
					} catch (payErr: any) {
						await updateMemberBilling(db, member.id, { membership_fee_status: 'on_hold' });
						await createMembershipPayment(db, {
							member_id: member.id,
							amount: GENERAL_MEMBERSHIP_FEE_CAD,
							currency: 'CAD',
							payment_method: 'square_auto_renewal',
							period_start: nowIso,
							period_end: null,
							status: 'failed'
						});
						await sendMembershipOnHoldEmail(
							{
								to: member.email,
								memberName: member.full_name,
								reason: payErr?.message || 'the automatic card charge was declined',
								billingUrl
							},
							env
						);
						result.putOnHold++;
					}
				} else {
					await updateMemberBilling(db, member.id, { membership_fee_status: 'on_hold' });
					await sendMembershipOnHoldEmail(
						{
							to: member.email,
							memberName: member.full_name,
							reason: !hasCardOnFile
								? 'no payment card is on file'
								: 'automatic renewal is disabled',
							billingUrl
						},
						env
					);
					result.putOnHold++;
				}
			}
		} catch (err: any) {
			result.errors.push(`${member.email}: ${err?.message || 'Unknown renewal error'}`);
		}
	}

	return result;
}
