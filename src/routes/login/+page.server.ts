import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	DISABLED_LOGIN_EMAILS,
	createServerSession,
	getDb,
	getMemberByEmail,
	updateMemberPasswordHash
} from '$lib/server/db';
import { hashPassword, needsPasswordRehash, verifyPassword } from '$lib/server/auth';
import { checkLoginRateLimit } from '$lib/server/rateLimit';

const INVALID_CREDENTIALS_ERROR =
	'Invalid email or password, or your account is not currently active.';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (locals.user) {
		throw redirect(303, '/feed');
	}

	const errorParam = url.searchParams.get('error');
	let error: string | null = null;

	if (errorParam === 'google_not_configured') {
		error = 'Google Sign-In is not currently configured.';
	} else if (errorParam === 'google_cancelled') {
		error = 'Google Sign-In was cancelled.';
	} else if (errorParam === 'account_denied') {
		error = 'Your account is not active or has been declined. Please contact CANFACS admin.';
	} else if (errorParam === 'account_pending') {
		error =
			'Your membership application is currently pending administrator approval. You will be notified once approved.';
	} else if (errorParam === 'google_login_disabled') {
		error = 'Google Sign-In is disabled for this account. Please sign in with email and password.';
	} else if (errorParam === 'email_not_verified') {
		error = 'Your Google account email address must be verified before signing in.';
	} else if (
		errorParam === 'invalid_state' ||
		errorParam === 'token_exchange_failed' ||
		errorParam === 'user_info_failed'
	) {
		error = 'Unable to complete Google authentication. Please try again or use email.';
	}

	return { error };
};

export const actions: Actions = {
	default: async ({ request, cookies, platform, locals, url, getClientAddress }) => {
		const formData = await request.formData();
		const email = formData.get('email')?.toString().trim().toLowerCase();
		const password = formData.get('password')?.toString();

		if (!email || !password) {
			return fail(400, { error: 'Please provide both email and password.' });
		}

		const rateLimit = await checkLoginRateLimit(
			{ request, platform, getClientAddress },
			email
		);
		if (!rateLimit.allowed) {
			return fail(429, {
				error: `Too many login attempts. Please wait ${rateLimit.retryAfterSeconds || 60} seconds before trying again.`
			});
		}

		if (DISABLED_LOGIN_EMAILS.has(email)) {
			return fail(401, { error: INVALID_CREDENTIALS_ERROR });
		}

		const db = getDb(platform, locals);
		const member = await getMemberByEmail(db, email);

		// Uniform error response prevents account enumeration and status oracle attacks
		if (!member || member.status !== 'approved' || !member.password_hash) {
			return fail(401, { error: INVALID_CREDENTIALS_ERROR });
		}

		const isValid = await verifyPassword(password, member.password_hash);
		if (!isValid) {
			return fail(401, { error: INVALID_CREDENTIALS_ERROR });
		}

		// Transparently upgrade legacy SHA-256 hashes to salted PBKDF2-HMAC-SHA256
		if (needsPasswordRehash(member.password_hash)) {
			try {
				const upgradedHash = await hashPassword(password);
				await updateMemberPasswordHash(db, member.id, upgradedHash);
			} catch (err) {
				console.warn('Non-blocking password rehash upgrade error:', err);
			}
		}

		const { token } = await createServerSession(db, member.id);

		cookies.set('canfacs_session', token, {
			path: '/',
			httpOnly: true,
			secure: url.protocol === 'https:',
			sameSite: 'lax',
			maxAge: 60 * 60 * 24 * 7 // 7 days
		});

		if (member.role === 'admin') {
			throw redirect(303, '/admin/members');
		}

		throw redirect(303, '/feed');
	}
};
