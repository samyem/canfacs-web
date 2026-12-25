import { json, type RequestHandler } from '@sveltejs/kit';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_ATTACHMENT_TYPES: Record<string, string> = {
	pdf: 'application/pdf',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	doc: 'application/msword',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	xls: 'application/vnd.ms-excel',
	pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	ppt: 'application/vnd.ms-powerpoint',
	csv: 'text/csv',
	txt: 'text/plain',
	zip: 'application/zip',
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp'
};

export const POST: RequestHandler = async ({ request, locals, platform, url }) => {
	if (!locals.user || locals.user.role !== 'admin') {
		return json({ error: 'Unauthorized. Admin access required.' }, { status: 401 });
	}

	const formData = await request.formData();
	const file = formData.get('file') as File | null;
	const rawPurpose = formData.get('purpose')?.toString().trim().toLowerCase();
	const purpose = rawPurpose === 'email' ? 'email' : 'document';

	if (!file || file.size === 0) {
		return json({ error: 'No file provided.' }, { status: 400 });
	}

	// Max 25 MB limit
	if (file.size > 25 * 1024 * 1024) {
		return json({ error: 'File size exceeds 25 MB limit.' }, { status: 400 });
	}

	const originalName = file.name || 'document';
	const ext = originalName.split('.').pop()?.toLowerCase() || '';
	const safeContentType = ALLOWED_ATTACHMENT_TYPES[ext];
	if (!safeContentType) {
		return json(
			{
				error:
					'Unsupported file type. Allowed formats: PDF, Word, Excel, PowerPoint, CSV, TXT, ZIP, PNG, JPG, and WebP.'
			},
			{ status: 400 }
		);
	}

	const safeBase = originalName
		.replace(/\.[^/.]+$/, '')
		.replace(/[^a-zA-Z0-9._-]/g, '_')
		.slice(0, 40) || 'attachment';
	const key = `att_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}_${safeBase}.${ext}`;

	const bucket = platform?.env?.IMAGES_BUCKET;
	const arrayBuffer = await file.arrayBuffer();

	// Format file size nicely
	const formatBytes = (bytes: number) => {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	};
	const fileSize = formatBytes(file.size);

	// Resolve public absolute origin for external email delivery
	const origin = url.origin && !url.origin.includes('localhost') ? url.origin : 'https://canfacs.org';
	const absoluteUrl = `${origin}/api/attachments/${key}`;
	const relativeUrl = `/api/attachments/${key}`;

	if (bucket) {
		await bucket.put(key, arrayBuffer, {
			httpMetadata: {
				contentType: safeContentType
			},
			customMetadata: {
				originalName,
				sizeBytes: file.size.toString(),
				purpose,
				uploadedBy: locals.user.id,
				uploadedAt: new Date().toISOString()
			}
		});
		return json({
			success: true,
			key,
			fileName: originalName,
			fileSize,
			sizeBytes: file.size,
			contentType: safeContentType,
			url: absoluteUrl,
			relativeUrl
		});
	} else {
		// Local development fallback to static/uploads/attachments
		try {
			const attachmentsDir = path.resolve(process.cwd(), 'static', 'uploads', 'attachments');
			if (!fs.existsSync(attachmentsDir)) {
				fs.mkdirSync(attachmentsDir, { recursive: true });
			}
			const filePath = path.resolve(attachmentsDir, key);
			if (!filePath.startsWith(attachmentsDir + path.sep)) {
				return json({ error: 'Invalid file destination.' }, { status: 400 });
			}
			fs.writeFileSync(filePath, Buffer.from(arrayBuffer));
			return json({
				success: true,
				key,
				fileName: originalName,
				fileSize,
				sizeBytes: file.size,
				contentType: safeContentType,
				url: absoluteUrl,
				relativeUrl: `/api/attachments/${key}`
			});
		} catch (err: any) {
			return json({ error: `Local file write failed: ${err?.message}` }, { status: 500 });
		}
	}
};
