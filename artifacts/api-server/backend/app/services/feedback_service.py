import uuid
from datetime import date, datetime, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.dependencies import AuthContext
from app.models import (
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    DoctorAccount,
    FeedbackEntry,
    FeedbackPromptState,
    PatientAccount,
    QueueBooking,
    utcnow,
)
from app.routers.clinic_registration import normalize_phone
from app.services.audit_service import record_audit_log
from app.services.doctor_name_service import format_doctor
from app.services.patient_booking_service import today_ist
from app.services.rbac_service import get_scoped_clinic_ids

VALID_ROLES = ("patient", "clinic", "doctor")
VALID_MODERATION_STATUSES = ("pending", "approved", "rejected")
VALID_SOURCES = ("post_booking", "portal", "daily_prompt")

ROLE_LABELS: dict[str, str] = {
    "patient": "Patient",
    "clinic": "Clinic Partner",
    "doctor": "Doctor",
}

MODERATION_STATUS_LABELS: dict[str, str] = {
    "pending": "Pending Review",
    "approved": "Approved",
    "rejected": "Rejected",
}

MAX_COMMENT_LENGTH = 2000


class FeedbackError(Exception):
    def __init__(self, message: str, code: str = "FEEDBACK_ERROR", status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def _parse_uuid(raw: str, label: str, code: str) -> uuid.UUID:
    try:
        return uuid.UUID(raw.strip())
    except (ValueError, AttributeError):
        raise FeedbackError(f"Invalid {label} format.", code=code, status_code=400)


def _validate_rating_and_comment(rating: int, comment: str | None) -> tuple[int, str | None]:
    if not isinstance(rating, int) or rating < 1 or rating > 5:
        raise FeedbackError("Rating must be a whole number between 1 and 5.", code="INVALID_RATING", status_code=400)
    clean_comment: str | None = None
    if comment is not None:
        trimmed = comment.strip()
        if trimmed:
            if len(trimmed) > MAX_COMMENT_LENGTH:
                raise FeedbackError(
                    f"Comment cannot exceed {MAX_COMMENT_LENGTH} characters.",
                    code="COMMENT_TOO_LONG",
                    status_code=400,
                )
            clean_comment = trimmed
    return rating, clean_comment


def _normalize_source(source: str | None, default: str = "portal") -> str:
    if not source or not source.strip():
        return default
    clean = source.strip().lower()
    if clean not in VALID_SOURCES:
        return default
    return clean


def _pct(num: int, den: int) -> float:
    if den <= 0:
        return 0.0
    return round((num / den) * 100.0, 1)


def _feedback_eager_options():
    return (
        joinedload(FeedbackEntry.clinic),
        joinedload(FeedbackEntry.branch),
        joinedload(FeedbackEntry.booking),
        joinedload(FeedbackEntry.moderated_by),
    )


def serialize_portal_feedback(entry: FeedbackEntry) -> dict:
    return {
        "id": str(entry.id),
        "authorRole": entry.author_role,
        "roleLabel": ROLE_LABELS.get(entry.author_role, entry.author_role),
        "rating": entry.rating,
        "comment": entry.comment,
        "source": entry.source,
        "moderationStatus": entry.moderation_status,
        "moderationStatusLabel": MODERATION_STATUS_LABELS.get(entry.moderation_status, entry.moderation_status),
        "clinicId": str(entry.clinic_id) if entry.clinic_id else None,
        "clinicName": entry.clinic.clinic_name if entry.clinic else None,
        "branchId": str(entry.branch_id) if entry.branch_id else None,
        "branchName": entry.branch.branch_name if entry.branch else None,
        "bookingId": str(entry.booking_id) if entry.booking_id else None,
        "bookingTokenCode": entry.booking.token_code if entry.booking else None,
        "createdAt": _iso(entry.created_at),
        "updatedAt": _iso(entry.updated_at),
    }


def serialize_admin_feedback(entry: FeedbackEntry) -> dict:
    return {
        "id": str(entry.id),
        "authorRole": entry.author_role,
        "roleLabel": ROLE_LABELS.get(entry.author_role, entry.author_role),
        "authorName": entry.author_name,
        "authorPhone": entry.author_phone,
        "authorCity": entry.author_city,
        "patientId": str(entry.patient_id) if entry.patient_id else None,
        "clinicId": str(entry.clinic_id) if entry.clinic_id else None,
        "clinicName": entry.clinic.clinic_name if entry.clinic else None,
        "branchId": str(entry.branch_id) if entry.branch_id else None,
        "branchName": entry.branch.branch_name if entry.branch else None,
        "doctorAccountId": str(entry.doctor_account_id) if entry.doctor_account_id else None,
        "clinicDoctorId": str(entry.clinic_doctor_id) if entry.clinic_doctor_id else None,
        "bookingId": str(entry.booking_id) if entry.booking_id else None,
        "bookingTokenCode": entry.booking.token_code if entry.booking else None,
        "source": entry.source,
        "rating": entry.rating,
        "comment": entry.comment,
        "moderationStatus": entry.moderation_status,
        "moderationStatusLabel": MODERATION_STATUS_LABELS.get(entry.moderation_status, entry.moderation_status),
        "moderatedById": str(entry.moderated_by_id) if entry.moderated_by_id else None,
        "moderatedByName": entry.moderated_by.name if entry.moderated_by else None,
        "moderatedAt": _iso(entry.moderated_at),
        "moderationNote": entry.moderation_note,
        "isDeleted": bool(entry.is_deleted),
        "deletedAt": _iso(entry.deleted_at),
        "deletedByRole": entry.deleted_by_role,
        "createdAt": _iso(entry.created_at),
        "updatedAt": _iso(entry.updated_at),
    }


def serialize_public_feedback(entry: FeedbackEntry) -> dict:
    fallback_name = {
        "patient": "Verified Patient",
        "clinic": "DigiQ Clinic Partner",
        "doctor": "DigiQ Doctor",
    }.get(entry.author_role, "DigiQ User")
    display_name = (entry.author_name or "").strip() or fallback_name
    clinic_name = entry.clinic.clinic_name if entry.clinic else None
    city = (entry.author_city or "").strip() or (
        entry.branch.city if entry.branch and entry.branch.city else (entry.clinic.city if entry.clinic else None)
    )
    return {
        "id": str(entry.id),
        "displayName": display_name,
        "role": entry.author_role,
        "roleLabel": ROLE_LABELS.get(entry.author_role, entry.author_role),
        "rating": entry.rating,
        "comment": entry.comment,
        "clinicName": clinic_name,
        "city": city,
        "createdAt": _iso(entry.created_at),
    }


def _reload_entry(db: Session, entry_id: uuid.UUID) -> FeedbackEntry:
    entry = db.scalar(
        select(FeedbackEntry).options(*_feedback_eager_options()).where(FeedbackEntry.id == entry_id)
    )
    assert entry is not None
    return entry


# ---------------------------------------------------------------------------
# Daily Prompt Eligibility & Dismissal (IST Calendar Day)
# ---------------------------------------------------------------------------


def _find_clinic_prompt_state(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    prompt_date: date,
) -> FeedbackPromptState | None:
    stmt = select(FeedbackPromptState).where(
        FeedbackPromptState.actor_role == "clinic",
        FeedbackPromptState.clinic_id == clinic_id,
        FeedbackPromptState.prompt_date == prompt_date,
    )
    if branch_id is None:
        stmt = stmt.where(FeedbackPromptState.branch_id.is_(None))
    else:
        stmt = stmt.where(FeedbackPromptState.branch_id == branch_id)
    return db.scalar(stmt)


def _find_doctor_prompt_state(
    db: Session,
    *,
    doctor_account_id: uuid.UUID,
    prompt_date: date,
) -> FeedbackPromptState | None:
    return db.scalar(
        select(FeedbackPromptState).where(
            FeedbackPromptState.actor_role == "doctor",
            FeedbackPromptState.doctor_account_id == doctor_account_id,
            FeedbackPromptState.prompt_date == prompt_date,
        )
    )


def get_clinic_prompt_status(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
) -> dict:
    today = today_ist()
    state = _find_clinic_prompt_state(
        db,
        clinic_id=clinic.id,
        branch_id=branch.id if branch else None,
        prompt_date=today,
    )
    if state is None:
        return {
            "shouldPrompt": True,
            "promptDate": today.isoformat(),
            "status": "eligible",
            "lastActionAt": None,
        }
    return {
        "shouldPrompt": False,
        "promptDate": today.isoformat(),
        "status": state.action,
        "lastActionAt": _iso(state.updated_at or state.created_at),
    }


def _upsert_clinic_prompt_state(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    action: str,
) -> FeedbackPromptState:
    today = today_ist()
    branch_id = branch.id if branch else None
    state = _find_clinic_prompt_state(db, clinic_id=clinic.id, branch_id=branch_id, prompt_date=today)
    now = utcnow()
    if state is None:
        state = FeedbackPromptState(
            actor_role="clinic",
            clinic_id=clinic.id,
            branch_id=branch_id,
            prompt_date=today,
            action=action,
        )
        db.add(state)
    else:
        # Preserve 'submitted' if already submitted today
        if state.action != "submitted" or action == "submitted":
            state.action = action
        state.updated_at = now
    db.flush()
    return state


def dismiss_clinic_prompt(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
) -> dict:
    state = _upsert_clinic_prompt_state(db, clinic=clinic, branch=branch, action="dismissed")
    db.commit()
    return {
        "shouldPrompt": False,
        "promptDate": state.prompt_date.isoformat(),
        "status": state.action,
        "lastActionAt": _iso(state.updated_at or state.created_at),
    }


def get_doctor_prompt_status(
    db: Session,
    *,
    doctor_account: DoctorAccount,
) -> dict:
    today = today_ist()
    state = _find_doctor_prompt_state(db, doctor_account_id=doctor_account.id, prompt_date=today)
    if state is None:
        return {
            "shouldPrompt": True,
            "promptDate": today.isoformat(),
            "status": "eligible",
            "lastActionAt": None,
        }
    return {
        "shouldPrompt": False,
        "promptDate": today.isoformat(),
        "status": state.action,
        "lastActionAt": _iso(state.updated_at or state.created_at),
    }


def _upsert_doctor_prompt_state(
    db: Session,
    *,
    doctor_account: DoctorAccount,
    action: str,
) -> FeedbackPromptState:
    today = today_ist()
    state = _find_doctor_prompt_state(db, doctor_account_id=doctor_account.id, prompt_date=today)
    now = utcnow()
    if state is None:
        state = FeedbackPromptState(
            actor_role="doctor",
            doctor_account_id=doctor_account.id,
            prompt_date=today,
            action=action,
        )
        db.add(state)
    else:
        if state.action != "submitted" or action == "submitted":
            state.action = action
        state.updated_at = now
    db.flush()
    return state


def dismiss_doctor_prompt(
    db: Session,
    *,
    doctor_account: DoctorAccount,
) -> dict:
    state = _upsert_doctor_prompt_state(db, doctor_account=doctor_account, action="dismissed")
    db.commit()
    return {
        "shouldPrompt": False,
        "promptDate": state.prompt_date.isoformat(),
        "status": state.action,
        "lastActionAt": _iso(state.updated_at or state.created_at),
    }


# ---------------------------------------------------------------------------
# Patient Portal & Post-Booking Feedback
# ---------------------------------------------------------------------------


def _normalize_phone_safe(raw: str | None) -> str | None:
    if not raw or not raw.strip():
        return None
    try:
        return normalize_phone(raw)
    except Exception:
        digits = "".join(ch for ch in raw if ch.isdigit())
        return digits[-10:] if len(digits) >= 10 else raw.strip()


def _booking_belongs_to_patient(booking: QueueBooking, patient: PatientAccount) -> bool:
    if booking.patient_id is not None and booking.patient_id == patient.id:
        return True
    p_norm = _normalize_phone_safe(patient.phone)
    b_norm = _normalize_phone_safe(booking.patient_phone)
    return bool(p_norm and b_norm and p_norm == b_norm)


def _portal_summary_for_items(items: list[FeedbackEntry]) -> dict:
    total = len(items)
    avg = round(sum(e.rating for e in items) / total, 2) if total > 0 else None
    approved = sum(1 for e in items if e.moderation_status == "approved")
    pending = sum(1 for e in items if e.moderation_status == "pending")
    rejected = sum(1 for e in items if e.moderation_status == "rejected")
    return {
        "total": total,
        "averageRating": avg,
        "approved": approved,
        "pending": pending,
        "rejected": rejected,
    }


def list_patient_feedback(db: Session, *, patient: PatientAccount) -> dict:
    p_phone = _normalize_phone_safe(patient.phone)
    phone_variants = {patient.phone}
    if p_phone:
        phone_variants.add(p_phone)
    stmt = (
        select(FeedbackEntry)
        .options(*_feedback_eager_options())
        .where(
            FeedbackEntry.author_role == "patient",
            FeedbackEntry.is_deleted.is_(False),
            or_(
                FeedbackEntry.patient_id == patient.id,
                FeedbackEntry.author_phone.in_(phone_variants),
            ),
        )
        .order_by(FeedbackEntry.created_at.desc())
    )
    entries = list(db.scalars(stmt).unique().all())
    return {
        "items": [serialize_portal_feedback(e) for e in entries],
        "total": len(entries),
        "summary": _portal_summary_for_items(entries),
    }


def create_patient_feedback(
    db: Session,
    *,
    patient: PatientAccount,
    rating: int,
    comment: str | None,
    booking_id_raw: str | None = None,
    clinic_id_raw: str | None = None,
    source: str | None = "portal",
) -> dict:
    clean_rating, clean_comment = _validate_rating_and_comment(rating, comment)
    clean_source = _normalize_source(source, default="portal")

    booking: QueueBooking | None = None
    clinic: ClinicRegistration | None = None
    branch_id: uuid.UUID | None = None
    clinic_doctor_id: uuid.UUID | None = None
    author_city: str | None = None

    if booking_id_raw and booking_id_raw.strip():
        booking_uuid = _parse_uuid(booking_id_raw, "booking ID", "INVALID_BOOKING_ID")
        booking = db.scalar(
            select(QueueBooking)
            .options(joinedload(QueueBooking.clinic), joinedload(QueueBooking.branch))
            .where(QueueBooking.id == booking_uuid)
        )
        if booking is None or not _booking_belongs_to_patient(booking, patient):
            raise FeedbackError("Booking not found.", code="BOOKING_NOT_FOUND", status_code=404)
        existing_for_booking = db.scalar(
            select(FeedbackEntry.id).where(
                FeedbackEntry.booking_id == booking.id,
                FeedbackEntry.is_deleted.is_(False),
            )
        )
        if existing_for_booking is not None:
            raise FeedbackError(
                "Feedback has already been submitted for this booking.",
                code="FEEDBACK_ALREADY_SUBMITTED",
                status_code=409,
            )
        clinic = booking.clinic
        branch_id = booking.branch_id
        clinic_doctor_id = booking.doctor_id
        author_city = (
            booking.branch.city
            if booking.branch and booking.branch.city
            else (booking.clinic.city if booking.clinic else None)
        )
    elif clinic_id_raw and clinic_id_raw.strip():
        clinic_uuid = _parse_uuid(clinic_id_raw, "clinic ID", "INVALID_CLINIC_ID")
        clinic = db.scalar(select(ClinicRegistration).where(ClinicRegistration.id == clinic_uuid))
        if clinic is None:
            raise FeedbackError("Clinic not found.", code="CLINIC_NOT_FOUND", status_code=404)
        author_city = clinic.city

    entry = FeedbackEntry(
        author_role="patient",
        patient_id=patient.id,
        clinic_id=clinic.id if clinic else None,
        branch_id=branch_id,
        clinic_doctor_id=clinic_doctor_id,
        booking_id=booking.id if booking else None,
        author_name=(patient.full_name or "").strip() or "Verified Patient",
        author_phone=patient.phone,
        author_city=author_city,
        source=clean_source,
        rating=clean_rating,
        comment=clean_comment,
        moderation_status="pending",
        is_deleted=False,
    )
    db.add(entry)
    db.commit()
    return serialize_portal_feedback(_reload_entry(db, entry.id))


def delete_patient_feedback(
    db: Session,
    *,
    patient: PatientAccount,
    feedback_id_raw: str,
) -> dict:
    feedback_uuid = _parse_uuid(feedback_id_raw, "feedback ID", "INVALID_FEEDBACK_ID")
    p_phone = _normalize_phone_safe(patient.phone)
    phone_variants = {patient.phone}
    if p_phone:
        phone_variants.add(p_phone)
    entry = db.scalar(
        select(FeedbackEntry).where(
            FeedbackEntry.id == feedback_uuid,
            FeedbackEntry.author_role == "patient",
            FeedbackEntry.is_deleted.is_(False),
            or_(
                FeedbackEntry.patient_id == patient.id,
                FeedbackEntry.author_phone.in_(phone_variants),
            ),
        )
    )
    if entry is None:
        raise FeedbackError("Feedback entry not found.", code="FEEDBACK_NOT_FOUND", status_code=404)

    now = utcnow()
    entry.is_deleted = True
    entry.deleted_at = now
    entry.deleted_by_role = "patient"
    entry.updated_at = now
    db.commit()
    return {"id": str(entry.id), "deleted": True}


def submit_post_booking_feedback(
    db: Session,
    *,
    booking_id_raw: str,
    rating: int,
    comment: str | None,
    token_code: str | None = None,
    patient_phone_raw: str | None = None,
    author_name_raw: str | None = None,
    signed_in_patient: PatientAccount | None = None,
) -> dict:
    clean_rating, clean_comment = _validate_rating_and_comment(rating, comment)
    booking_uuid = _parse_uuid(booking_id_raw, "booking ID", "INVALID_BOOKING_ID")
    booking = db.scalar(
        select(QueueBooking)
        .options(joinedload(QueueBooking.clinic), joinedload(QueueBooking.branch))
        .where(QueueBooking.id == booking_uuid)
    )
    if booking is None:
        raise FeedbackError("Booking not found.", code="BOOKING_NOT_FOUND", status_code=404)

    if signed_in_patient is not None:
        if not _booking_belongs_to_patient(booking, signed_in_patient):
            raise FeedbackError(
                "You can only submit feedback for your own booking.",
                code="BOOKING_OWNERSHIP_MISMATCH",
                status_code=403,
            )
    else:
        # Guest verification: require either matching tokenCode or matching patientPhone
        token_ok = bool(
            token_code
            and token_code.strip()
            and booking.token_code
            and token_code.strip().upper() == booking.token_code.strip().upper()
        )
        phone_ok = False
        if patient_phone_raw and patient_phone_raw.strip():
            in_phone = _normalize_phone_safe(patient_phone_raw)
            bk_phone = _normalize_phone_safe(booking.patient_phone)
            phone_ok = bool(in_phone and bk_phone and in_phone == bk_phone)
        if not token_ok and not phone_ok:
            raise FeedbackError(
                "Booking verification failed. Please provide a valid token code or booking phone number.",
                code="BOOKING_VERIFICATION_FAILED",
                status_code=403,
            )

    existing_for_booking = db.scalar(
        select(FeedbackEntry.id).where(
            FeedbackEntry.booking_id == booking.id,
            FeedbackEntry.is_deleted.is_(False),
        )
    )
    if existing_for_booking is not None:
        raise FeedbackError(
            "Feedback has already been submitted for this booking.",
            code="FEEDBACK_ALREADY_SUBMITTED",
            status_code=409,
        )

    display_name = (
        (author_name_raw or "").strip()
        or (signed_in_patient.full_name.strip() if signed_in_patient and signed_in_patient.full_name else "")
        or (booking.patient_name or "").strip()
        or "Verified Patient"
    )
    author_city = (
        booking.branch.city
        if booking.branch and booking.branch.city
        else (booking.clinic.city if booking.clinic else None)
    )

    entry = FeedbackEntry(
        author_role="patient",
        patient_id=signed_in_patient.id if signed_in_patient else booking.patient_id,
        clinic_id=booking.clinic_id,
        branch_id=booking.branch_id,
        clinic_doctor_id=booking.doctor_id,
        booking_id=booking.id,
        author_name=display_name[:160],
        author_phone=booking.patient_phone,
        author_city=author_city,
        source="post_booking",
        rating=clean_rating,
        comment=clean_comment,
        moderation_status="pending",
        is_deleted=False,
    )
    db.add(entry)
    db.commit()
    return serialize_portal_feedback(_reload_entry(db, entry.id))


# ---------------------------------------------------------------------------
# Clinic Portal Feedback
# ---------------------------------------------------------------------------


def list_clinic_feedback(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
) -> dict:
    stmt = (
        select(FeedbackEntry)
        .options(*_feedback_eager_options())
        .where(
            FeedbackEntry.author_role == "clinic",
            FeedbackEntry.clinic_id == clinic.id,
            FeedbackEntry.is_deleted.is_(False),
        )
        .order_by(FeedbackEntry.created_at.desc())
    )
    if branch is not None:
        stmt = stmt.where(FeedbackEntry.branch_id == branch.id)
    else:
        stmt = stmt.where(FeedbackEntry.branch_id.is_(None))
    entries = list(db.scalars(stmt).unique().all())
    return {
        "items": [serialize_portal_feedback(e) for e in entries],
        "total": len(entries),
        "summary": _portal_summary_for_items(entries),
    }


def create_clinic_feedback(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    rating: int,
    comment: str | None,
    source: str | None = "portal",
) -> dict:
    clean_rating, clean_comment = _validate_rating_and_comment(rating, comment)
    clean_source = _normalize_source(source, default="portal")
    author_name = f"{clinic.clinic_name} - {branch.branch_name}" if branch else clinic.clinic_name
    author_city = (branch.city if branch and branch.city else clinic.city) or None

    entry = FeedbackEntry(
        author_role="clinic",
        clinic_id=clinic.id,
        branch_id=branch.id if branch else None,
        author_name=author_name[:160],
        author_phone=(branch.phone if branch and branch.phone else clinic.phone),
        author_city=author_city,
        source=clean_source,
        rating=clean_rating,
        comment=clean_comment,
        moderation_status="pending",
        is_deleted=False,
    )
    db.add(entry)
    _upsert_clinic_prompt_state(db, clinic=clinic, branch=branch, action="submitted")
    db.commit()
    return serialize_portal_feedback(_reload_entry(db, entry.id))


def delete_clinic_feedback(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    feedback_id_raw: str,
) -> dict:
    feedback_uuid = _parse_uuid(feedback_id_raw, "feedback ID", "INVALID_FEEDBACK_ID")
    stmt = select(FeedbackEntry).where(
        FeedbackEntry.id == feedback_uuid,
        FeedbackEntry.author_role == "clinic",
        FeedbackEntry.clinic_id == clinic.id,
        FeedbackEntry.is_deleted.is_(False),
    )
    if branch is not None:
        stmt = stmt.where(FeedbackEntry.branch_id == branch.id)
    else:
        stmt = stmt.where(FeedbackEntry.branch_id.is_(None))
    entry = db.scalar(stmt)
    if entry is None:
        raise FeedbackError("Feedback entry not found.", code="FEEDBACK_NOT_FOUND", status_code=404)

    now = utcnow()
    entry.is_deleted = True
    entry.deleted_at = now
    entry.deleted_by_role = "clinic"
    entry.updated_at = now
    db.commit()
    return {"id": str(entry.id), "deleted": True}


# ---------------------------------------------------------------------------
# Doctor Portal Feedback
# ---------------------------------------------------------------------------


def list_doctor_feedback(
    db: Session,
    *,
    doctor_account: DoctorAccount,
) -> dict:
    stmt = (
        select(FeedbackEntry)
        .options(*_feedback_eager_options())
        .where(
            FeedbackEntry.author_role == "doctor",
            FeedbackEntry.doctor_account_id == doctor_account.id,
            FeedbackEntry.is_deleted.is_(False),
        )
        .order_by(FeedbackEntry.created_at.desc())
    )
    entries = list(db.scalars(stmt).unique().all())
    return {
        "items": [serialize_portal_feedback(e) for e in entries],
        "total": len(entries),
        "summary": _portal_summary_for_items(entries),
    }


def create_doctor_feedback(
    db: Session,
    *,
    doctor_account: DoctorAccount,
    rating: int,
    comment: str | None,
    clinic_id_raw: str | None = None,
    source: str | None = "portal",
) -> dict:
    clean_rating, clean_comment = _validate_rating_and_comment(rating, comment)
    clean_source = _normalize_source(source, default="portal")

    linked_clinic: ClinicRegistration | None = None
    linked_clinic_doctor: ClinicDoctor | None = None
    if clinic_id_raw and clinic_id_raw.strip():
        clinic_uuid = _parse_uuid(clinic_id_raw, "clinic ID", "INVALID_CLINIC_ID")
        linked_clinic_doctor = db.scalar(
            select(ClinicDoctor)
            .options(joinedload(ClinicDoctor.clinic))
            .where(
                ClinicDoctor.doctor_account_id == doctor_account.id,
                ClinicDoctor.clinic_id == clinic_uuid,
                ClinicDoctor.portal_link_status == "accepted",
            )
        )
        if linked_clinic_doctor is None or linked_clinic_doctor.clinic is None:
            raise FeedbackError("Linked clinic not found.", code="CLINIC_NOT_FOUND", status_code=404)
        linked_clinic = linked_clinic_doctor.clinic
    else:
        # Pick primary accepted clinic for city context if available
        linked_clinic_doctor = db.scalar(
            select(ClinicDoctor)
            .options(joinedload(ClinicDoctor.clinic))
            .where(
                ClinicDoctor.doctor_account_id == doctor_account.id,
                ClinicDoctor.portal_link_status == "accepted",
            )
            .order_by(ClinicDoctor.created_at.asc())
        )
        if linked_clinic_doctor is not None and linked_clinic_doctor.clinic is not None:
            linked_clinic = linked_clinic_doctor.clinic

    author_city = linked_clinic.city if linked_clinic else None
    entry = FeedbackEntry(
        author_role="doctor",
        doctor_account_id=doctor_account.id,
        clinic_id=linked_clinic.id if linked_clinic else None,
        clinic_doctor_id=linked_clinic_doctor.id if linked_clinic_doctor else None,
        author_name=format_doctor(doctor_account, fallback="DigiQ Doctor"),
        author_phone=doctor_account.phone,
        author_city=author_city,
        source=clean_source,
        rating=clean_rating,
        comment=clean_comment,
        moderation_status="pending",
        is_deleted=False,
    )
    db.add(entry)
    _upsert_doctor_prompt_state(db, doctor_account=doctor_account, action="submitted")
    db.commit()
    return serialize_portal_feedback(_reload_entry(db, entry.id))


def delete_doctor_feedback(
    db: Session,
    *,
    doctor_account: DoctorAccount,
    feedback_id_raw: str,
) -> dict:
    feedback_uuid = _parse_uuid(feedback_id_raw, "feedback ID", "INVALID_FEEDBACK_ID")
    entry = db.scalar(
        select(FeedbackEntry).where(
            FeedbackEntry.id == feedback_uuid,
            FeedbackEntry.author_role == "doctor",
            FeedbackEntry.doctor_account_id == doctor_account.id,
            FeedbackEntry.is_deleted.is_(False),
        )
    )
    if entry is None:
        raise FeedbackError("Feedback entry not found.", code="FEEDBACK_NOT_FOUND", status_code=404)

    now = utcnow()
    entry.is_deleted = True
    entry.deleted_at = now
    entry.deleted_by_role = "doctor"
    entry.updated_at = now
    db.commit()
    return {"id": str(entry.id), "deleted": True}


# ---------------------------------------------------------------------------
# Admin Moderation & Average Rating Summary
# ---------------------------------------------------------------------------


def compute_feedback_rating_summary(
    db: Session,
    *,
    scoped_clinic_ids: set[uuid.UUID] | None = None,
) -> dict:
    if scoped_clinic_ids is not None and len(scoped_clinic_ids) == 0:
        return {
            "totalCount": 0,
            "overallAverageRating": None,
            "statusCounts": {"pending": 0, "approved": 0, "rejected": 0},
            "byRole": {
                "patient": {"count": 0, "averageRating": None},
                "clinic": {"count": 0, "averageRating": None},
                "doctor": {"count": 0, "averageRating": None},
            },
            "starDistribution": [
                {"rating": star, "count": 0, "sharePct": 0.0} for star in (5, 4, 3, 2, 1)
            ],
        }

    base_conds = [FeedbackEntry.is_deleted.is_(False)]
    if scoped_clinic_ids is not None:
        base_conds.append(FeedbackEntry.clinic_id.in_(scoped_clinic_ids))

    # Role-wise counts & average ratings
    role_rows = db.execute(
        select(
            FeedbackEntry.author_role,
            func.count(FeedbackEntry.id),
            func.avg(FeedbackEntry.rating),
        )
        .where(*base_conds)
        .group_by(FeedbackEntry.author_role)
    ).all()

    by_role: dict[str, dict] = {
        r: {"count": 0, "averageRating": None} for r in VALID_ROLES
    }
    total_count = 0
    weighted_sum = 0.0
    for role_key, cnt, avg_val in role_rows:
        c = int(cnt or 0)
        if role_key in by_role:
            by_role[role_key] = {
                "count": c,
                "averageRating": round(float(avg_val), 2) if c > 0 and avg_val is not None else None,
            }
        total_count += c
        if avg_val is not None:
            weighted_sum += float(avg_val) * c

    overall_avg = round(weighted_sum / total_count, 2) if total_count > 0 else None

    # Status counts
    status_rows = db.execute(
        select(FeedbackEntry.moderation_status, func.count(FeedbackEntry.id))
        .where(*base_conds)
        .group_by(FeedbackEntry.moderation_status)
    ).all()
    status_counts = {"pending": 0, "approved": 0, "rejected": 0}
    for st, cnt in status_rows:
        if st in status_counts:
            status_counts[st] = int(cnt or 0)

    # Star distribution (5 -> 1)
    star_rows = db.execute(
        select(FeedbackEntry.rating, func.count(FeedbackEntry.id))
        .where(*base_conds)
        .group_by(FeedbackEntry.rating)
    ).all()
    star_map = {int(r): int(cnt or 0) for r, cnt in star_rows}
    star_distribution = [
        {
            "rating": star,
            "count": star_map.get(star, 0),
            "sharePct": _pct(star_map.get(star, 0), total_count),
        }
        for star in (5, 4, 3, 2, 1)
    ]

    return {
        "totalCount": total_count,
        "overallAverageRating": overall_avg,
        "statusCounts": status_counts,
        "byRole": by_role,
        "starDistribution": star_distribution,
    }


def list_admin_feedback(
    db: Session,
    *,
    user: AdminUser,
    role: str = "all",
    rating: int | None = None,
    status: str = "all",
    clinic_id_raw: str | None = None,
    search: str | None = None,
    include_deleted: bool = False,
    page: int = 1,
    page_size: int = 20,
) -> dict:
    scoped = get_scoped_clinic_ids(db, user)
    summary = compute_feedback_rating_summary(db, scoped_clinic_ids=scoped)

    if scoped is not None and len(scoped) == 0:
        return {
            "items": [],
            "total": 0,
            "page": page,
            "pageSize": page_size,
            "totalPages": 1,
            "summary": summary,
        }

    stmt = select(FeedbackEntry).options(*_feedback_eager_options())
    count_stmt = select(func.count(FeedbackEntry.id))

    if not include_deleted:
        stmt = stmt.where(FeedbackEntry.is_deleted.is_(False))
        count_stmt = count_stmt.where(FeedbackEntry.is_deleted.is_(False))

    if scoped is not None:
        stmt = stmt.where(FeedbackEntry.clinic_id.in_(scoped))
        count_stmt = count_stmt.where(FeedbackEntry.clinic_id.in_(scoped))

    if role != "all" and role in VALID_ROLES:
        stmt = stmt.where(FeedbackEntry.author_role == role)
        count_stmt = count_stmt.where(FeedbackEntry.author_role == role)

    if rating is not None:
        stmt = stmt.where(FeedbackEntry.rating == rating)
        count_stmt = count_stmt.where(FeedbackEntry.rating == rating)

    if status != "all" and status in VALID_MODERATION_STATUSES:
        stmt = stmt.where(FeedbackEntry.moderation_status == status)
        count_stmt = count_stmt.where(FeedbackEntry.moderation_status == status)

    if clinic_id_raw and clinic_id_raw.strip() and clinic_id_raw.strip().lower() != "all":
        clinic_uuid = _parse_uuid(clinic_id_raw, "clinic ID", "INVALID_CLINIC_ID")
        if scoped is not None and clinic_uuid not in scoped:
            raise FeedbackError(
                "This clinic is outside your assigned clinic scope.",
                code="CLINIC_OUT_OF_SCOPE",
                status_code=403,
            )
        stmt = stmt.where(FeedbackEntry.clinic_id == clinic_uuid)
        count_stmt = count_stmt.where(FeedbackEntry.clinic_id == clinic_uuid)

    if search and search.strip():
        like = f"%{search.strip()}%"
        clinic_subq = select(ClinicRegistration.id).where(ClinicRegistration.clinic_name.ilike(like))
        search_cond = or_(
            FeedbackEntry.author_name.ilike(like),
            FeedbackEntry.author_phone.ilike(like),
            FeedbackEntry.author_city.ilike(like),
            FeedbackEntry.comment.ilike(like),
            FeedbackEntry.clinic_id.in_(clinic_subq),
        )
        stmt = stmt.where(search_cond)
        count_stmt = count_stmt.where(search_cond)

    total = int(db.scalar(count_stmt) or 0)
    total_pages = max(1, (total + page_size - 1) // page_size)
    offset = (page - 1) * page_size

    entries = list(
        db.scalars(
            stmt.order_by(FeedbackEntry.created_at.desc()).offset(offset).limit(page_size)
        )
        .unique()
        .all()
    )

    return {
        "items": [serialize_admin_feedback(e) for e in entries],
        "total": total,
        "page": page,
        "pageSize": page_size,
        "totalPages": total_pages,
        "summary": summary,
    }


def moderate_admin_feedback(
    db: Session,
    *,
    ctx: AuthContext,
    feedback_id_raw: str,
    status: str,
    note: str | None = None,
) -> dict:
    if status not in VALID_MODERATION_STATUSES:
        raise FeedbackError("Invalid moderation status.", code="INVALID_STATUS", status_code=400)

    feedback_uuid = _parse_uuid(feedback_id_raw, "feedback ID", "INVALID_FEEDBACK_ID")
    entry = db.scalar(
        select(FeedbackEntry)
        .options(*_feedback_eager_options())
        .where(FeedbackEntry.id == feedback_uuid, FeedbackEntry.is_deleted.is_(False))
    )
    if entry is None:
        raise FeedbackError("Feedback entry not found.", code="FEEDBACK_NOT_FOUND", status_code=404)

    scoped = get_scoped_clinic_ids(db, ctx.user)
    if scoped is not None and (entry.clinic_id is None or entry.clinic_id not in scoped):
        raise FeedbackError(
            "This feedback entry is outside your assigned clinic scope.",
            code="CLINIC_OUT_OF_SCOPE",
            status_code=403,
        )

    old_status = entry.moderation_status
    now = utcnow()
    entry.moderation_status = status
    entry.moderated_by_id = ctx.user.id
    entry.moderated_at = now
    if note is not None:
        entry.moderation_note = note.strip() or None
    entry.updated_at = now

    record_audit_log(
        db,
        action="FEEDBACK_MODERATED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Changed feedback {entry.id} ({entry.author_role}, {entry.rating}★) "
            f"moderation status '{old_status}' -> '{status}'."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return serialize_admin_feedback(_reload_entry(db, entry.id))


def delete_admin_feedback(
    db: Session,
    *,
    ctx: AuthContext,
    feedback_id_raw: str,
) -> dict:
    feedback_uuid = _parse_uuid(feedback_id_raw, "feedback ID", "INVALID_FEEDBACK_ID")
    entry = db.scalar(
        select(FeedbackEntry).where(
            FeedbackEntry.id == feedback_uuid,
            FeedbackEntry.is_deleted.is_(False),
        )
    )
    if entry is None:
        raise FeedbackError("Feedback entry not found.", code="FEEDBACK_NOT_FOUND", status_code=404)

    scoped = get_scoped_clinic_ids(db, ctx.user)
    if scoped is not None and (entry.clinic_id is None or entry.clinic_id not in scoped):
        raise FeedbackError(
            "This feedback entry is outside your assigned clinic scope.",
            code="CLINIC_OUT_OF_SCOPE",
            status_code=403,
        )

    now = utcnow()
    entry.is_deleted = True
    entry.deleted_at = now
    entry.deleted_by_role = "admin"
    entry.updated_at = now

    record_audit_log(
        db,
        action="FEEDBACK_REMOVED",
        status="success",
        admin_user_id=ctx.user.id,
        description=(
            f"Removed feedback {entry.id} from {entry.author_name} ({entry.author_role}, {entry.rating}★)."
        ),
        ip_address=ctx.metadata.ip_address,
        user_agent=ctx.metadata.user_agent,
    )
    db.commit()
    return {"id": str(entry.id), "deleted": True}


# ---------------------------------------------------------------------------
# Public Approved Feedback Carousel
# ---------------------------------------------------------------------------


def list_public_approved_feedback(
    db: Session,
    *,
    role: str = "all",
    limit: int = 12,
) -> dict:
    base_conds = [
        FeedbackEntry.moderation_status == "approved",
        FeedbackEntry.is_deleted.is_(False),
    ]
    stmt = (
        select(FeedbackEntry)
        .options(joinedload(FeedbackEntry.clinic), joinedload(FeedbackEntry.branch))
        .where(*base_conds)
    )
    if role != "all" and role in VALID_ROLES:
        stmt = stmt.where(FeedbackEntry.author_role == role)

    entries = list(
        db.scalars(
            stmt.order_by(
                FeedbackEntry.rating.desc(),
                FeedbackEntry.moderated_at.desc().nullslast(),
                FeedbackEntry.created_at.desc(),
            ).limit(limit)
        )
        .unique()
        .all()
    )

    agg_row = db.execute(
        select(func.count(FeedbackEntry.id), func.avg(FeedbackEntry.rating)).where(*base_conds)
    ).one()
    total_approved = int(agg_row[0] or 0)
    overall_avg = round(float(agg_row[1]), 2) if total_approved > 0 and agg_row[1] is not None else None

    return {
        "items": [serialize_public_feedback(e) for e in entries],
        "total": len(entries),
        "summary": {
            "totalApproved": total_approved,
            "overallAverageRating": overall_avg,
        },
    }
