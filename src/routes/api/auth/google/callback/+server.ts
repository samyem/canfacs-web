import type { RequestHandler } from './$types';
import { redirect } from '@sveltejs/kit';
import { getGoogleAuthConfig } from '$lib/server/googleAuth';
import {
	DISABLED_LOGIN_EMAILS,
	createServerSession,
	getDb,
	getMemberByEmail,
	updateMemberProfile
} from '$lib/server/db';

export const GET: RequestHandler = async ({ url, cookies, platform, locals }) => {
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const error = url.searchParams.get('error');

	if (error || !code) {
		console.warn('Google OAuth error or cancelled:', error);
		throw redirect(303, '/login?error=google_cancelled');
	}

	const storedState = cookies.get('oauth_state');
	cookies.delete('oauth_state', { path: '/' });

	if (!state || !storedState || state !== storedState) {
		console.warn('Google OAuth state mismatch');
		throw redirect(303, '/login?error=invalid_state');
	}

	const { clientId, clientSecret, isConfigured } = getGoogleAuthConfig(platform);
	if (!isConfigured) {
		throw redirect(303, '/login?error=google_not_configured');
	}

	const redirectUri = `${url.origin}/api/auth/google/callback`;

	// Exchange authorization code for tokens
	const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			code,
			client_id: clientId,
			client_secret: clientSecret,
			redirect_uri: redirectUri,
			grant_type: 'authorization_code'
		})
	});

	const tokenData = (await tokenResponse.json().catch(() => ({}))) as { access_token?: string };
	if (!tokenResponse.ok || !tokenData.access_token) {
		console.error('Failed to exchange Google token:', tokenData);
		throw redirect(303, '/login?error=token_exchange_failed');
	}

	// Fetch user profile from Google
	const userResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
		headers: { Authorization: `Bearer ${tokenData.access_token}` }
	});

	const googleUser = (await userResponse.json().catch(() => ({}))) as {
		email?: string;
		verified_email?: boolean;
		name?: string;
		picture?: string;
	};
	if (!userResponse.ok || !googleUser.email) {
		console.error('Failed to fetch Google user info:', googleUser);
		throw redirect(303, '/login?error=user_info_failed');
	}

	// Strictly require Google to confirm the email address is verified
	if (googleUser.verified_email !== true) {
		console.warn('Rejected Google OAuth login with unverified email:', googleUser.email);
		throw redirect(303, '/login?error=email_not_verified');
	}

	const db = getDb(platform, locals);
	const email = googleUser.email.toLowerCase().trim();
	if (DISABLED_LOGIN_EMAILS.has(email)) {
		throw redirect(303, '/login?error=account_denied');
	}
	const member = await getMemberByEmail(db, email);

	if (!member) {
		const params = new URLSearchParams({
			notice: 'membership_required',
			email,
			name: googleUser.name || ''
		});
		throw redirect(303, `/join-canfacs?${params.toString()}`);
	}

	if (member.google_login_enabled === 0 || member.google_login_enabled === false) {
		throw redirect(303, '/login?error=google_login_disabled');
	}

	// Enforce administrator approval workflow: never auto-approve pending accounts or admit denied/deleted accounts
	if (member.status === 'pending') {
		throw redirect(303, '/login?error=account_pending');
	}
	if (member.status !== 'approved') {
		throw redirect(303, '/login?error=account_denied');
	}

	// Update Google avatar if available and member has no custom avatar
	const avatarUrl = googleUser.picture || null;
	if (avatarUrl && !member.avatar_url) {
		await updateMemberProfile(db, member.id, { avatar_url: avatarUrl });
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
};
