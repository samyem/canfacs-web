import { error, type RequestHandler } from '@sveltejs/kit';
import fs from 'node:fs';
import path from 'node:path';
import { canUserViewDocument, getDb, getDocumentsByAttachmentKey } from '$lib/server/db';

const SAFE_ATTACHMENT_KEY_REGEX = /^att_[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,120}$/;

const SAFE_EXT_MIME_TYPES: Record<string, string> = {
	pdf: 'application/pdf',
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	webp: 'image/webp',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	doc: 'application/msword',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	xls: 'application/vnd.ms-excel',
	pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	ppt: 'application/vnd.ms-powerpoint',
	zip: 'application/zip',
	csv: 'text/csv',
	txt: 'text/plain'
};

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	const key = params.key || '';

	// Enforce strict key prefix & forbid path traversal or cross-bucket object access (e.g. templates/*, img_*)
	if (!key || !SAFE_ATTACHMENT_KEY_REGEX.test(key) || key.includes('..')) {
		throw error(400, 'Invalid attachment key');
	}

	const db = getDb(platform, locals);
	const referencingDocs = await getDocumentsByAttachmentKey(db, key);

	let isPublicAttachment = false;

	if (referencingDocs.length > 0) {
		const userCanViewAny = referencingDocs.some((doc) => canUserViewDocument(doc, locals.user));
		if (!userCanViewAny) {
			if (!locals.user) {
				throw error(401, 'Authentication required to access this attachment.');
			}
			throw error(403, 'Access restricted: You do not have permission to download this attachment.');
		}
		// Only allow public edge caching if every referencing document is published & public
		isPublicAttachment = referencingDocs.every(
			(doc) => doc.status === 'published' && (doc.visibility || 'public') === 'public'
		);
	}

	const ext = key.split('.').pop()?.toLowerCase() || '';
	const safeContentType = SAFE_EXT_MIME_TYPES[ext] || 'application/octet-stream';
	const canInline = ext === 'pdf' || ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp';
	const bucket = platform?.env?.IMAGES_BUCKET;

	if (bucket) {
		const object = await bucket.get(key);
		if (!object) {
			throw error(404, 'Attachment not found in storage');
		}

		// If not linked to any CMS document, allow unauthenticated download ONLY when explicitly uploaded for email broadcasts
		if (referencingDocs.length === 0) {
			const purpose = object.customMetadata?.purpose;
			if (purpose === 'email') {
				isPublicAttachment = true;
			} else if (!locals.user || locals.user.role !== 'admin') {
				throw error(locals.user ? 403 : 401, 'Unauthorized to access this attachment.');
			}
		}

		const headers = new Headers();
		headers.set('content-type', safeContentType);
		headers.set('etag', object.httpEtag);
		headers.set('x-content-type-options', 'nosniff');
		headers.set('content-security-policy', "default-src 'none'; sandbox");
		headers.set(
			'cache-control',
			isPublicAttachment ? 'public, max-age=3600' : 'private, no-cache, no-store, must-revalidate'
		);

		const originalName = (
			object.customMetadata?.originalName ||
			key.replace(/^att_[a-z0-9]+_/, '') ||
			'attachment'
		).replace(/[\r\n"]/g, '_');

		headers.set(
			'content-disposition',
			`${canInline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(originalName)}"`
		);

		return new Response(object.body, { headers });
	}

	// Local development fallback with strict base-directory containment check
	if (referencingDocs.length === 0 && (!locals.user || locals.user.role !== 'admin')) {
		throw error(locals.user ? 403 : 401, 'Unauthorized to access this attachment.');
	}

	try {
		const baseDir = path.resolve(process.cwd(), 'static', 'uploads', 'attachments');
		const filePath = path.resolve(baseDir, key);
		if (!filePath.startsWith(baseDir + path.sep)) {
			throw error(400, 'Invalid attachment path');
		}
		if (fs.existsSync(filePath)) {
			const fileBuffer = fs.readFileSync(filePath);
			return new Response(fileBuffer, {
				headers: {
					'content-type': safeContentType,
					'x-content-type-options': 'nosniff',
					'content-security-policy': "default-src 'none'; sandbox",
					'content-disposition': `${canInline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(key)}"`,
					'cache-control': isPublicAttachment
						? 'public, max-age=3600'
						: 'private, no-cache, no-store, must-revalidate'
				}
			});
		}
	} catch (e: any) {
		if (e?.status) throw e;
	}

	throw error(404, 'Attachment not found');
};
