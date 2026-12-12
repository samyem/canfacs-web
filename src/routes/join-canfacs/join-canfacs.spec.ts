/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { actions } from './+page.server';
import { resetRateLimitStore } from '$lib/server/rateLimit';

// Mock DB, Email, and Square dependencies so we can verify exact behavior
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
	processSquarePayment: vi.fn()
}));

import * as dbModule from '$lib/server/db';
import * as emailModule from '$lib/server/email';
import * as squareModule from '$lib/server/square';

describe('Join CANFACS Action Anti-Spam, Payment & Honor Code Tests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetRateLimitStore();
	});

	function createFormRequest(
		fields: Record<string, string>,
		clientIp = '198.51.100.1',
		envOverrides?: Record<string, string>
	) {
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
			platform: envOverrides ? { env: envOverrides } : undefined,
			url: new URL('https://canfacs.org/join-canfacs'),
			getClientAddress: () => clientIp
		};
	}

	it('blocks spam submission with HTML tags in fullName without calling DB or sending emails', async () => {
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
		expect(emailModule.sendNewMemberAdminNotificationEmail).not.toHaveBeenCalled();
		expect(emailModule.sendPendingMemberConfirmationEmail).not.toHaveBeenCalled();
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
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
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
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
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
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
	});

	it('processes $10 CAD Square payment and creates regular paid member', async () => {
		const legitimateMember = {
			id: 'mem_123',
			full_name: 'Pooja Sharma',
			email: 'pooja.sharma@example.com',
			membership_type: 'regular',
			membership_fee_status: 'paid'
		};

		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);
		vi.mocked(squareModule.processSquarePayment).mockResolvedValueOnce({
			success: true,
			paymentId: 'sq_pay_abc123',
			status: 'COMPLETED',
			receiptUrl: 'https://squareup.com/receipt/abc123',
			amount: 10,
			currency: 'CAD'
		});
		vi.mocked(dbModule.createMember).mockResolvedValueOnce(legitimateMember as any);

		const event = createFormRequest(
			{
				fullName: 'Pooja Sharma',
				email: 'pooja.sharma@example.com',
				phone: '604-555-1234',
				profession: 'Physiotherapist',
				city: 'Burnaby',
				province: 'BC',
				bio: 'Eager to volunteer in cultural community programs.',
				paymentOption: 'square',
				payment_token: 'cnon:card-nonce-ok',
				contact_preferred_website: '',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.200'
		);

		const result: any = await actions.default(event as any);

		expect(result.success).toBe(true);
		expect(result.membershipType).toBe('regular');
		expect(result.paymentId).toBe('sq_pay_abc123');
		expect(squareModule.processSquarePayment).toHaveBeenCalledWith(
			expect.objectContaining({
				sourceId: 'cnon:card-nonce-ok',
				amountCAD: 10,
				donorName: 'Pooja Sharma',
				email: 'pooja.sharma@example.com'
			})
		);
		expect(dbModule.createMember).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				email: 'pooja.sharma@example.com',
				membership_type: 'regular',
				membership_fee_status: 'paid',
				square_payment_id: 'sq_pay_abc123',
				square_receipt_url: 'https://squareup.com/receipt/abc123'
			})
		);
		expect(dbModule.createMembershipPayment).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				member_id: 'mem_123',
				amount: 10,
				currency: 'CAD',
				payment_method: 'square',
				square_payment_id: 'sq_pay_abc123'
			})
		);
		expect(emailModule.sendNewMemberAdminNotificationEmail).toHaveBeenCalledTimes(1);
		expect(emailModule.sendPendingMemberConfirmationEmail).toHaveBeenCalledTimes(1);
	});

	it('rejects Square submission when payment token is missing without creating member', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);

		const event = createFormRequest(
			{
				fullName: 'Aarav Thapa',
				email: 'aarav@example.com',
				paymentOption: 'square',
				payment_token: '',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.201'
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('card payment details');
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
				paymentOption: 'square',
				payment_token: 'cnon:card-nonce-declined',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.202'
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
				paymentOption: 'square',
				payment_token: 'cnon:card-nonce-ok',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.203'
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('already exists');
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});

	it('waives fee with valid VIP Honor Code (comma-separated, case-insensitive) without calling Square', async () => {
		const vipMember = {
			id: 'mem_vip_1',
			full_name: 'Sita Gurung',
			email: 'sita.gurung@example.com',
			membership_type: 'vip',
			membership_fee_status: 'waived_vip'
		};

		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);
		vi.mocked(dbModule.createMember).mockResolvedValueOnce(vipMember as any);

		const event = createFormRequest(
			{
				fullName: 'Sita Gurung',
				email: 'sita.gurung@example.com',
				paymentOption: 'honor_code',
				honorCode: 'canfacs-vip-2026',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.204',
			{ MEMBERSHIP_HONOR_CODES: 'FOUNDER-2026, CANFACS-VIP-2026' }
		);

		const result: any = await actions.default(event as any);

		expect(result.success).toBe(true);
		expect(result.membershipType).toBe('vip');
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.createMember).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				email: 'sita.gurung@example.com',
				membership_type: 'vip',
				membership_fee_status: 'waived_vip'
			})
		);
		expect(dbModule.createMembershipPayment).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				member_id: 'mem_vip_1',
				amount: 0,
				payment_method: 'honor_code'
			})
		);
	});

	it('rejects invalid VIP Honor Code without creating member', async () => {
		vi.mocked(dbModule.getMemberByEmail).mockResolvedValueOnce(null);

		const event = createFormRequest(
			{
				fullName: 'Sita Gurung',
				email: 'sita.gurung@example.com',
				paymentOption: 'honor_code',
				honorCode: 'WRONG-CODE',
				_submission_start: (Date.now() - 4000).toString()
			},
			'198.51.100.205',
			{ MEMBERSHIP_HONOR_CODES: 'CANFACS-VIP-2026' }
		);

		const result: any = await actions.default(event as any);

		expect(result.status).toBe(400);
		expect(result.data.error).toContain('Invalid VIP Honor Code');
		expect(squareModule.processSquarePayment).not.toHaveBeenCalled();
		expect(dbModule.createMember).not.toHaveBeenCalled();
	});
});
