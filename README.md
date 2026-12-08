# DigiQ — Super Admin Authentication & Session Management

Enterprise Super Admin authentication, server-side session management, login attempt tracking, and append-only audit logging portal for **DigiQ**.

---

## Architecture & Technology Stack

- **Frontend (`artifacts/digiq-admin`)**: React, TypeScript, Vite, Tailwind CSS, shadcn/ui, Lucide Icons, TanStack Query (`@workspace/api-client-react`)
- **Backend (`artifacts/api-server/backend`)**: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0, Alembic
- **Database**: PostgreSQL
- **Password Hashing**: Argon2id (`argon2-cffi`, OWASP ASVS parameters: `time_cost=3`, `memory_cost=65536`, `parallelism=4`)
- **API Contract (`lib/api-spec/openapi.yaml`)**: OpenAPI 3.1 specification with Orval-generated TypeScript React Query hooks

---

## Database Schema & Migrations (Alembic)

All tables use UUID primary keys (except `admin_roles.id`, which is an explicit integer reserving `1` exclusively for `superadmin`), foreign keys, indexes, and check constraints:

1. `admin_roles` — System roles (`id = 1`, `role_name = 'superadmin'` seeded by migration)
2. `admin_users` — Administrator accounts with partial unique index `uq_admin_users_single_superadmin` enforcing at most one `role_id = 1` user
3. `admin_sessions` — Active, revoked, and expired sessions storing only HMAC-SHA256 hashed session identifiers (`session_token_hash`), device metadata, and timestamps
4. `admin_login_attempts` — Tracked authentication attempts with IP address, browser, OS, failure reason category, and suspicious flag
5. `admin_audit_logs` — Append-only security event trail (no passwords, hashes, raw tokens, or secrets are ever recorded)

### Running Migrations

```bash
cd artifacts/api-server/backend
../../../.pythonlibs/bin/alembic upgrade head
```

To check migration status:

```bash
cd artifacts/api-server/backend
../../../.pythonlibs/bin/alembic current
```

---

## Secure Super Admin Provisioning

Public Super Admin registration is intentionally disabled, and no administrator passwords are ever hardcoded in source code or migrations.

Provision the initial `admin@digi-q.in` (`role_id = 1`, `superadmin`) account using the backend CLI:

### Option A: One-Time Generated Password
```bash
cd artifacts/api-server/backend
../../../.pythonlibs/bin/python -m app.cli.provision_superadmin --generate
```

### Option B: Environment Variable
```bash
cd artifacts/api-server/backend
DIGIQ_SUPERADMIN_PASSWORD="<strong-12+-char-password>" ../../../.pythonlibs/bin/python -m app.cli.provision_superadmin
```

### Option C: Interactive Prompt (no shell history)
```bash
cd artifacts/api-server/backend
../../../.pythonlibs/bin/python -m app.cli.provision_superadmin
```

### Rotating the Super Admin Password
```bash
cd artifacts/api-server/backend
DIGIQ_SUPERADMIN_PASSWORD="<new-strong-password>" ../../../.pythonlibs/bin/python -m app.cli.provision_superadmin --rotate-password
```

Password policy: minimum 12 characters with at least one uppercase letter, one lowercase letter, one digit, and one special character.

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `SESSION_SECRET` | Yes (prod) | Random per boot | HMAC key for hashing session tokens |
| `PORT` | Managed | `8080` | Port bound by FastAPI/Uvicorn |
| `DIGIQ_COOKIE_SECURE` | No | `true` in prod / auto-detected via `X-Forwarded-Proto` | Enforce `Secure` attribute on auth cookies |
| `DIGIQ_MAX_FAILED_ATTEMPTS` | No | `5` | Consecutive failed logins before temporary lockout |
| `DIGIQ_LOCKOUT_MINUTES` | No | `15` | Temporary account lockout duration in minutes |
| `DIGIQ_SESSION_IDLE_MINUTES` | No | `30` | Session idle timeout in minutes |
| `DIGIQ_SESSION_ABSOLUTE_HOURS` | No | `8` | Standard session expiration in hours |
| `DIGIQ_SESSION_REMEMBER_DAYS` | No | `7` | Extended session expiration when Remember Me is checked |
| `DIGIQ_RATE_LIMIT_PER_MINUTE` | No | `10` | Login rate limit per IP/email per minute |
| `DIGIQ_CORS_ORIGINS` | No | Replit domain + localhost | Comma-separated allowed CORS origins |

---

## Security Controls (OWASP ASVS / Top 10)

- **Argon2id** password hashing with timing-equalized unknown-email verification
- **Cryptographically random 384-bit session tokens** (`secrets.token_urlsafe(48)`), stored exclusively as HMAC-SHA256 hashes
- **HttpOnly, Secure, SameSite=Lax** session cookies + **double-submit CSRF token** (`X-CSRF-Token`) validated in constant time on all state-changing routes
- **Server-side session revocation** (single device, current device, and all devices) with immediate invalidation
- **Strict Role ID 1 enforcement** on every protected route; self-role modification and Role ID 1 reassignment are blocked at both API and database levels
- **Login rate limiting**, **temporary account lockout**, and **suspicious login detection**
- **Append-only audit logging** with sensitive-field redaction and security response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cache-Control: no-store`)

> Note: These controls follow secure development practices aligned with OWASP ASVS and OWASP Top 10. Formal VAPT certification requires independent third-party security testing.

---

## Testing

Run the complete 17-scenario Super Admin authentication & session management test suite:

```bash
cd artifacts/api-server/backend
../../../.pythonlibs/bin/pytest -v tests/test_auth_workflow.py
```

Run workspace TypeScript checks:

```bash
pnpm run typecheck
```

---

## Deployment

Both services (`artifacts/digiq-admin` on `/` and `artifacts/api-server` on `/api`) are configured in their respective `.replit-artifact/artifact.toml` manifests for deployment via Replit Publish. Ensure `SESSION_SECRET` is configured in production secrets before publishing.
