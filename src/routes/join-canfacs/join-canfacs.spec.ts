/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { actions } from './+page.server';
import { resetRateLimitStore } from '$lib/server/rateLimit';

vi.mock('$lib/server/db', () => ({
	getDb: vi.fn(() => ({})),
	getMemberByEmail: vi.fn(),
	createMember: vi.fn(),
	createMembershipPayment: vi.fn(),
	getAdminEmails: vi.fn(() => ['admin@canfacs.org'])
}));

vi.mock('$lib/server/email', () => ({
	sendNewMemberAdminNotificationEmail: vi.fn(),
	sendPendingMemberConfirmationEmail: vi.fn()
}));

vi.mock('$lib/server/square', () => ({
	getSquareConfig: vi.fn(() => ({
		applicationId: 'sandbox-sq0idb-test',
		accessToken: 'test-token',
		locationId: 'loc-123',
		isSandbox: true,
		isConfigured: true,
		baseUrl: 'https://connect.squareupsandbox.com',
		sdkUrl: 'https://sandbox.web.squarecdn.com/v1/square.js'
	})),
	getOrFetchLocationId: vi.fn(async () => 'loc-123'),
	processSquarePayment: vi.fn(),
	createSquareCustomer: vi.fn(),
	createSquareCardOnFile: vi.fn()
}));

import * as dbModule from '$lib/server/db';
import * as emailModule from '$lib/server/email';
import * as squareModule from '$lib/server/square';

describe('Join CANFACS Action Anti-Spam, Life ($100) & General ($10/yr) Subscription Tests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetRateLimitStore();
	});

	function createFormRequest(fields: Record<string, string>, clientIp = '198.51.100.1') {
		const form = new FormData();
		for (const [key, val] of Object.entries(fields)) {
			form.append(key, val);
		}

		const request = new Request('https://canfacs.org/join-canfacs', {
			method: 'POST',
			body: form,
			headers: {
				'cf-connecting-ip': clientIp
			}
		});

		return {
			request,
			platform: undefined,
			url: new URL('https://canfacs.org/join-canfacs'),
			getClientAddress: () => clientIp
		};
	}

	it('blocks spam submission with HTML tags in fullName without calling DB or Square', async () => {
		const event = createFormRequest({
			fullName: '<script>alert("xss")</script> Bad Spammer',
			email: 'spammer@spam.org',
			bio: 'Real human applicant bio here'
		});

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('Unusual activity detected');
		expect(dbModule.createMember).not.toHaveBeenCalled();
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
	});

	it('blocks spam submission containing JavaScript in bio', async () => {
		const event = createFormRequest({
			fullName: 'Spam Bot',
			email: 'bot@spam.xyz',
			bio: 'Visit us now! <img src="x" onerror="alert(document.cookie)"/>'
		});

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('Unusual activity detected');
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});

	it('traps automated bots filling the honeypot field', async () => {
		const event = createFormRequest({
			fullName: 'Honest Looking Bot',
			email: 'bot@automated-traffic.com',
			contact_preferred_website: 'https://spam-affiliate.com'
		});

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('Unusual activity detected');
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});

	it('blocks loop tries from the same IP with HTTP 429 rate limit error', async () => {
		const clientIp = '203.0.113.88';

		for (let i = 0; i < 5; i++) {
			const event = createFormRequest(
				{
					fullName: '<script>alert(1)</script>',
					email: `spam${i}@test.com`
				},
				clientIp
			);
			await actions.default(event as any);
		}

		const loopEvent = createFormRequest(
			{
				fullName: 'Legitimate Person',
				email: 'person@example.com'
			},
			clientIp
		);

		const result: any = await actions.default(loopEvent as any);

		expect(result.status).toBe(429);
		expect(result.data.error).toContain('Too many registration attempts');
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});

	it('processes $100 CAD Life Membership one-time Square payment', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);
		vi.mocked(squareModule.processSquarePayment).mockResolvedValueOnce({
			success: true,
			paymentId: 'sq_life_100',
			status: 'COMPLETED',
			receiptUrl: 'https://squareup.com/receipt/life100',
			amount: 100,
			currency: 'CAD'
		});
		vi.mocked(dbModule.createMember).mockResolvedValueOnce({
			id: 'mem_life_1',
			full_name: 'Sita Gurung',
			email: 'sita.gurung@example.com',
			membership_type: 'life',
			membership_fee_status: 'paid'
		} as any);

		const event = createFormRequest(
			{
				fullName: 'Sita Gurung',
				email: 'sita.gurung@example.com',
				membershipPlan: 'life',
				payment_token: 'cnon:card-nonce-life',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.200'
		);

		const result: any = await actions.default(event as any);

		expect(result.success).toBe(true);
		expect(result.membershipType).toBe('life');
		expect(result.amountCAD).toBe(100);
		expect(squareModule.createSquareCustomer).not.toHaveBeenCalled();
		expect(squareModule.processSquarePayment).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceId: 'cnon:card-nonce-life',
				amountCAD: 100,
				email: 'sita.gurung@example.com'
			})
		);
		expect(dbModule.createMember).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				email: 'sita.gurung@example.com',
				membership_type: 'life',
				membership_fee_status: 'paid',
				membership_expires_at: null,
				auto_renew: 0
			})
		);
		expect(dbModule.createMembershipPayment).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				member_id: 'mem_life_1',
				amount: 100,
				payment_method: 'square_life'
			})
		);
	});

	it('processes $10 CAD/yr General Membership with Square Customer, Card on File, and charge', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);
		vi.mocked(squareModule.createSquareCustomer).mockResolvedValueOnce({
			customerId: 'cust_abc'
		});
		vi.mocked(squareModule.createSquareCardOnFile).mockResolvedValueOnce({
			cardId: 'ccof_xyz',
			cardBrand: 'VISA',
			last4: '4242',
			expMonth: 12,
			expYear: 2028
		});
		vi.mocked(squareModule.processSquarePayment).mockResolvedValueOnce({
			success: true,
			paymentId: 'sq_gen_10',
			status: 'COMPLETED',
			receiptUrl: 'https://squareup.com/receipt/gen10',
			amount: 10,
			currency: 'CAD'
		});
		vi.mocked(dbModule.createMember).mockResolvedValueOnce({
			id: 'mem_gen_1',
			full_name: 'Pooja Sharma',
			email: 'pooja.sharma@example.com',
			membership_type: 'general',
			membership_fee_status: 'paid'
		} as any);

		const event = createFormRequest(
			{
				fullName: 'Pooja Sharma',
				email: 'pooja.sharma@example.com',
				phone: '604-555-1234',
				membershipPlan: 'general',
				payment_token: 'cnon:card-nonce-gen',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.201'
		);

		const result: any = await actions.default(event as any);

		expect(result.success).toBe(true);
		expect(result.membershipType).toBe('general');
		expect(result.amountCAD).toBe(10);
		expect(result.cardLast4).toBe('4242');
		expect(squareModule.createSquareCustomer).toHaveBeenCalledTimes(1);
		expect(squareModule.createSquareCardOnFile).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceId: 'cnon:card-nonce-gen',
				customerId: 'cust_abc'
			})
		);
		expect(squareModule.processSquarePayment).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceId: 'ccof_xyz',
				customerId: 'cust_abc',
				amountCAD: 10
			})
		);
		expect(dbModule.createMember).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				email: 'pooja.sharma@example.com',
				membership_type: 'general',
				membership_fee_status: 'paid',
				square_customer_id: 'cust_abc',
				square_card_id: 'ccof_xyz',
				card_brand: 'VISA',
				card_last4: '4242',
				auto_renew: 1
			})
		);
		expect(emailModule.sendNewMemberAdminNotificationEmail).toHaveBeenCalledTimes(1);
		expect(emailModule.sendPendingMemberConfirmationEmail).toHaveBeenCalledTimes(1);
	});

	it('rejects missing payment token without creating member', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);

		const event = createFormRequest(
			{
				fullName: 'Aarav Thapa',
				email: 'aarav@example.com',
				membershipPlan: 'general',
				payment_token: '',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.202'
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('payment card details');
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});

	it('returns 400 and does not create member when Square payment fails', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);
		vi.mocked(squareModule.processSquarePayment).mockRejectedValueOnce(
			new Error('Card declined by issuer')
		);

		const event = createFormRequest(
			{
				fullName: 'Aarav Thapa',
				email: 'aarav@example.com',
				membershipPlan: 'life',
				payment_token: 'cnon:card-nonce-declined',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.203'
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('Card declined by issuer');
		expect(dbModule.createMember).not.toHaveBeenCalled();
		expect(dbModule.createMembershipPayment).not.toHaveBeenCalled();
	});

	it('rejects duplicate email before attempting Square payment', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce({
			id: 'mem_existing',
			email: 'existing@example.com'
		} as any);

		const event = createFormRequest(
			{
				fullName: 'Existing User',
				email: 'existing@example.com',
				membershipPlan: 'general',
				payment_token: 'cnon:card-nonce-ok',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.204'
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('already exists');
		expect(squareModule.createSquareCustomer).not.toHaveBeenCalled();
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});
});
