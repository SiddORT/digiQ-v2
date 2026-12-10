from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_superadmin
from app.routers.clinic_portal import ClinicAuthContext, require_clinic_session
from app.routers.doctor_auth import DoctorAuthContext, require_doctor_session
from app.routers.patient_booking import (
    PatientAuthContext,
    optional_patient_session,
    require_patient_session,
)
from app.security import SlidingWindowRateLimiter, extract_client_metadata
from app.services.feedback_service import (
    FeedbackError,
    compute_feedback_rating_summary,
    create_clinic_feedback,
    create_doctor_feedback,
    create_patient_feedback,
    delete_admin_feedback,
    delete_clinic_feedback,
    delete_doctor_feedback,
    delete_patient_feedback,
    dismiss_clinic_prompt,
    dismiss_doctor_prompt,
    get_clinic_prompt_status,
    get_doctor_prompt_status,
    list_admin_feedback,
    list_clinic_feedback,
    list_doctor_feedback,
    list_patient_feedback,
    list_public_approved_feedback,
    moderate_admin_feedback,
    submit_post_booking_feedback,
)
from app.services.rbac_service import get_scoped_clinic_ids

router = APIRouter(tags=["feedback"])

guest_feedback_rate_limiter = SlidingWindowRateLimiter(max_requests=20, window_seconds=900)


class PatientFeedbackCreateInput(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    comment: str | None = Field(default=None, max_length=2000)
    bookingId: str | None = Field(default=None, max_length=64)
    clinicId: str | None = Field(default=None, max_length=64)
    source: Literal["post_booking", "portal"] = "portal"


class PostBookingFeedbackInput(BaseModel):
    bookingId: str = Field(..., min_length=1, max_length=64)
    rating: int = Field(..., ge=1, le=5)
    comment: str | None = Field(default=None, max_length=2000)
    tokenCode: str | None = Field(default=None, max_length=32)
    patientPhone: str | None = Field(default=None, max_length=24)
    authorName: str | None = Field(default=None, max_length=160)


class ClinicFeedbackCreateInput(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    comment: str | None = Field(default=None, max_length=2000)
    source: Literal["portal", "daily_prompt"] = "portal"


class DoctorFeedbackCreateInput(BaseModel):
    rating: int = Field(..., ge=1, le=5)
    comment: str | None = Field(default=None, max_length=2000)
    clinicId: str | None = Field(default=None, max_length=64)
    source: Literal["portal", "daily_prompt"] = "portal"


class AdminFeedbackModerateInput(BaseModel):
    status: Literal["pending", "approved", "rejected"]
    note: str | None = Field(default=None, max_length=1000)


def _error_response(exc: FeedbackError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.message, "code": exc.code},
    )


# ---------------------------------------------------------------------------
# Patient Feedback Endpoints
# ---------------------------------------------------------------------------


@router.get("/patient/feedback")
def patient_list_feedback(
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_patient_feedback(db, patient=ctx.patient)


@router.post("/patient/feedback", status_code=201)
def patient_create_feedback(
    payload: PatientFeedbackCreateInput,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        item = create_patient_feedback(
            db,
            patient=ctx.patient,
            rating=payload.rating,
            comment=payload.comment,
            booking_id_raw=payload.bookingId,
            clinic_id_raw=payload.clinicId,
            source=payload.source,
        )
        return {"feedback": item, "message": "Thank you for sharing your feedback."}
    except FeedbackError as exc:
        return _error_response(exc)


@router.delete("/patient/feedback/{feedback_id}")
def patient_delete_feedback(
    feedback_id: str,
    ctx: PatientAuthContext = Depends(require_patient_session),
    db: Session = Depends(get_db),
):
    try:
        result = delete_patient_feedback(db, patient=ctx.patient, feedback_id_raw=feedback_id)
        return {**result, "message": "Feedback removed."}
    except FeedbackError as exc:
        return _error_response(exc)


@router.post("/patient/public/feedback", status_code=201)
def public_post_booking_feedback(
    payload: PostBookingFeedbackInput,
    request: Request,
    patient_ctx: PatientAuthContext | None = Depends(optional_patient_session),
    db: Session = Depends(get_db),
):
    if patient_ctx is None:
        metadata = extract_client_metadata(request)
        allowed, retry_after = guest_feedback_rate_limiter.check_and_record(metadata.ip_address)
        if not allowed:
            raise HTTPException(
                status_code=429,
                detail={
                    "error": "Too many feedback submissions. Please try again later.",
                    "code": "RATE_LIMITED",
                    "retryAfterSeconds": retry_after,
                },
            )
    try:
        item = submit_post_booking_feedback(
            db,
            booking_id_raw=payload.bookingId,
            rating=payload.rating,
            comment=payload.comment,
            token_code=payload.tokenCode,
            patient_phone_raw=payload.patientPhone,
            author_name_raw=payload.authorName,
            signed_in_patient=patient_ctx.patient if patient_ctx else None,
        )
        return {"feedback": item, "message": "Thank you for rating your booking experience."}
    except FeedbackError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Clinic Portal Feedback Endpoints
# ---------------------------------------------------------------------------


@router.get("/clinic-portal/feedback/prompt-status")
def clinic_feedback_prompt_status(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_clinic_prompt_status(db, clinic=ctx.clinic, branch=ctx.branch)


@router.post("/clinic-portal/feedback/prompt-dismiss")
def clinic_feedback_prompt_dismiss(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return dismiss_clinic_prompt(db, clinic=ctx.clinic, branch=ctx.branch)


@router.get("/clinic-portal/feedback")
def clinic_list_feedback(
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_clinic_feedback(db, clinic=ctx.clinic, branch=ctx.branch)


@router.post("/clinic-portal/feedback", status_code=201)
def clinic_create_feedback(
    payload: ClinicFeedbackCreateInput,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        item = create_clinic_feedback(
            db,
            clinic=ctx.clinic,
            branch=ctx.branch,
            rating=payload.rating,
            comment=payload.comment,
            source=payload.source,
        )
        return {"feedback": item, "message": "Thank you for sharing your clinic feedback."}
    except FeedbackError as exc:
        return _error_response(exc)


@router.delete("/clinic-portal/feedback/{feedback_id}")
def clinic_delete_feedback(
    feedback_id: str,
    ctx: ClinicAuthContext = Depends(require_clinic_session),
    db: Session = Depends(get_db),
):
    try:
        result = delete_clinic_feedback(
            db, clinic=ctx.clinic, branch=ctx.branch, feedback_id_raw=feedback_id
        )
        return {**result, "message": "Feedback removed."}
    except FeedbackError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Doctor Portal Feedback Endpoints
# ---------------------------------------------------------------------------


@router.get("/doctor-portal/feedback/prompt-status")
def doctor_feedback_prompt_status(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    return get_doctor_prompt_status(db, doctor_account=ctx.account)


@router.post("/doctor-portal/feedback/prompt-dismiss")
def doctor_feedback_prompt_dismiss(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    return dismiss_doctor_prompt(db, doctor_account=ctx.account)


@router.get("/doctor-portal/feedback")
def doctor_list_feedback(
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
) -> dict:
    return list_doctor_feedback(db, doctor_account=ctx.account)


@router.post("/doctor-portal/feedback", status_code=201)
def doctor_create_feedback(
    payload: DoctorFeedbackCreateInput,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    try:
        item = create_doctor_feedback(
            db,
            doctor_account=ctx.account,
            rating=payload.rating,
            comment=payload.comment,
            clinic_id_raw=payload.clinicId,
            source=payload.source,
        )
        return {"feedback": item, "message": "Thank you for sharing your feedback."}
    except FeedbackError as exc:
        return _error_response(exc)


@router.delete("/doctor-portal/feedback/{feedback_id}")
def doctor_delete_feedback(
    feedback_id: str,
    ctx: DoctorAuthContext = Depends(require_doctor_session),
    db: Session = Depends(get_db),
):
    try:
        result = delete_doctor_feedback(
            db, doctor_account=ctx.account, feedback_id_raw=feedback_id
        )
        return {**result, "message": "Feedback removed."}
    except FeedbackError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Admin Moderation & Rating Summary Endpoints
# ---------------------------------------------------------------------------


@router.get("/admin/feedback/summary")
def admin_feedback_summary(
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
) -> dict:
    scoped = get_scoped_clinic_ids(db, ctx.user)
    return compute_feedback_rating_summary(db, scoped_clinic_ids=scoped)


@router.get("/admin/feedback")
def admin_list_feedback(
    role: Literal["all", "patient", "clinic", "doctor"] = Query(default="all"),
    rating: int | None = Query(default=None, ge=1, le=5),
    status: Literal["all", "pending", "approved", "rejected"] = Query(default="all"),
    clinicId: str | None = Query(default=None, max_length=64),
    search: str | None = Query(default=None, max_length=120),
    includeDeleted: bool = Query(default=False),
    page: int = Query(default=1, ge=1, le=500),
    pageSize: int = Query(default=20, ge=5, le=100),
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    try:
        return list_admin_feedback(
            db,
            user=ctx.user,
            role=role,
            rating=rating,
            status=status,
            clinic_id_raw=clinicId,
            search=search,
            include_deleted=includeDeleted,
            page=page,
            page_size=pageSize,
        )
    except FeedbackError as exc:
        return _error_response(exc)


@router.patch("/admin/feedback/{feedback_id}/moderation")
def admin_moderate_feedback(
    feedback_id: str,
    payload: AdminFeedbackModerateInput,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    try:
        item = moderate_admin_feedback(
            db,
            ctx=ctx,
            feedback_id_raw=feedback_id,
            status=payload.status,
            note=payload.note,
        )
        return {"feedback": item, "message": f"Feedback marked as {payload.status}."}
    except FeedbackError as exc:
        return _error_response(exc)


@router.delete("/admin/feedback/{feedback_id}")
def admin_delete_feedback(
    feedback_id: str,
    ctx: AuthContext = Depends(require_superadmin),
    db: Session = Depends(get_db),
):
    try:
        result = delete_admin_feedback(db, ctx=ctx, feedback_id_raw=feedback_id)
        return {**result, "message": "Feedback removed."}
    except FeedbackError as exc:
        return _error_response(exc)


# ---------------------------------------------------------------------------
# Public Landing Carousel Endpoint
# ---------------------------------------------------------------------------


@router.get("/public/feedback")
def public_list_approved_feedback(
    role: Literal["all", "patient", "clinic", "doctor"] = Query(default="all"),
    limit: int = Query(default=12, ge=1, le=50),
    db: Session = Depends(get_db),
) -> dict:
    return list_public_approved_feedback(db, role=role, limit=limit)
