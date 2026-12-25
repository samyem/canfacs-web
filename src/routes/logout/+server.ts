import { redirect, type RequestHandler } from '@sveltejs/kit';
import { getDb, revokeServerSession } from '$lib/server/db';

// POST-only logout prevents cross-site GET-based forced logouts and revokes the server-side session.
export const POST: RequestHandler = async ({ cookies, platform, locals }) => {
	const sessionCookie = cookies.get('canfacs_session');
	if (sessionCookie) {
		const db = getDb(platform, locals);
		await revokeServerSession(db, sessionCookie).catch(() => {});
	}
	cookies.delete('canfacs_session', { path: '/' });
	throw redirect(303, '/login');
};
