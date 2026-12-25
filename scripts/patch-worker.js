/**
 * Post-build security patch for @sveltejs/adapter-cloudflare's generated worker.js.
 * Ensures Cloudflare's caches.default NEVER serves or stores responses for requests
 * carrying a canfacs_session cookie or Authorization header (preventing AUTH-05).
 */
import fs from 'node:fs';
import path from 'node:path';

const workerPath = path.resolve(process.cwd(), 'worker.js');
if (!fs.existsSync(workerPath)) {
	console.error('[patch-worker] worker.js not found at', workerPath);
	process.exit(1);
}

let content = fs.readFileSync(workerPath, 'utf8');

if (!content.includes('canfacs_session=')) {
	const lookupTarget = `    await initialized;
    let pragma = req.headers.get("cache-control") || "";
    let res = !pragma.includes("no-cache") && await r2(req);
    if (res) return res;`;

	const lookupReplacement = `    await initialized;
    const cookieHeader = req.headers.get("cookie") || "";
    const hasAuthContext = cookieHeader.includes("canfacs_session=") || req.headers.has("authorization");
    let pragma = req.headers.get("cache-control") || "";
    let res = !hasAuthContext && !pragma.includes("no-cache") && await r2(req);
    if (res) return res;`;

	const storeTarget = `    pragma = res.headers.get("cache-control") || "";
    return pragma && res.status < 400 ? c(req, res, ctx) : res;`;

	const storeReplacement = `    pragma = res.headers.get("cache-control") || "";
    return !hasAuthContext && pragma && res.status < 400 ? c(req, res, ctx) : res;`;

	if (!content.includes(lookupTarget) || !content.includes(storeTarget)) {
		console.error(
			'[patch-worker] Could not locate expected cache hooks in generated worker.js. Inspect worker.js manually.'
		);
		process.exit(1);
	}

	content = content.replace(lookupTarget, lookupReplacement).replace(storeTarget, storeReplacement);
	fs.writeFileSync(workerPath, content, 'utf8');
	console.log('[patch-worker] Applied authenticated session cache-bypass guard to worker.js');
} else {
	console.log('[patch-worker] worker.js already contains authenticated session cache-bypass guard');
}
