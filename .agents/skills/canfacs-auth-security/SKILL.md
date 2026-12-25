---
name: canfacs-auth-security
description: >-
  Authentication, authorization, session security, file upload, webhook verification,
  and Cloudflare edge-caching guardrails for the CANFACS SvelteKit + D1/R2 web application.
  Use whenever adding or editing routes, server load functions, form actions, API endpoints,
  OAuth flows, admin panels, document RBAC, file uploads, webhooks, or caching headers.
---

# CANFACS Auth & Security Engineering Skill

Use this runbook whenever modifying server-side code in `src/routes/**`, `src/hooks.server.ts`, `src/lib/server/**`, or `worker.js`. It prevents regressions of security vulnerabilities previously audited and remediated in this repository.

---

## 1. Approved Security Primitives (Always Reuse)

| Concern | Approved Helper | Location |
| :--- | :--- | :--- |
| Password hashing | `hashPassword`, `verifyPassword`, `needsPasswordRehash` | `src/lib/server/auth.ts` |
| Constant-time secret check | `timingSafeEqualStrings` | `src/lib/server/auth.ts` |
| Server-side sessions | `createServerSession`, `validateServerSession`, `revokeServerSession`, `revokeAllMemberSessions` | `src/lib/server/db.ts` |
| HMAC signed tokens (non-session) | `createSessionToken`, `parseSessionToken` | `src/lib/server/auth.ts` |
| Square webhook verification | `verifySquareWebhookSignature` | `src/lib/server/auth.ts` |
| Client-safe member DTOs | `sanitizeMemberForClient` | `src/lib/server/db.ts` |
| Allowed roles enum | `ALLOWED_MEMBER_ROLES` | `src/lib/server/db.ts` |
| Document RBAC | `canUserViewDocument`, `getDocumentsByAttachmentKey` | `src/lib/server/db.ts` |
| Login & registration throttling | `checkLoginRateLimit`, `checkRegistrationRateLimit` | `src/lib/server/rateLimit.ts` |

---

## 2. Forbidden Anti-Patterns (Guarded by Automated Tests)

Never introduce any of the following patterns:

1. **Unsigned cookies:** Encoding JSON with `btoa()` / `Buffer.from(...).toString('base64url')` for `canfacs_session` without server-side session lookup or HMAC verification.
2. **Static-salt SHA-256 passwords:** Hashing new passwords with `crypto.subtle.digest('SHA-256', ...)` instead of `hashPassword()` (PBKDF2-HMAC-SHA256, 100k iterations, random 16-byte salt).
3. **Hardcoded credentials or admin lists:** Hardcoding passwords or `ADMIN_EMAILS` elevation arrays in source files.
4. **OAuth approval bypass:** Allowing Google OAuth callback to approve `pending` accounts or skip `verified_email === true`.
5. **Spreading raw DB rows (`...m`):** Returning raw `MemberRow` objects from `load()` without `sanitizeMemberForClient(m)`, which exposes `password_hash`, `square_customer_id`, `square_card_id`, and `square_payment_id`.
6. **Public caching of authenticated HTML:** Calling `setHeaders({ 'cache-control': 'public, ...' })` in any `+page.server.ts` without first checking `if (!locals.user)`.
7. **Unverified webhooks:** Processing POST webhook payloads without cryptographic HMAC verification and fail-closed missing-secret handling.
8. **Unvalidated uploads / cross-bucket R2 reads:** Accepting arbitrary MIME/extensions on `/api/upload` or serving objects from `IMAGES_BUCKET` without key-prefix validation, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`.
9. **GET state mutations on auth:** Exporting `GET` from `/logout` or mutating account state on GET requests.
10. **Raw SQL string interpolation:** Interpolating variables into SQL clauses instead of `.bind(...)` placeholders.

---

## 3. Procedure When Adding a New Route or Endpoint

1. **Classify the Route:**
   - **Public page** (`/`-style): If setting `Cache-Control: public`, wrap in `if (!locals.user) { ... } else { setHeaders({ 'cache-control': 'private, no-cache, no-store, must-revalidate' }); }`. Never expose member `id`, `email`, or private fields.
   - **Member-only route** (`/feed`, `/members`, `/membership/**`): Check `if (!locals.user) throw redirect(303, '/login');`. For non-billing member portals, also check `if (locals.user.role !== 'admin' && locals.user.membershipFeeStatus === 'on_hold')` and redirect to `/membership/billing?notice=on_hold`.
   - **Admin route** (`/admin/**` or admin API): Check `if (!locals.user || locals.user.role !== 'admin')` in `load` **and** in every single named action / HTTP verb handler.
   - **Webhook / Cron endpoint** (`/api/webhooks/**`, `/api/cron/**`): Verify cryptographic signature or bearer secret via `timingSafeEqualStrings` and fail closed if the secret env var is absent.
   - **File upload / download endpoint**: Enforce auth, size caps, magic-byte/extension allowlists, key-prefix isolation, RBAC lookup, `nosniff`, and sandbox CSP headers.

2. **Check Session Lifecycle Side Effects:**
   - Any action that changes a user's password, changes their `role`, denies/unapproves them, or deletes them MUST call `await revokeAllMemberSessions(db, memberId)`.

3. **Sanitize Outbound Data:**
   - Always wrap member objects with `sanitizeMemberForClient(m)` before returning them from any `+page.server.ts` or JSON endpoint.

4. **Verify With Automated Guardrails:**
   Run the full verification commands and confirm 0 failures:
   ```powershell
   npm test
   npm run check
   npm run build
   ```
   Confirm `src/lib/server/securityGuard.spec.ts` and `src/lib/server/auth.spec.ts` both pass.
