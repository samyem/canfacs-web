/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runMembershipRenewalJob } from './membershipRenewal';

vi.mock('./db', () => ({
	getGeneralMembersForRenewal: vi.fn(),
	updateMemberBilling: vi.fn(),
	createMembershipPayment: vi.fn()
}));

vi.mock('./email', () => ({
	sendRenewalReminderEmail: vi.fn(async () => ({ success: true })),
	sendCardExpiringEmail: vi.fn(async () => ({ success: true })),
	sendRenewalSuccessEmail: vi.fn(async () => ({ success: true })),
	sendMembershipOnHoldEmail: vi.fn(async () => ({ success: true }))
}));

vi.mock('./square', () => ({
	processSquarePayment: vi.fn()
}));

import * as dbModule from './db';
import * as emailModule from './email';
import * as squareModule from './square';

describe('Membership Renewal Job', () => {
	const now = new Date('2027-06-15T12:00:00Z');

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('sends renewal reminder email when expiry is within 14 days and card is valid', async () => {
		vi.mocked(dbModule.getGeneralMembersForRenewal).mockResolvedValueOnce([
			{
				id: 'mem_1',
				email: 'member1@example.com',
				full_name: 'Member One',
				membership_type: 'general',
				membership_fee_status: 'paid',
				membership_expires_at: '2027-06-25T12:00:00Z',
				square_customer_id: 'cust_1',
				square_card_id: 'ccof_1',
				card_brand: 'VISA',
				card_last4: '1111',
				card_exp_month: 12,
				card_exp_year: 2029,
				auto_renew: 1,
				status: 'approved',
				role: 'member',
				created_at: '2026-06-25T12:00:00Z',
				approved_at: '2026-06-25T12:00:00Z',
				password_hash: null,
				phone: null,
				profession: null,
				city: null,
				province: null,
				bio: null
			}
		]);

		const res = await runMembershipRenewalJob({}, undefined, { now });

		expect(res.remindersSent).toBe(1);
		expect(res.cardExpiryAlerts).toBe(0);
		expect(emailModule.sendRenewalReminderEmail).toHaveBeenCalledTimes(1);
		expect(dbModule.updateMemberBilling).toHaveBeenCalledWith(
			expect.anything(),
			'mem_1',
			expect.objectContaining({ renewal_reminder_sent_at: now.toISOString() })
		);
	});

	it('sends card expiring alert when saved card will be expired at upcoming renewal', async () => {
		vi.mocked(dbModule.getGeneralMembersForRenewal).mockResolvedValueOnce([
			{
				id: 'mem_2',
				email: 'member2@example.com',
				full_name: 'Member Two',
				membership_type: 'general',
				membership_fee_status: 'paid',
				membership_expires_at: '2027-06-25T12:00:00Z',
				square_customer_id: 'cust_2',
				square_card_id: 'ccof_2',
				card_brand: 'MASTERCARD',
				card_last4: '2222',
				card_exp_month: 5,
				card_exp_year: 2027, // Expired before June 2027 renewal
				auto_renew: 1,
				status: 'approved',
				role: 'member',
				created_at: '2026-06-25T12:00:00Z',
				approved_at: '2026-06-25T12:00:00Z',
				password_hash: null,
				phone: null,
				profession: null,
				city: null,
				province: null,
				bio: null
			}
		]);

		const res = await runMembershipRenewalJob({}, undefined, { now });

		expect(res.cardExpiryAlerts).toBe(1);
		expect(res.remindersSent).toBe(0);
		expect(emailModule.sendCardExpiringEmail).toHaveBeenCalledTimes(1);
		expect(dbModule.updateMemberBilling).toHaveBeenCalledWith(
			expect.anything(),
			'mem_2',
			expect.objectContaining({ card_expiry_alert_sent_at: now.toISOString() })
		);
	});

	it('auto-charges $10 CAD card on file when due and extends expiry by 1 year', async () => {
		vi.mocked(dbModule.getGeneralMembersForRenewal).mockResolvedValueOnce([
			{
				id: 'mem_3',
				email: 'member3@example.com',
				full_name: 'Member Three',
				membership_type: 'general',
				membership_fee_status: 'paid',
				membership_expires_at: '2027-06-14T12:00:00Z', // Due!
				square_customer_id: 'cust_3',
				square_card_id: 'ccof_3',
				card_brand: 'VISA',
				card_last4: '3333',
				card_exp_month: 12,
				card_exp_year: 2029,
				auto_renew: 1,
				status: 'approved',
				role: 'member',
				created_at: '2026-06-14T12:00:00Z',
				approved_at: '2026-06-14T12:00:00Z',
				password_hash: null,
				phone: null,
				profession: null,
				city: null,
				province: null,
				bio: null
			}
		]);

		vi.mocked(squareModule.processSquarePayment).mockResolvedValueOnce({
			success: true,
			paymentId: 'sq_ren_3',
			status: 'COMPLETED',
			receiptUrl: 'https://squareup.com/receipt/ren3',
			amount: 10,
			currency: 'CAD'
		});

		const res = await runMembershipRenewalJob({}, undefined, { now });

		expect(res.renewed).toBe(1);
		expect(res.putOnHold).toBe(0);
		expect(squareModule.processSquarePayment).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceId: 'ccof_3',
				customerId: 'cust_3',
				amountCAD: 10
			})
		);
		expect(dbModule.createMembershipPayment).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				member_id: 'mem_3',
				amount: 10,
				payment_method: 'square_auto_renewal',
				status: 'completed'
			})
		);
		expect(emailModule.sendRenewalSuccessEmail).toHaveBeenCalledTimes(1);
	});

	it('puts membership on hold and emails member if auto-renewal charge fails', async () => {
		vi.mocked(dbModule.getGeneralMembersForRenewal).mockResolvedValueOnce([
			{
				id: 'mem_4',
				email: 'member4@example.com',
				full_name: 'Member Four',
				membership_type: 'general',
				membership_fee_status: 'paid',
				membership_expires_at: '2027-06-14T12:00:00Z',
				square_customer_id: 'cust_4',
				square_card_id: 'ccof_4',
				card_brand: 'VISA',
				card_last4: '4444',
				card_exp_month: 12,
				card_exp_year: 2029,
				auto_renew: 1,
				status: 'approved',
				role: 'member',
				created_at: '2026-06-14T12:00:00Z',
				approved_at: '2026-06-14T12:00:00Z',
				password_hash: null,
				phone: null,
				profession: null,
				city: null,
				province: null,
				bio: null
			}
		]);

		vi.mocked(squareModule.processSquarePayment).mockRejectedValueOnce(
			new Error('Insufficient funds')
		);

		const res = await runMembershipRenewalJob({}, undefined, { now });

		expect(res.putOnHold).toBe(1);
		expect(res.renewed).toBe(0);
		expect(dbModule.updateMemberBilling).toHaveBeenCalledWith(
			expect.anything(),
			'mem_4',
			{ membership_fee_status: 'on_hold' }
		);
		expect(emailModule.sendMembershipOnHoldEmail).toHaveBeenCalledTimes(1);
	});

	it('puts membership on hold and sends card expiry + on-hold emails if card is already expired at renewal', async () => {
		vi.mocked(dbModule.getGeneralMembersForRenewal).mockResolvedValueOnce([
			{
				id: 'mem_5',
				email: 'member5@example.com',
				full_name: 'Member Five',
				membership_type: 'general',
				membership_fee_status: 'paid',
				membership_expires_at: '2027-06-14T12:00:00Z',
				square_customer_id: 'cust_5',
				square_card_id: 'ccof_5',
				card_brand: 'VISA',
				card_last4: '5555',
				card_exp_month: 5,
				card_exp_year: 2027, // Expired in May 2027
				auto_renew: 1,
				status: 'approved',
				role: 'member',
				created_at: '2026-06-14T12:00:00Z',
				approved_at: '2026-06-14T12:00:00Z',
				password_hash: null,
				phone: null,
				profession: null,
				city: null,
				province: null,
				bio: null
			}
		]);

		const res = await runMembershipRenewalJob({}, undefined, { now });

		expect(res.putOnHold).toBe(1);
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.updateMemberBilling).toHaveBeenCalledWith(
			expect.anything(),
			'mem_5',
			{ membership_fee_status: 'on_hold' }
		);
		expect(emailModule.sendCardExpiringEmail).toHaveBeenCalledTimes(1);
		expect(emailModule.sendMembershipOnHoldEmail).toHaveBeenCalledTimes(1);
	});
});
