/**
 * Membership Fee & VIP Honor Code Utilities
 */

export const ANNUAL_MEMBERSHIP_FEE_CAD = 10;

/**
 * Reads configured VIP honor codes from Cloudflare Workers secrets (platform.env)
 * or Node process.env. Supports comma-separated values in MEMBERSHIP_HONOR_CODES
 * or a single code in VIP_HONOR_CODE.
 */
export function getConfiguredHonorCodes(platform?: App.Platform): string[] {
	const raw =
		platform?.env?.MEMBERSHIP_HONOR_CODES ||
		platform?.env?.VIP_HONOR_CODE ||
		(typeof process !== 'undefined'
			? process.env?.MEMBERSHIP_HONOR_CODES || process.env?.VIP_HONOR_CODE
			: '') ||
		'';

	return raw
		.split(',')
		.map((code) => code.trim().toUpperCase())
		.filter((code) => code.length > 0);
}

/**
 * Constant-time string equality check using UTF-8 byte XOR comparison.
 */
export function constantTimeEqual(a: string, b: string): boolean {
	const encoder = new TextEncoder();
	const bufA = encoder.encode(a);
	const bufB = encoder.encode(b);

	const maxLen = Math.max(bufA.length, bufB.length);
	let diff = bufA.length ^ bufB.length;
	for (let i = 0; i < maxLen; i++) {
		const byteA = i < bufA.length ? bufA[i] : 0;
		const byteB = i < bufB.length ? bufB[i] : 0;
		diff |= byteA ^ byteB;
	}
	return diff === 0;
}

/**
 * Validates a user-submitted VIP Honor Code against Cloudflare secrets.
 */
export function validateHonorCode(
	inputCode: string | undefined,
	platform?: App.Platform
): { valid: boolean; reason?: string } {
	const normalized = (inputCode || '').trim().toUpperCase();
	if (!normalized) {
		return { valid: false, reason: 'Please enter a VIP Honor Code.' };
	}

	const configuredCodes = getConfiguredHonorCodes(platform);
	if (configuredCodes.length === 0) {
		return {
			valid: false,
			reason:
				'VIP Honor Code verification is not currently configured. Please contact info@canfacs.org or select the $10 CAD annual membership option.'
		};
	}

	let matched = false;
	for (const expected of configuredCodes) {
		if (constantTimeEqual(normalized, expected)) {
			matched = true;
		}
	}

	if (!matched) {
		return {
			valid: false,
			reason:
				'Invalid VIP Honor Code. Please double-check your code or proceed with the $10 CAD annual membership.'
		};
	}

	return { valid: true };
}

/**
 * Returns an ISO-8601 timestamp exactly 1 year after `fromDate`.
 */
export function calculateAnnualExpiryIso(fromDate: Date = new Date()): string {
	const expiry = new Date(fromDate.getTime());
	expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
	return expiry.toISOString();
}
