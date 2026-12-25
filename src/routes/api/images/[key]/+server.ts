import { error, type RequestHandler } from '@sveltejs/kit';

const SAFE_IMAGE_KEY_REGEX = /^img_[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|gif)$/i;

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	png: 'image/png',
	webp: 'image/webp',
	gif: 'image/gif'
};

export const GET: RequestHandler = async ({ params, platform }) => {
	const key = params.key || '';

	// Enforce strict key prefix & raster extension allowlist to isolate from attachments/templates in shared R2 bucket
	if (!SAFE_IMAGE_KEY_REGEX.test(key)) {
		throw error(400, 'Invalid image key');
	}

	const bucket = platform?.env?.IMAGES_BUCKET;
	if (!bucket) {
		throw error(404, 'Storage bucket not available in local environment');
	}

	const object = await bucket.get(key);
	if (!object) {
		throw error(404, 'Image not found');
	}

	const ext = key.split('.').pop()?.toLowerCase() || 'jpg';
	const safeContentType = EXT_TO_CONTENT_TYPE[ext] || 'image/jpeg';

	const headers = new Headers();
	headers.set('content-type', safeContentType);
	headers.set('etag', object.httpEtag);
	headers.set('cache-control', 'public, max-age=31536000, immutable');
	headers.set('x-content-type-options', 'nosniff');
	headers.set('content-security-policy', "default-src 'none'; sandbox");

	return new Response(object.body, { headers });
};
