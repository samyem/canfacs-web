import type { Handle } from '@sveltejs/kit';
import {
	DISABLED_LOGIN_EMAILS,
	getDb,
	getMemberById,
	validateServerSession
} from '$lib/server/db';

export const handle: Handle = async ({ event, resolve }) => {
	const rawDb = event.platform?.env?.DB;
	const d1Bookmark = event.cookies.get('d1_bookmark') || 'first-unconstrained';
	let d1Session: any = rawDb;
	if (rawDb && typeof rawDb.withSession === 'function') {
		try {
			d1Session = rawDb.withSession(d1Bookmark);
		} catch (err) {
			console.warn('Error starting D1 session with bookmark:', err);
			d1Session = rawDb;
		}
	}
	event.locals.db = d1Session;

	const sessionCookie = event.cookies.get('canfacs_session');
	event.locals.user = null;

	if (sessionCookie) {
		const db = getDb(event.platform, event.locals);
		const session = await validateServerSession(db, sessionCookie);
		if (session?.memberId) {
			const member = await getMemberById(db, session.memberId);
			if (
				member &&
				member.status === 'approved' &&
				!DISABLED_LOGIN_EMAILS.has(member.email.toLowerCase().trim())
			) {
				event.locals.user = {
					id: member.id,
					email: member.email,
					fullName: member.full_name,
					avatarUrl: member.avatar_url || null,
					role: member.role,
					status: member.status,
					membershipType: member.membership_type || 'general',
					membershipFeeStatus: member.membership_fee_status || 'unpaid'
				};
			} else {
				event.cookies.delete('canfacs_session', { path: '/' });
			}
		} else {
			// Clear invalid, expired, revoked, or legacy unsigned cookies
			event.cookies.delete('canfacs_session', { path: '/' });
		}
	}

	const response = await resolve(event);

	// Never allow Cloudflare or downstream proxies to publicly cache authenticated responses
	if (event.locals.user || sessionCookie) {
		response.headers.set('cache-control', 'private, no-cache, no-store, must-revalidate');
	}

	if (d1Session && typeof d1Session.getBookmark === 'function') {
		try {
			const newBookmark = d1Session.getBookmark();
			if (newBookmark && newBookmark !== d1Bookmark) {
				event.cookies.set('d1_bookmark', newBookmark, {
					path: '/',
					httpOnly: true,
					secure: event.url.protocol === 'https:',
					sameSite: 'lax',
					maxAge: 60 * 60 // 1 hour
				});
			}
		} catch {
			// Non-blocking bookmark capture
		}
	}

	return response;
};
