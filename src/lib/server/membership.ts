/**
 * Membership Plans, Benefits & Subscription Utilities
 */

export const LIFE_MEMBERSHIP_FEE_CAD = 100;
export const GENERAL_MEMBERSHIP_FEE_CAD = 10;

export const SHARED_MEMBERSHIP_BENEFITS = [
	'Free participation to all CANFACS events',
	'Business promotion and sponsorship',
	'Access to Nepalese diaspora networking'
] as const;

export const LIFE_EXCLUSIVE_BENEFITS = ['Board of Directors (BOD) eligibility'] as const;

/**
 * Returns an ISO-8601 timestamp exactly 1 year after `fromDate`.
 */
export function calculateAnnualExpiryIso(fromDate: Date = new Date()): string {
	const expiry = new Date(fromDate.getTime());
	expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
	return expiry.toISOString();
}

/**
 * Returns true if the card (expiring at the end of expMonth/expYear)
 * is already expired on or before `targetDate`.
 */
export function isCardExpiredForDate(
	expMonth: number | null | undefined,
	expYear: number | null | undefined,
	targetDate: Date = new Date()
): boolean {
	if (!expMonth || !expYear) return false;
	const targetYear = targetDate.getUTCFullYear();
	const targetMonth = targetDate.getUTCMonth() + 1; // 1-12
	if (targetYear > expYear) return true;
	if (targetYear === expYear && targetMonth > expMonth) return true;
	return false;
}
