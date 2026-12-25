import { json, type RequestHandler } from '@sveltejs/kit';
import fs from 'node:fs';
import path from 'node:path';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Inspects file magic bytes to verify safe raster image types only.
 * Explicitly blocks active web content such as SVG, HTML, and scripts.
 */
function detectSafeRasterImage(bytes: Uint8Array): { ext: string; contentType: string } | null {
	if (bytes.length < 12) return null;

	// JPEG: FF D8 FF
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return { ext: 'jpg', contentType: 'image/jpeg' };
	}

	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return { ext: 'png', contentType: 'image/png' };
	}

	// GIF: GIF87a or GIF89a
	if (
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38 &&
		(bytes[4] === 0x37 || bytes[4] === 0x39) &&
		bytes[5] === 0x61
	) {
		return { ext: 'gif', contentType: 'image/gif' };
	}

	// WebP: RIFF....WEBP
	if (
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return { ext: 'webp', contentType: 'image/webp' };
	}

	return null;
}

export const POST: RequestHandler = async ({ request, locals, platform }) => {
	if (!locals.user) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}
	if (locals.user.role !== 'admin' && locals.user.membershipFeeStatus === 'on_hold') {
		return json({ error: 'Membership is on hold. Please update billing to upload images.' }, { status: 403 });
	}

	const formData = await request.formData();
	const file = formData.get('file') as File | null;

	if (!file || file.size === 0) {
		return json({ error: 'No file provided' }, { status: 400 });
	}

	if (file.size > MAX_IMAGE_BYTES) {
		return json({ error: 'Image size exceeds the 5 MB limit.' }, { status: 400 });
	}

	const arrayBuffer = await file.arrayBuffer();
	const detected = detectSafeRasterImage(new Uint8Array(arrayBuffer));
	if (!detected) {
		return json(
			{ error: 'Unsupported image format. Only JPEG, PNG, WebP, and GIF images are allowed.' },
			{ status: 400 }
		);
	}

	const key = `img_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}.${detected.ext}`;
	const bucket = platform?.env?.IMAGES_BUCKET;

	if (bucket) {
		await bucket.put(key, arrayBuffer, {
			httpMetadata: { contentType: detected.contentType },
			customMetadata: {
				uploadedBy: locals.user.id,
				uploadedAt: new Date().toISOString()
			}
		});
		return json({ url: `/api/images/${key}` });
	} else {
		// Local development fallback to static/uploads
		try {
			const uploadsDir = path.resolve(process.cwd(), 'static', 'uploads');
			if (!fs.existsSync(uploadsDir)) {
				fs.mkdirSync(uploadsDir, { recursive: true });
			}
			const filePath = path.resolve(uploadsDir, key);
			if (!filePath.startsWith(uploadsDir + path.sep)) {
				return json({ error: 'Invalid upload destination.' }, { status: 400 });
			}
			fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
			return json({ url: `/uploads/${key}` });
		} catch {
			return json({ url: '/bhetghat-festival.png' });
		}
	}
};
