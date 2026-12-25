# CANFACS Web — Project Security & Agentic Code Generation Rules

> **Always-on workspace policy.** Every human developer and AI coding agent working in this repository MUST obey these security invariants without exception.

When creating or modifying any route (`+page.server.ts`, `+server.ts`, `hooks.server.ts`), authentication flow, admin action, file upload/download handler, webhook, or caching header, **first read and follow** the project skill at [`.agents/skills/canfacs-auth-security/SKILL.md`](./.agents/skills/canfacs-auth-security/SKILL.md).

---

## Non-Negotiable Authentication & Authorization Invariants

1. **Server-Side Opaque Sessions Only (`canfacs_session`):**
   - NEVER encode raw user JSON or member IDs into unsigned base64 cookies.
   - ALWAYS issue sessions with `createServerSession(db, member.id)` and validate them in `src/hooks.server.ts` via `validateServerSession(db, token)`.
   - ALWAYS set `httpOnly: true`, `sameSite: 'lax'`, `secure: url.protocol === 'https:'` on auth and session cookies.
   - ALWAYS revoke sessions (`revokeServerSession` on `POST /logout`; `revokeAllMemberSessions` on password reset, role change, deny, unapprove, soft/hard delete).
   - NEVER add a `GET` handler to `/logout` (POST-only to prevent CSRF logout).

2. **Password Hashing & Credentials:**
   - NEVER use unsalted or static-salt SHA-256 for new passwords. ALWAYS use `hashPassword()` (PBKDF2-HMAC-SHA256 with per-password random salt) and `verifyPassword()` (constant-time) from `src/lib/server/auth.ts`.
   - NEVER commit hardcoded admin passwords or hardcoded admin email auto-elevation lists (`ADMIN_EMAILS`) in source code, and NEVER re-enable interactive login or D1 auto-seeding for the shared society mailbox `info@canfacs.org` (`DISABLED_LOGIN_EMAILS`).

3. **OAuth & Login Hardening:**
   - Google OAuth callback (`src/routes/api/auth/google/callback/+server.ts`) MUST require `googleUser.verified_email === true`.
   - NEVER auto-approve `pending` accounts on OAuth login, and explicitly reject `denied` and `deleted` accounts (`status !== 'approved'`).
   - `/login` MUST enforce `checkLoginRateLimit(...)` and return uniform, non-enumerating credential errors.

4. **Strict RBAC & Server-Side Authorization:**
   - Every `/admin/**` `load` function and **every** named form action MUST explicitly verify `if (!locals.user || locals.user.role !== 'admin')`.
   - Validate all role mutations against `ALLOWED_MEMBER_ROLES` and prevent admins from demoting, denying, or deleting their own account.
   - Never trust form-supplied emails for credential resets—always load the authoritative target member from D1 by `memberId`.
   - Enforce `membershipFeeStatus === 'on_hold'` checks on member-only portals (`/feed`, `/members`, `/api/upload`) for non-admin accounts.

5. **Never Leak Credentials or Payment Gateway IDs in SSR Payloads:**
   - NEVER spread raw `MemberRow` (`...m`) into SvelteKit `load` return data. ALWAYS pass member records through `sanitizeMemberForClient(m)` from `src/lib/server/db.ts` so `password_hash`, `square_customer_id`, `square_card_id`, and `square_payment_id` are stripped.
   - NEVER expose internal member `id` values in public unauthenticated pages (`/` or `/team`).

6. **Webhooks, Cron & Secret Comparisons:**
   - Every webhook handler (e.g., `/api/webhooks/square`) MUST verify cryptographic HMAC signatures (`verifySquareWebhookSignature`) and fail closed (`503`/`401`) if the signing key is missing or invalid.
   - ALWAYS compare secrets/tokens with `timingSafeEqualStrings()` (never `===`).

7. **Uploads, Attachments & R2 Bucket Isolation:**
   - Validate uploaded images via magic bytes (JPEG/PNG/WebP/GIF only; NO SVG/HTML/JS) and enforce strict file size limits.
   - Enforce strict key prefix regexes (`/api/images/[key]` -> `img_*` raster only; `/api/attachments/[key]` -> `att_*` only) so shared R2 objects (`templates/*`, etc.) cannot be read across endpoints.
   - `/api/attachments/[key]` MUST enforce document RBAC (`canUserViewDocument`) and return `Cache-Control: private, no-cache, no-store, must-revalidate` for restricted/draft attachments.
   - Always return `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox` on user-uploaded file responses.

8. **Edge Caching Safety (`worker.js` & SvelteKit `setHeaders`):**
   - Because `+layout.server.ts` embeds `locals.user` on every route, NEVER set `Cache-Control: public` unless `!locals.user` is verified!
   - `worker.js` MUST bypass `caches.default` reads and writes whenever `canfacs_session=` or `Authorization` is present.

9. **Mandatory Verification Before Finishing:**
   - Run `npm test` (which includes `src/lib/server/securityGuard.spec.ts`) and `npm run check` after any server-side or auth-related change. Never weaken or disable security guardrail tests to make a change pass.
