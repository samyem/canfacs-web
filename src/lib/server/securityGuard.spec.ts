import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
	createServerSession,
	validateServerSession,
	revokeServerSession,
	revokeAllMemberSessions,
	sanitizeMemberForClient
} from './db';
import { checkLoginRateLimit, resetRateLimitStore } from './rateLimit';

const PROJECT_ROOT = process.cwd();

function readProjectFile(relPath: string): string {
	return fs.readFileSync(path.join(PROJECT_ROOT, relPath), 'utf8');
}

function collectFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
	const results: string[] = [];
	if (!fs.existsSync(dir)) return results;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...collectFiles(full, predicate));
		} else if (predicate(full)) {
			results.push(full);
		}
	}
	return results;
}

describe('CANFACS Security Guardrails (Agentic Code Generation Protection)', () => {
	beforeEach(() => {
		resetRateLimitStore();
	});

	describe('Behavioral Session & Access Control Guards', () => {
		it('validates opaque server sessions and rejects forged base64 JSON cookies', async () => {
			const { token } = await createServerSession(null, 'admin-001');
			const valid = await validateServerSession(null, token);
			expect(valid).toEqual({ memberId: 'admin-001' });

			// Forged unsigned base64 JSON cookie MUST be rejected
			const forged = Buffer.from(
				JSON.stringify({ id: 'admin-001', role: 'admin', exp: Date.now() + 999999 })
			).toString('base64url');
			expect(await validateServerSession(null, forged)).toBeNull();

			// Single session revocation invalidates the token immediately
			await revokeServerSession(null, token);
			expect(await validateServerSession(null, token)).toBeNull();
		});

		it('revokes all active sessions for a member on password reset or role change', async () => {
			const s1 = await createServerSession(null, 'mem_rev_test');
			const s2 = await createServerSession(null, 'mem_rev_test');
			expect(await validateServerSession(null, s1.token)).toEqual({ memberId: 'mem_rev_test' });
			expect(await validateServerSession(null, s2.token)).toEqual({ memberId: 'mem_rev_test' });

			await revokeAllMemberSessions(null, 'mem_rev_test');
			expect(await validateServerSession(null, s1.token)).toBeNull();
			expect(await validateServerSession(null, s2.token)).toBeNull();
		});

		it('strips password_hash and Square billing IDs via sanitizeMemberForClient', () => {
			const rawMember: any = {
				id: 'mem_1',
				email: 'member@canfacs.org',
				full_name: 'Jane Doe',
				role: 'member',
				status: 'approved',
				password_hash: 'pbkdf2_sha256$100000$abcd$ef01',
				square_customer_id: 'cust_secret_123',
				square_card_id: 'ccof_secret_456',
				square_payment_id: 'pay_secret_789',
				card_last4: '4242'
			};

			const safe = sanitizeMemberForClient(rawMember) as any;
			expect(safe.email).toBe('member@canfacs.org');
			expect(safe.card_last4).toBe('4242');
			expect(safe.password_hash).toBeUndefined();
			expect(safe.square_customer_id).toBeUndefined();
			expect(safe.square_card_id).toBeUndefined();
			expect(safe.square_payment_id).toBeUndefined();
		});

		it('rate-limits repeated login attempts against the same account or IP', async () => {
			const req = new Request('https://canfacs.org/login', {
				method: 'POST',
				headers: { 'cf-connecting-ip': '198.51.100.77' }
			});

			for (let i = 0; i < 5; i++) {
				const res = await checkLoginRateLimit({ request: req }, 'victim@canfacs.org');
				expect(res.allowed).toBe(true);
			}

			const blocked = await checkLoginRateLimit({ request: req }, 'victim@canfacs.org');
			expect(blocked.allowed).toBe(false);
		});
	});

	describe('Static Codebase Invariants (Preventing Auth/Authz Regressions)', () => {
		it('hooks.server.ts validates sessions via validateServerSession and marks authenticated responses private', () => {
			const hooks = readProjectFile('src/hooks.server.ts');
			expect(hooks).toContain('validateServerSession(');
			expect(hooks).not.toContain('parseSessionToken(');
			expect(hooks).toContain('private, no-cache, no-store, must-revalidate');
		});

		it('contains zero hardcoded admin passwords or hardcoded ADMIN_EMAILS elevation arrays in src/', () => {
			const srcFiles = collectFiles(
				path.join(PROJECT_ROOT, 'src'),
				(f) => (f.endsWith('.ts') || f.endsWith('.svelte')) && !f.endsWith('.spec.ts')
			);
			for (const file of srcFiles) {
				const content = fs.readFileSync(file, 'utf8');
				expect(content, `Hardcoded password found in ${file}`).not.toContain('CANFACS2026!2437');
				expect(content, `Hardcoded ADMIN_EMAILS allowlist found in ${file}`).not.toMatch(
					/\bADMIN_EMAILS\s*=/
				);
			}
		});

		it('every /admin/** server route enforces admin role authorization', () => {
			const adminServerFiles = collectFiles(
				path.join(PROJECT_ROOT, 'src', 'routes', 'admin'),
				(f) => f.endsWith('+page.server.ts') || f.endsWith('+server.ts')
			);
			expect(adminServerFiles.length).toBeGreaterThan(0);

			for (const file of adminServerFiles) {
				const content = fs.readFileSync(file, 'utf8');
				expect(content, `Missing admin role guard in ${file}`).toContain(
					"locals.user.role !== 'admin'"
				);
			}
		});

		it('member directory and admin member routes sanitize member payloads before returning', () => {
			const membersServer = readProjectFile('src/routes/members/+page.server.ts');
			const adminMembersServer = readProjectFile('src/routes/admin/members/+page.server.ts');

			expect(membersServer).toContain('sanitizeMemberForClient(');
			expect(membersServer).not.toMatch(/\.\.\.m\s*,/);

			expect(adminMembersServer).toContain('sanitizeMemberForClient(');
			expect(adminMembersServer).not.toMatch(/\.\.\.m\s*,/);
		});

		it('Google OAuth callback requires verified_email and never auto-approves pending members', () => {
			const oauthCallback = readProjectFile(
				'src/routes/api/auth/google/callback/+server.ts'
			);
			expect(oauthCallback).toContain('verified_email !== true');
			expect(oauthCallback).toContain('createServerSession(');
			expect(oauthCallback).not.toContain('updateMemberStatus(');
			expect(oauthCallback).not.toContain('ADMIN_EMAILS');
		});

		it('logout endpoint is POST-only and revokes the server-side session', () => {
			const logoutHandler = readProjectFile('src/routes/logout/+server.ts');
			expect(logoutHandler).toContain('export const POST');
			expect(logoutHandler).not.toMatch(/export\s+const\s+GET\b/);
			expect(logoutHandler).toContain('revokeServerSession(');
		});

		it('login endpoint enforces rate limiting and sets secure cookie attribute', () => {
			const loginServer = readProjectFile('src/routes/login/+page.server.ts');
			expect(loginServer).toContain('checkLoginRateLimit(');
			expect(loginServer).toContain('createServerSession(');
			expect(loginServer).toMatch(/secure:\s*url\.protocol\s*===\s*'https:'/);
		});

		it('Square webhook enforces HMAC signature verification and fails closed', () => {
			const squareWebhook = readProjectFile('src/routes/api/webhooks/square/+server.ts');
			expect(squareWebhook).toContain('verifySquareWebhookSignature(');
			expect(squareWebhook).toContain('SQUARE_WEBHOOK_SIGNATURE_KEY');
			expect(squareWebhook).toContain('x-square-hmacsha256-signature');
		});

		it('file upload and R2 download endpoints enforce prefix isolation, RBAC, and nosniff + sandbox CSP', () => {
			const uploadEndpoint = readProjectFile('src/routes/api/upload/+server.ts');
			const imagesEndpoint = readProjectFile('src/routes/api/images/[key]/+server.ts');
			const attachmentsEndpoint = readProjectFile('src/routes/api/attachments/[key]/+server.ts');
			const attachmentUpload = readProjectFile('src/routes/api/attachments/upload/+server.ts');

			expect(uploadEndpoint).toContain('detectSafeRasterImage(');
			expect(uploadEndpoint).toContain('MAX_IMAGE_BYTES');

			expect(imagesEndpoint).toContain('SAFE_IMAGE_KEY_REGEX');
			expect(imagesEndpoint).toContain('nosniff');
			expect(imagesEndpoint).toContain("default-src 'none'; sandbox");

			expect(attachmentsEndpoint).toContain('SAFE_ATTACHMENT_KEY_REGEX');
			expect(attachmentsEndpoint).toContain('canUserViewDocument(');
			expect(attachmentsEndpoint).toContain('nosniff');
			expect(attachmentsEndpoint).toContain("default-src 'none'; sandbox");

			expect(attachmentUpload).toContain('ALLOWED_ATTACHMENT_TYPES');
		});

		it('publicly cached page loaders guard Cache-Control: public behind !locals.user and worker.js skips cache for sessions', () => {
			const cachedPageLoaders = [
				'src/routes/+page.server.ts',
				'src/routes/team/+page.server.ts',
				'src/routes/events/+page.server.ts',
				'src/routes/events/[slug]/+page.server.ts',
				'src/routes/documents/+page.server.ts',
				'src/routes/documents/[slug]/+page.server.ts'
			];

			for (const relPath of cachedPageLoaders) {
				const content = readProjectFile(relPath);
				expect(content, `${relPath} sets public cache without checking !locals.user`).toContain(
					'!locals.user'
				);
			}

			const workerJs = readProjectFile('worker.js');
			expect(workerJs).toContain('canfacs_session=');
			expect(workerJs).toContain('!hasAuthContext');
		});

		it('cron endpoint uses constant-time token comparison', () => {
			const cronEndpoint = readProjectFile(
				'src/routes/api/cron/membership-renewals/+server.ts'
			);
			expect(cronEndpoint).toContain('timingSafeEqualStrings(');
		});

		it('shared mailbox info@canfacs.org is disabled from interactive login and never seeded in D1', () => {
			const dbSource = readProjectFile('src/lib/server/db.ts');
			const loginSource = readProjectFile('src/routes/login/+page.server.ts');
			const oauthSource = readProjectFile('src/routes/api/auth/google/callback/+server.ts');
			const hooksSource = readProjectFile('src/hooks.server.ts');

			expect(dbSource).toContain("DISABLED_LOGIN_EMAILS = new Set(['info@canfacs.org'])");
			expect(dbSource).not.toContain('ensureDbDefaultAdmin');
			expect(loginSource).toContain('DISABLED_LOGIN_EMAILS');
			expect(oauthSource).toContain('DISABLED_LOGIN_EMAILS');
			expect(hooksSource).toContain('DISABLED_LOGIN_EMAILS');
		});
	});
});
