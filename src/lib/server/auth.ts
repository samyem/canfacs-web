// Authentication & Crypto Helpers for CANFACS (Web Crypto API compatible for Cloudflare Workers)

const PBKDF2_PREFIX = 'pbkdf2_sha256';
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_KEY_BITS = 256;
const LEGACY_SHA256_SALT = 'CANFACS_SALT_2026';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Process-local ephemeral key used ONLY in local dev/test when SESSION_SECRET is unset
let ephemeralDevSecret: string | null = null;

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes)
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('');
}

function hexToBytes(hex: string): Uint8Array | null {
	if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
		return null;
	}
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) {
		out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(input: string): Uint8Array | null {
	try {
		const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
		const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}
		return bytes;
	} catch {
		return null;
	}
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

/**
 * Constant-time comparison of two UTF-8 strings to prevent timing side-channels.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
	const encoder = new TextEncoder();
	const aBytes = encoder.encode(a);
	const bBytes = encoder.encode(b);
	const maxLen = Math.max(aBytes.length, bBytes.length);
	let diff = aBytes.length ^ bBytes.length;
	for (let i = 0; i < maxLen; i++) {
		diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
	}
	return diff === 0;
}

/**
 * Hashes a password with PBKDF2-HMAC-SHA256 and a unique 16-byte random salt.
 * Output format: pbkdf2_sha256$<iterations>$<saltHex>$<hashHex>
 */
export async function hashPassword(password: string): Promise<string> {
	const encoder = new TextEncoder();
	const salt = new Uint8Array(PBKDF2_SALT_BYTES);
	crypto.getRandomValues(salt);

	const keyMaterial = await crypto.subtle.importKey(
		'raw',
		encoder.encode(password),
		{ name: 'PBKDF2' },
		false,
		['deriveBits']
	);

	const derivedBits = await crypto.subtle.deriveBits(
		{
			name: 'PBKDF2',
			salt,
			iterations: PBKDF2_ITERATIONS,
			hash: 'SHA-256'
		},
		keyMaterial,
		PBKDF2_KEY_BITS
	);

	return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

async function computeLegacySha256Hash(password: string): Promise<string> {
	const encoder = new TextEncoder();
	const data = encoder.encode(password + LEGACY_SHA256_SALT);
	const hashBuffer = await crypto.subtle.digest('SHA-256', data);
	return bytesToHex(new Uint8Array(hashBuffer));
}

/**
 * Returns true if the stored hash uses the legacy unsalted/static-salt SHA-256 format
 * and should be transparently upgraded to PBKDF2-HMAC-SHA256 upon successful login.
 */
export function needsPasswordRehash(storedHash: string): boolean {
	return !storedHash.startsWith(`${PBKDF2_PREFIX}$`);
}

/**
 * Verifies a password against either PBKDF2-HMAC-SHA256 or legacy SHA-256 hashes
 * using constant-time comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
	if (!password || !storedHash) return false;

	if (storedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
		const parts = storedHash.split('$');
		if (parts.length !== 4) return false;
		const iterations = Number(parts[1]);
		if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) {
			return false;
		}
		const salt = hexToBytes(parts[2]);
		const expectedHex = parts[3];
		if (!salt || !expectedHex) return false;

		const encoder = new TextEncoder();
		const keyMaterial = await crypto.subtle.importKey(
			'raw',
			encoder.encode(password),
			{ name: 'PBKDF2' },
			false,
			['deriveBits']
		);

		const derivedBits = await crypto.subtle.deriveBits(
			{
				name: 'PBKDF2',
				salt: salt as BufferSource,
				iterations,
				hash: 'SHA-256'
			},
			keyMaterial,
			PBKDF2_KEY_BITS
		);

		const computedHex = bytesToHex(new Uint8Array(derivedBits));
		return timingSafeEqualStrings(computedHex, expectedHex);
	}

	// Legacy 64-char hex SHA-256 compatibility path (upgraded on login)
	if (/^[0-9a-f]{64}$/i.test(storedHash)) {
		const computedLegacy = await computeLegacySha256Hash(password);
		return timingSafeEqualStrings(computedLegacy, storedHash.toLowerCase());
	}

	return false;
}

/**
 * Generates a cryptographically strong temporary password without modulo bias.
 */
export function generateTempPassword(length = 14): string {
	const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
	const maxValidByte = 256 - (256 % chars.length);
	let pass = '';
	const buf = new Uint8Array(Math.max(32, length * 2));

	while (pass.length < length) {
		crypto.getRandomValues(buf);
		for (let i = 0; i < buf.length && pass.length < length; i++) {
			if (buf[i] < maxValidByte) {
				pass += chars[buf[i] % chars.length];
			}
		}
	}
	return pass;
}

/**
 * Generates a 256-bit cryptographically random opaque session token (base64url).
 */
export function generateOpaqueSessionToken(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return bytesToBase64Url(bytes);
}

/**
 * Computes the SHA-256 hex digest of an opaque session token for safe storage in D1.
 */
export async function hashSessionToken(rawToken: string): Promise<string> {
	const encoder = new TextEncoder();
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(rawToken));
	return bytesToHex(new Uint8Array(digest));
}

function resolveSigningSecret(explicitSecret?: string): string {
	const configured =
		explicitSecret ||
		(typeof process !== 'undefined' ? process.env?.SESSION_SECRET : undefined);

	if (configured && configured.length >= 16) {
		return configured;
	}

	// In local dev/test only, fall back to a process-local random secret (never hardcoded)
	const isDevOrTest =
		typeof process !== 'undefined' &&
		(process.env?.NODE_ENV === 'test' ||
			process.env?.VITEST === 'true' ||
			process.env?.NODE_ENV === 'development');

	if (isDevOrTest) {
		if (!ephemeralDevSecret) {
			const bytes = new Uint8Array(32);
			crypto.getRandomValues(bytes);
			ephemeralDevSecret = bytesToHex(bytes);
		}
		return ephemeralDevSecret;
	}

	throw new Error('SESSION_SECRET environment variable must be configured with at least 16 characters.');
}

async function computeHmacSha256(secret: string, message: string): Promise<Uint8Array> {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
	return new Uint8Array(sig);
}

export interface SignedSessionPayload {
	id: string;
	email: string;
	fullName: string;
	role: string;
	exp: number;
}

/**
 * Creates an HMAC-SHA256 signed session token (`<payloadB64Url>.<sigB64Url>`).
 * Never issues unsigned base64 payloads.
 */
export async function createSessionToken(
	user: { id: string; email: string; fullName: string; role: string },
	secret?: string
): Promise<string> {
	const signingKey = resolveSigningSecret(secret);
	const payload: SignedSessionPayload = {
		id: user.id,
		email: user.email,
		fullName: user.fullName,
		role: user.role,
		exp: Date.now() + SESSION_TTL_MS
	};
	const encoder = new TextEncoder();
	const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
	const sigBytes = await computeHmacSha256(signingKey, payloadB64);
	const sigB64 = bytesToBase64Url(sigBytes);
	return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies an HMAC-SHA256 signed session token and returns its payload, or null if invalid/expired.
 */
export async function parseSessionToken(
	token: string,
	secret?: string
): Promise<SignedSessionPayload | null> {
	try {
		if (!token || typeof token !== 'string') return null;
		const dotIndex = token.indexOf('.');
		if (dotIndex <= 0 || token.indexOf('.', dotIndex + 1) !== -1) {
			return null;
		}

		const payloadB64 = token.slice(0, dotIndex);
		const providedSigB64 = token.slice(dotIndex + 1);
		if (!payloadB64 || !providedSigB64) return null;

		const signingKey = resolveSigningSecret(secret);
		const expectedSigBytes = await computeHmacSha256(signingKey, payloadB64);
		const expectedSigB64 = bytesToBase64Url(expectedSigBytes);

		if (!timingSafeEqualStrings(providedSigB64, expectedSigB64)) {
			return null;
		}

		const payloadBytes = base64UrlToBytes(payloadB64);
		if (!payloadBytes) return null;

		const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as SignedSessionPayload;
		if (!payload || typeof payload.id !== 'string' || typeof payload.exp !== 'number') {
			return null;
		}
		if (payload.exp < Date.now()) {
			return null;
		}
		return payload;
	} catch {
		return null;
	}
}

/**
 * Verifies Square webhook HMAC-SHA256 signature (`x-square-hmacsha256-signature`).
 * Per Square docs: Base64(HMAC-SHA256(notificationUrl + rawBody, signatureKey)).
 */
export async function verifySquareWebhookSignature(params: {
	rawBody: string;
	signatureHeader: string | null;
	signatureKey: string;
	notificationUrl: string;
}): Promise<boolean> {
	const { rawBody, signatureHeader, signatureKey, notificationUrl } = params;
	if (!signatureHeader || !signatureKey || !notificationUrl) {
		return false;
	}
	const expectedBytes = await computeHmacSha256(signatureKey, `${notificationUrl}${rawBody}`);
	const expectedBase64 = bytesToBase64(expectedBytes);
	return timingSafeEqualStrings(signatureHeader.trim(), expectedBase64);
}
