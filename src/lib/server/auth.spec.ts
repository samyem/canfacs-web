import { describe, it, expect } from 'vitest';
import {
	hashPassword,
	verifyPassword,
	needsPasswordRehash,
	generateTempPassword,
	generateOpaqueSessionToken,
	hashSessionToken,
	createSessionToken,
	parseSessionToken,
	timingSafeEqualStrings,
	verifySquareWebhookSignature
} from './auth';

describe('Authentication & Security Crypto Unit Tests', () => {
	it('hashes passwords with unique per-user PBKDF2-SHA256 salts and verifies matches', async () => {
		const raw = 'SuperSecret2026!';
		const hash1 = await hashPassword(raw);
		const hash2 = await hashPassword(raw);

		expect(hash1).toMatch(/^pbkdf2_sha256\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
		expect(hash1).not.toBe(hash2); // Random salt ensures unique hashes
		expect(needsPasswordRehash(hash1)).toBe(false);

		expect(await verifyPassword(raw, hash1)).toBe(true);
		expect(await verifyPassword(raw, hash2)).toBe(true);
		expect(await verifyPassword('WrongPassword', hash1)).toBe(false);
	});

	it('maintains backwards-compatible verification for legacy SHA-256 hashes and flags them for rehash', async () => {
		const raw = 'LegacyPass2026!';
		const encoder = new TextEncoder();
		const buf = await crypto.subtle.digest('SHA-256', encoder.encode(raw + 'CANFACS_SALT_2026'));
		const legacyHex = Array.from(new Uint8Array(buf))
			.map((b) => b.toString(16).padStart(2, '0'))
			.join('');

		expect(needsPasswordRehash(legacyHex)).toBe(true);
		expect(await verifyPassword(raw, legacyHex)).toBe(true);
		expect(await verifyPassword('WrongLegacyPass', legacyHex)).toBe(false);
	});

	it('generates random temporary passwords with requested length', () => {
		const tempPass = generateTempPassword(16);
		expect(tempPass).toBeDefined();
		expect(tempPass.length).toBe(16);
		expect(tempPass).not.toBe(generateTempPassword(16));
	});

	it('generates high-entropy opaque session tokens and deterministic SHA-256 digests', async () => {
		const token1 = generateOpaqueSessionToken();
		const token2 = generateOpaqueSessionToken();
		expect(token1.length).toBeGreaterThanOrEqual(40);
		expect(token1).not.toBe(token2);

		const digest1 = await hashSessionToken(token1);
		const digest1Again = await hashSessionToken(token1);
		expect(digest1).toMatch(/^[0-9a-f]{64}$/);
		expect(digest1).toBe(digest1Again);
		expect(digest1).not.toBe(await hashSessionToken(token2));
	});

	it('creates and verifies HMAC-SHA256 signed tokens and rejects forged or tampered tokens', async () => {
		const secret = 'test-signing-secret-with-sufficient-entropy-123456';
		const user = {
			id: 'user_123',
			email: 'test@canfacs.org',
			fullName: 'Test User',
			role: 'admin'
		};

		const token = await createSessionToken(user, secret);
		expect(token).toContain('.');

		const parsed = await parseSessionToken(token, secret);
		expect(parsed).not.toBeNull();
		expect(parsed?.id).toBe(user.id);
		expect(parsed?.email).toBe(user.email);
		expect(parsed?.role).toBe('admin');
		expect(parsed?.exp).toBeGreaterThan(Date.now());

		// Unsigned forged base64 JSON payload MUST be rejected
		const forgedUnsigned = Buffer.from(
			JSON.stringify({ id: 'admin-001', role: 'admin', exp: Date.now() + 60_000 })
		).toString('base64url');
		expect(await parseSessionToken(forgedUnsigned, secret)).toBeNull();

		// Tampered payload with original signature MUST be rejected
		const [, sig] = token.split('.');
		const tamperedPayload = Buffer.from(
			JSON.stringify({ ...user, id: 'admin-999', exp: Date.now() + 60_000 })
		).toString('base64url');
		expect(await parseSessionToken(`${tamperedPayload}.${sig}`, secret)).toBeNull();

		// Wrong secret MUST reject
		expect(await parseSessionToken(token, 'completely-different-secret-987654')).toBeNull();
	});

	it('compares strings in constant time', () => {
		expect(timingSafeEqualStrings('secret-token-abc', 'secret-token-abc')).toBe(true);
		expect(timingSafeEqualStrings('secret-token-abc', 'secret-token-abd')).toBe(false);
		expect(timingSafeEqualStrings('short', 'much-longer-string')).toBe(false);
	});

	it('verifies valid Square HMAC-SHA256 webhook signatures and rejects forged payloads', async () => {
		const signatureKey = 'sq-webhook-signing-key-test-12345';
		const notificationUrl = 'https://canfacs.org/api/webhooks/square';
		const rawBody = JSON.stringify({ type: 'payment.updated', event_id: 'evt_123' });

		// Compute valid Square HMAC-SHA256 base64 signature
		const enc = new TextEncoder();
		const cryptoKey = await crypto.subtle.importKey(
			'raw',
			enc.encode(signatureKey),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign']
		);
		const mac = new Uint8Array(
			await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(notificationUrl + rawBody))
		);
		let bin = '';
		for (const b of mac) bin += String.fromCharCode(b);
		const validSig = btoa(bin);

		expect(
			await verifySquareWebhookSignature({
				rawBody,
				signatureHeader: validSig,
				signatureKey,
				notificationUrl
			})
		).toBe(true);

		// Modified body fails verification
		expect(
			await verifySquareWebhookSignature({
				rawBody: rawBody + ' ',
				signatureHeader: validSig,
				signatureKey,
				notificationUrl
			})
		).toBe(false);

		// Missing or bogus signature fails verification
		expect(
			await verifySquareWebhookSignature({
				rawBody,
				signatureHeader: null,
				signatureKey,
				notificationUrl
			})
		).toBe(false);
	});
});
