# DigiQ Super Admin

Enterprise Super Admin Authentication, Server-Side Session Management, Login Attempt Tracking, and Append-Only Audit Logging portal for DigiQ.

## Run & Operate

- `artifacts/digiq-admin: web` — React + TypeScript + Vite frontend on `/`
- `artifacts/api-server: API Server` — Python FastAPI backend on `/api` (port 8080)
- `pnpm run typecheck` — full workspace TypeScript check
- `pnpm --filter @workspace/api-spec run codegen` — regenerate React Query hooks & Zod schemas from `lib/api-spec/openapi.yaml`
- `cd artifacts/api-server/backend && ../../../.pythonlibs/bin/alembic upgrade head` — run PostgreSQL migrations
- `cd artifacts/api-server/backend && ../../../.pythonlibs/bin/python -m app.cli.provision_superadmin --generate` — securely provision or rotate `admin@digi-q.in` (`role_id = 1`, `superadmin`)
- `cd artifacts/api-server/backend && ../../../.pythonlibs/bin/pytest -v tests/test_auth_workflow.py` — run 17-scenario auth test suite

## Stack

- Frontend: React 19, TypeScript 5.9, Vite, Tailwind CSS, shadcn/ui, Lucide Icons, TanStack Query (`@workspace/api-client-react`)
- Backend: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0, Alembic, Argon2id (`argon2-cffi`)
- Database: PostgreSQL

## Where things live

- `artifacts/digiq-admin/src/` — React Super Admin login, protected shell, dashboard, session management, audit logs, admin users, settings, and Phase 2 module shells
- `artifacts/api-server/backend/app/` — FastAPI app, SQLAlchemy models, Pydantic schemas, Argon2id/CSRF security helpers, auth/session/audit services, routers, and provisioning CLI
- `artifacts/api-server/backend/alembic/` — Alembic migrations (`0001_initial_superadmin_auth.py`)
- `artifacts/api-server/backend/tests/test_auth_workflow.py` — 17-scenario automated authentication & session test suite
- `lib/api-spec/openapi.yaml` — OpenAPI 3.1 contract shared with `@workspace/api-client-react`
- `README.md` — Full setup, environment variable, migration, and provisioning documentation

## Architecture decisions

- **Python FastAPI on `/api`**: `artifacts/api-server/.replit-artifact/artifact.toml` runs Uvicorn serving `artifacts/api-server/backend/app/main.py` on `/api`, while preserving the workspace OpenAPI contract (`lib/api-spec/openapi.yaml`) and Orval-generated React Query hooks.
- **Role ID 1 exclusivity**: Enforced in PostgreSQL via partial unique index `uq_admin_users_single_superadmin` on `admin_users(role_id) WHERE role_id = 1` and strictly verified on every backend route via `require_superadmin`.
- **Cookie + CSRF defense-in-depth**: `digiq_session` is `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS; raw session tokens are never persisted (only HMAC-SHA256 hashes). `lib/api-client-react/src/custom-fetch.ts` includes credentials and attaches `X-CSRF-Token` from the `digiq_csrf_token` cookie on state-changing requests.
- **Zero hardcoded credentials**: `admin@digi-q.in` is provisioned solely through the backend CLI (`app.cli.provision_superadmin`) using Argon2id hashing.
