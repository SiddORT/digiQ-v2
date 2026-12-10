from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Request

from app.config import settings
from app.dependencies import AuthContext, require_admin

router = APIRouter(prefix="/admin/documentation", tags=["documentation"])

HTTP_METHODS = ("get", "post", "put", "patch", "delete", "options", "head")


def _summarize_openapi(spec: dict[str, Any]) -> dict[str, Any]:
    paths: dict[str, Any] = spec.get("paths") or {}
    total_operations = 0
    tag_counts: dict[str, int] = {}
    method_counts: dict[str, int] = {}

    for _path, path_item in paths.items():
        if not isinstance(path_item, dict):
            continue
        for method in HTTP_METHODS:
            op = path_item.get(method)
            if not isinstance(op, dict):
                continue
            total_operations += 1
            upper = method.upper()
            method_counts[upper] = method_counts.get(upper, 0) + 1
            tags = op.get("tags") or ["general"]
            for tag in tags:
                tag_counts[str(tag)] = tag_counts.get(str(tag), 0) + 1

    return {
        "totalPaths": len(paths),
        "totalOperations": total_operations,
        "tagCounts": dict(sorted(tag_counts.items(), key=lambda kv: kv[0].lower())),
        "methodCounts": method_counts,
    }


def _build_api_metadata(request: Request) -> dict[str, Any]:
    app = request.app
    return {
        "title": getattr(app, "title", "DigiQ Super Admin API"),
        "version": getattr(app, "version", "1.0.0"),
        "environment": settings.environment,
        "baseUrl": "/api",
        "publicDocsEnabled": bool(getattr(app, "openapi_url", None)),
        "authentication": [
            {
                "portal": "Super Admin & Admin Console",
                "sessionCookie": settings.session_cookie_name,
                "csrfCookie": settings.csrf_cookie_name,
                "csrfHeader": "X-CSRF-Token",
                "loginMechanism": "Email + Password (Argon2id), role-based permissions & clinic scoping, Remember Me support",
                "sessionPolicy": (
                    f"{settings.session_idle_timeout_minutes}m idle timeout · "
                    f"{settings.session_absolute_timeout_hours}h absolute · "
                    f"{settings.session_remember_me_days}d Remember Me"
                ),
            },
            {
                "portal": "Clinic Portal",
                "sessionCookie": settings.clinic_session_cookie_name,
                "csrfCookie": settings.clinic_csrf_cookie_name,
                "csrfHeader": "X-CSRF-Token",
                "loginMechanism": "Email or Phone + Password, or Login OTP (SMS/Email) for eligible clinics",
                "sessionPolicy": "HttpOnly cookie session scoped to clinic or group + branches",
            },
            {
                "portal": "Doctor Portal",
                "sessionCookie": settings.doctor_session_cookie_name,
                "csrfCookie": settings.doctor_csrf_cookie_name,
                "csrfHeader": "X-CSRF-Token",
                "loginMechanism": "Email/Mobile + Password after invitation activation, or Login OTP",
                "sessionPolicy": "HttpOnly cookie session supporting multi-clinic doctor affiliations",
            },
            {
                "portal": "Patient Portal",
                "sessionCookie": settings.patient_session_cookie_name,
                "csrfCookie": settings.patient_csrf_cookie_name,
                "csrfHeader": "X-CSRF-Token",
                "loginMechanism": "Mobile number + SMS OTP verification (passwordless)",
                "sessionPolicy": "HttpOnly cookie session scoped to verified patient mobile number",
            },
        ],
        "csrf": {
            "headerName": "X-CSRF-Token",
            "protectedMethods": ["POST", "PUT", "PATCH", "DELETE"],
            "safeMethods": ["GET", "HEAD", "OPTIONS"],
            "description": (
                "All state-changing requests must send the portal's CSRF cookie alongside a matching "
                "X-CSRF-Token request header, verified in constant time against the active session token."
            ),
        },
        "errorFormat": {
            "schema": {
                "error": "Human-readable description of the error.",
                "code": "MACHINE_READABLE_ERROR_CODE",
            },
            "commonCodes": [
                {"status": 400, "code": "VALIDATION_ERROR", "meaning": "Request body, path, or query parameters failed schema validation."},
                {"status": 401, "code": "UNAUTHENTICATED", "meaning": "No session cookie was provided on a protected endpoint."},
                {"status": 401, "code": "SESSION_INVALID", "meaning": "Session token is expired, unknown, or revoked."},
                {"status": 403, "code": "CSRF_INVALID", "meaning": "Missing or mismatched X-CSRF-Token header/cookie on a mutating request."},
                {"status": 403, "code": "PERMISSION_DENIED", "meaning": "Authenticated admin lacks the required module action permission."},
                {"status": 403, "code": "FORBIDDEN", "meaning": "Endpoint requires Super Admin privileges or higher scope."},
                {"status": 403, "code": "ROLE_INACTIVE", "meaning": "The admin's assigned role is currently inactive."},
                {"status": 404, "code": "NOT_FOUND", "meaning": "Requested resource does not exist or is outside the caller's scope."},
                {"status": 409, "code": "CONFLICT", "meaning": "Operation conflicts with existing data (e.g., duplicate slug, email, or slot)."},
                {"status": 429, "code": "RATE_LIMITED", "meaning": "Too many requests or failed login attempts; wait before retrying."},
                {"status": 500, "code": "INTERNAL_ERROR", "meaning": "Unexpected server error logged internally without leaking stack traces."},
            ],
        },
        "rateLimiting": {
            "loginPerMinute": settings.rate_limit_per_minute,
            "maxFailedAttempts": settings.max_failed_attempts,
            "lockoutDurationMinutes": settings.lockout_duration_minutes,
        },
    }


@router.get(
    "/openapi",
    summary="Get live OpenAPI schema and API conventions",
    description=(
        "Returns the live FastAPI OpenAPI specification alongside structured authentication, "
        "CSRF, error-handling, and rate-limiting metadata for signed-in administrators. "
        "Works in both development and production even when public Swagger/OpenAPI endpoints are disabled."
    ),
)
def get_admin_openapi_documentation(
    request: Request,
    _ctx: AuthContext = Depends(require_admin),
) -> dict[str, Any]:
    spec = request.app.openapi()
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "metadata": _build_api_metadata(request),
        "summary": _summarize_openapi(spec),
        "openapi": spec,
    }
