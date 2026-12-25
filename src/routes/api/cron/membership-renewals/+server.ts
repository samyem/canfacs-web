import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getDb } from '$lib/server/db';
import { runMembershipRenewalJob } from '$lib/server/membershipRenewal';
import { timingSafeEqualStrings } from '$lib/server/auth';

export const POST: RequestHandler = async ({ request, locals, platform, url }) => {
	const internalToken = (globalThis as any).__CANFACS_CRON_TOKEN__;
	const headerToken = request.headers.get('x-canfacs-cron-token');
	const authHeader = request.headers.get('authorization');
	const cronSecret = platform?.env?.CRON_SECRET;

	const isInternalCron = Boolean(
		typeof internalToken === 'string' &&
			internalToken.length > 0 &&
			headerToken &&
			timingSafeEqualStrings(headerToken, internalToken)
	);
	const isSecretAuthorized = Boolean(
		typeof cronSecret === 'string' &&
			cronSecret.length > 0 &&
			authHeader &&
			timingSafeEqualStrings(authHeader, `Bearer ${cronSecret}`)
	);
	const isAdmin = locals.user?.role === 'admin';

	if (!isInternalCron && !isSecretAuthorized && !isAdmin) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const db = getDb(platform, locals);
	const summary = await runMembershipRenewalJob(db, platform, {
		origin: url.origin
	});

	return json({
		success: true,
		...summary
	});
};
