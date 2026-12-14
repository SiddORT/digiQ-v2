import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import settings
from app.services.appointment_reminder_service import (
    appointment_reminder_scheduler_loop,
    should_run_reminder_scheduler,
)
from app.services.daily_summary_service import (
    daily_summary_scheduler_loop,
    should_run_daily_summary_scheduler,
)
from app.services.clinic_trial_service import (
    should_run_trial_expiry_scheduler,
    trial_expiry_scheduler_loop,
)
from app.services.clinic_quota_service import (
    plan_expiry_scheduler_loop,
    should_run_plan_expiry_scheduler,
)
from app.routers import (
    admin_users,
    audit,
    auth,
    clinic_auth,
    clinic_frontdesk,
    clinic_portal,
    clinic_queue,
    clinic_registration,
    clinics,
    communication_logs,
    communication_settings,
    communication_templates,
    dashboard,
    doctor_auth,
    doctor_portal,
    doctors,
    documentation,
    enquiries,
    feedback,
    frontdesk_auth,
    frontdesk_portal,
    health,
    notifications,
    patient_booking,
    reports,
    sessions,
    specializations,
    support_tickets,
    plans,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("digiq.api")

@asynccontextmanager
async def lifespan(_app: FastAPI):
    stop_event = asyncio.Event()
    scheduler_tasks: list[asyncio.Task] = []
    if should_run_reminder_scheduler():
        scheduler_tasks.append(asyncio.create_task(appointment_reminder_scheduler_loop(stop_event)))
    if should_run_daily_summary_scheduler():
        scheduler_tasks.append(asyncio.create_task(daily_summary_scheduler_loop(stop_event)))
    if should_run_trial_expiry_scheduler():
        scheduler_tasks.append(asyncio.create_task(trial_expiry_scheduler_loop(stop_event)))
    if should_run_plan_expiry_scheduler():
        scheduler_tasks.append(asyncio.create_task(plan_expiry_scheduler_loop(stop_event)))
    try:
        yield
    finally:
        stop_event.set()
        for task in scheduler_tasks:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task


app = FastAPI(
    title="DigiQ Super Admin API",
    version="1.0.0",
    docs_url="/api/docs" if settings.environment != "production" else None,
    redoc_url=None,
    openapi_url="/api/openapi.json" if settings.environment != "production" else None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-CSRF-Token", "Accept"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=(), geolocation=()"
    if (
        request.url.path.startswith("/api/auth")
        or request.url.path.startswith("/api/sessions")
        or request.url.path.startswith("/api/clinic-auth")
        or request.url.path.startswith("/api/clinic-registration")
        or request.url.path.startswith("/api/clinic-portal")
        or request.url.path.startswith("/api/clinics")
        or request.url.path.startswith("/api/specializations")
        or request.url.path.startswith("/api/doctors")
        or request.url.path.startswith("/api/doctor-auth")
        or request.url.path.startswith("/api/doctor-portal")
        or request.url.path.startswith("/api/frontdesk-auth")
        or request.url.path.startswith("/api/frontdesk-portal")
        or request.url.path.startswith("/api/plans")
        or request.url.path.startswith("/api/enquiries")
        or request.url.path.startswith("/api/public/enquiries")
        or request.url.path.startswith("/api/admin/support")
        or request.url.path.startswith("/api/admin/feedback")
        or request.url.path.startswith("/api/admin/documentation")
        or request.url.path.startswith("/api/patient/support")
        or request.url.path.startswith("/api/patient/feedback")
        or request.url.path.startswith("/api/patient/notifications")
    ):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
        response.headers["Pragma"] = "no-cache"
    return response


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException):
    if isinstance(exc.detail, dict):
        return JSONResponse(status_code=exc.status_code, content=exc.detail)
    return JSONResponse(status_code=exc.status_code, content={"error": str(exc.detail)})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    first = exc.errors()[0] if exc.errors() else None
    if first:
        loc = ".".join(str(p) for p in first.get("loc", []) if p != "body")
        msg = first.get("msg", "Invalid input.")
        error_text = f"{loc}: {msg}" if loc else msg
    else:
        error_text = "Invalid request payload."
    return JSONResponse(
        status_code=400,
        content={"error": error_text, "code": "VALIDATION_ERROR"},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception):
    logger.exception("Unhandled server error: %s", type(exc).__name__)
    return JSONResponse(
        status_code=500,
        content={"error": "An internal server error occurred.", "code": "INTERNAL_ERROR"},
    )


API_PREFIX = "/api"
app.include_router(health.router, prefix=API_PREFIX)
app.include_router(auth.router, prefix=API_PREFIX)
app.include_router(dashboard.router, prefix=API_PREFIX)
app.include_router(sessions.router, prefix=API_PREFIX)
app.include_router(audit.router, prefix=API_PREFIX)
app.include_router(admin_users.router, prefix=API_PREFIX)
app.include_router(communication_settings.router, prefix=API_PREFIX)
app.include_router(communication_templates.router, prefix=API_PREFIX)
app.include_router(communication_logs.router, prefix=API_PREFIX)
app.include_router(clinic_registration.router, prefix=API_PREFIX)
app.include_router(clinic_portal.router, prefix=API_PREFIX)
app.include_router(clinic_frontdesk.router, prefix=API_PREFIX)
app.include_router(clinic_queue.router, prefix=API_PREFIX)
app.include_router(clinics.router, prefix=API_PREFIX)
app.include_router(notifications.router, prefix=API_PREFIX)
app.include_router(clinic_auth.router, prefix=API_PREFIX)
app.include_router(specializations.router, prefix=API_PREFIX)
app.include_router(doctors.router, prefix=API_PREFIX)
app.include_router(doctor_auth.router, prefix=API_PREFIX)
app.include_router(doctor_portal.router, prefix=API_PREFIX)
app.include_router(frontdesk_auth.router, prefix=API_PREFIX)
app.include_router(frontdesk_portal.router, prefix=API_PREFIX)
app.include_router(plans.router, prefix=API_PREFIX)
app.include_router(enquiries.public_router, prefix=API_PREFIX)
app.include_router(enquiries.router, prefix=API_PREFIX)
app.include_router(patient_booking.router, prefix=API_PREFIX)
app.include_router(support_tickets.router, prefix=API_PREFIX)
app.include_router(feedback.router, prefix=API_PREFIX)
app.include_router(reports.router, prefix=API_PREFIX)
app.include_router(documentation.router, prefix=API_PREFIX)
