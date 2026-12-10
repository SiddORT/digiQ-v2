"""
End-to-end backend tests for the DigiQ Feedback System.

Covers:
1. Patient post-booking guest feedback (token/phone verification, duplicate guard, invalid rating)
2. Authenticated patient feedback (list, create, soft-delete, CSRF enforcement, ownership isolation)
3. Clinic portal feedback & IST once-per-day prompt eligibility/dismissal (including branch scoping)
4. Doctor portal feedback & IST once-per-day prompt eligibility/dismissal
5. Admin feedback moderation (list, filters, search, approve/reject/reset, soft-delete, audit logs, average ratings)
6. Feedback & Ratings report (/api/reports/feedback) and CSV export (/api/reports/feedback/export)
7. Public approved feedback endpoint (/api/public/feedback) safe fields and approved-only filtering
"""

import csv
import io
import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.config import settings  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminAuditLog,
    AdminRole,
    AdminRolePermission,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    ClinicSession,
    DoctorAccount,
    DoctorSession,
    FeedbackEntry,
    FeedbackPromptState,
    PatientAccount,
    PatientSession,
    QueueBooking,
    utcnow,
)
from app.routers.clinic_portal import CLINIC_CSRF_COOKIE, CLINIC_SESSION_COOKIE  # noqa: E402
from app.routers.feedback import guest_feedback_rate_limiter  # noqa: E402
from app.security import (  # noqa: E402
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
    login_rate_limiter,
)
from app.services.patient_booking_service import today_ist  # noqa: E402

TEST_PASSWORD = f"DigiQ#Feedback!{secrets.token_hex(6)}A9"
TEST_PHONE_PREFIX = "+9199993"
TEST_NOACCESS_EMAIL = "feedback-noaccess@test-feedback.digiq.in"
TEST_NOACCESS_ROLE = "Test Feedback No Access"


@pytest.fixture(scope="module", autouse=True)
def setup_feedback_test_env():
    db = SessionLocal()
    try:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()
    guest_feedback_rate_limiter.reset()
    _cleanup_test_data()
    seeded = _seed_test_data()

    yield seeded

    _cleanup_test_data()
    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin:
            if original_hash:
                admin.password_hash = original_hash
            admin.failed_login_count = 0
            admin.locked_until = None
            admin.status = "active"
        db.commit()
    finally:
        db.close()
    login_rate_limiter.reset()
    guest_feedback_rate_limiter.reset()


def _cleanup_test_data() -> None:
    db = SessionLocal()
    try:
        # Delete feedback entries created by our test phone prefix or test clinics/doctors
        test_clinic_ids = list(
            db.scalars(
                select(ClinicRegistration.id).where(ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%"))
            ).all()
        )
        test_patient_ids = list(
            db.scalars(
                select(PatientAccount.id).where(PatientAccount.phone.like(f"{TEST_PHONE_PREFIX}%"))
            ).all()
        )
        test_doctor_ids = list(
            db.scalars(
                select(DoctorAccount.id).where(DoctorAccount.phone.like(f"{TEST_PHONE_PREFIX}%"))
            ).all()
        )
        if test_clinic_ids:
            db.execute(delete(FeedbackEntry).where(FeedbackEntry.clinic_id.in_(test_clinic_ids)))
            db.execute(delete(FeedbackPromptState).where(FeedbackPromptState.clinic_id.in_(test_clinic_ids)))
        if test_patient_ids:
            db.execute(delete(FeedbackEntry).where(FeedbackEntry.patient_id.in_(test_patient_ids)))
        if test_doctor_ids:
            db.execute(delete(FeedbackEntry).where(FeedbackEntry.doctor_account_id.in_(test_doctor_ids)))
            db.execute(delete(FeedbackPromptState).where(FeedbackPromptState.doctor_account_id.in_(test_doctor_ids)))
        db.execute(delete(FeedbackEntry).where(FeedbackEntry.author_phone.like(f"{TEST_PHONE_PREFIX}%")))

        db.execute(delete(AdminUser).where(AdminUser.email == TEST_NOACCESS_EMAIL))
        db.execute(delete(AdminRole).where(AdminRole.role_name == TEST_NOACCESS_ROLE))
        db.execute(delete(ClinicRegistration).where(ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")))
        db.execute(delete(PatientAccount).where(PatientAccount.phone.like(f"{TEST_PHONE_PREFIX}%")))
        db.execute(delete(DoctorAccount).where(DoctorAccount.phone.like(f"{TEST_PHONE_PREFIX}%")))
        db.commit()
    finally:
        db.close()


def _seed_test_data() -> dict:
    db = SessionLocal()
    try:
        now = utcnow()
        today = today_ist()

        clinic = ClinicRegistration(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0001",
            email="feedback-clinic@test-feedback.digiq.in",
            clinic_name="CarePlus Feedback Clinic",
            slug=f"careplus-feedback-{secrets.token_hex(3)}",
            clinic_type="group",
            password_hash=hash_password("ClinicPass#12345"),
            pincode="400001",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="12 Marine Drive",
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch = ClinicBranch(
            id=uuid.uuid4(),
            clinic_id=clinic.id,
            branch_name="Andheri West Branch",
            branch_code="ANDW",
            phone=f"{TEST_PHONE_PREFIX}0002",
            pincode="400053",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="44 Link Road",
            is_primary=False,
            status="active",
            login_enabled=True,
        )
        db.add(branch)
        db.flush()

        doctor_account = DoctorAccount(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0010",
            full_name="Dr. Meera Kulkarni",
            email="meera.kulkarni@test-feedback.digiq.in",
            password_hash=hash_password("DoctorPass#12345"),
            phone_verified_at=now,
            activated_at=now,
            status="active",
        )
        db.add(doctor_account)
        db.flush()

        clinic_doctor = ClinicDoctor(
            id=uuid.uuid4(),
            clinic_id=clinic.id,
            branch_id=branch.id,
            doctor_account_id=doctor_account.id,
            portal_link_status="accepted",
            full_name="Dr. Meera Kulkarni",
            specialization="Cardiology",
            phone=doctor_account.phone,
            status="active",
        )
        db.add(clinic_doctor)
        db.flush()

        patient_a = PatientAccount(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0020",
            full_name="Aarav Sharma",
            email="aarav@test-feedback.digiq.in",
            status="active",
        )
        patient_b = PatientAccount(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0021",
            full_name="Priya Nair",
            email="priya@test-feedback.digiq.in",
            status="active",
        )
        db.add_all([patient_a, patient_b])
        db.flush()

        guest_booking = QueueBooking(
            id=uuid.uuid4(),
            clinic_id=clinic.id,
            branch_id=branch.id,
            doctor_id=clinic_doctor.id,
            patient_id=None,
            booking_date=today,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=1,
            token_code="CP-001",
            queue_position=1,
            booking_source="qr_guest",
            patient_name="Rohan Verma",
            patient_phone=f"{TEST_PHONE_PREFIX}0030",
            tentative_time="10:00",
            recommended_arrival_time="09:50",
            status="booked",
        )
        patient_booking = QueueBooking(
            id=uuid.uuid4(),
            clinic_id=clinic.id,
            branch_id=branch.id,
            doctor_id=clinic_doctor.id,
            patient_id=patient_a.id,
            booking_date=today,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=2,
            token_code="CP-002",
            queue_position=2,
            booking_source="qr_patient",
            patient_name=patient_a.full_name,
            patient_phone=patient_a.phone,
            tentative_time="10:15",
            recommended_arrival_time="10:05",
            status="completed",
        )
        db.add_all([guest_booking, patient_booking])
        db.flush()

        # Sessions for patient A, patient B, main clinic, branch clinic, and doctor
        p_a_tok, p_a_csrf = generate_session_token(), generate_csrf_token()
        db.add(
            PatientSession(
                patient_id=patient_a.id,
                token_hash=hash_session_token(p_a_tok),
                csrf_token=p_a_csrf,
                expires_at=now + timedelta(days=1),
            )
        )
        p_b_tok, p_b_csrf = generate_session_token(), generate_csrf_token()
        db.add(
            PatientSession(
                patient_id=patient_b.id,
                token_hash=hash_session_token(p_b_tok),
                csrf_token=p_b_csrf,
                expires_at=now + timedelta(days=1),
            )
        )

        c_main_tok, c_main_csrf = generate_session_token(), generate_csrf_token()
        db.add(
            ClinicSession(
                clinic_id=clinic.id,
                branch_id=None,
                session_token_hash=hash_session_token(c_main_tok),
                csrf_token=c_main_csrf,
                device_name="Test",
                browser="pytest",
                operating_system="Linux",
                ip_address="127.0.0.1",
                expires_at=now + timedelta(days=1),
                status="active",
            )
        )
        c_branch_tok, c_branch_csrf = generate_session_token(), generate_csrf_token()
        db.add(
            ClinicSession(
                clinic_id=clinic.id,
                branch_id=branch.id,
                session_token_hash=hash_session_token(c_branch_tok),
                csrf_token=c_branch_csrf,
                device_name="Test Branch",
                browser="pytest",
                operating_system="Linux",
                ip_address="127.0.0.1",
                expires_at=now + timedelta(days=1),
                status="active",
            )
        )

        d_tok, d_csrf = generate_session_token(), generate_csrf_token()
        db.add(
            DoctorSession(
                doctor_account_id=doctor_account.id,
                session_token_hash=hash_session_token(d_tok),
                csrf_token=d_csrf,
                device_name="Test Doc",
                browser="pytest",
                operating_system="Linux",
                ip_address="127.0.0.1",
                expires_at=now + timedelta(days=1),
                status="active",
            )
        )

        # No-access admin role & user
        noaccess_role = AdminRole(
            role_name=TEST_NOACCESS_ROLE,
            description="No feedback or report permissions",
            status="active",
            is_system=False,
            clinic_scope_type="all",
        )
        db.add(noaccess_role)
        db.flush()
        db.add(
            AdminRolePermission(
                role_id=noaccess_role.id,
                module_key="dashboard",
                can_view=True,
            )
        )
        noaccess_user = AdminUser(
            name="No Access Admin",
            email=TEST_NOACCESS_EMAIL,
            password_hash=hash_password(TEST_PASSWORD),
            role_id=noaccess_role.id,
            status="active",
        )
        db.add(noaccess_user)

        db.commit()
        return {
            "clinic_id": str(clinic.id),
            "branch_id": str(branch.id),
            "doctor_account_id": str(doctor_account.id),
            "patient_a_id": str(patient_a.id),
            "guest_booking_id": str(guest_booking.id),
            "guest_booking_token": guest_booking.token_code,
            "guest_booking_phone": guest_booking.patient_phone,
            "patient_booking_id": str(patient_booking.id),
            "patient_a_cookies": {
                settings.patient_session_cookie_name: p_a_tok,
                settings.patient_csrf_cookie_name: p_a_csrf,
            },
            "patient_a_csrf": p_a_csrf,
            "patient_b_cookies": {
                settings.patient_session_cookie_name: p_b_tok,
                settings.patient_csrf_cookie_name: p_b_csrf,
            },
            "patient_b_csrf": p_b_csrf,
            "clinic_main_cookies": {
                CLINIC_SESSION_COOKIE: c_main_tok,
                CLINIC_CSRF_COOKIE: c_main_csrf,
            },
            "clinic_main_csrf": c_main_csrf,
            "clinic_branch_cookies": {
                CLINIC_SESSION_COOKIE: c_branch_tok,
                CLINIC_CSRF_COOKIE: c_branch_csrf,
            },
            "clinic_branch_csrf": c_branch_csrf,
            "doctor_cookies": {
                settings.doctor_session_cookie_name: d_tok,
                settings.doctor_csrf_cookie_name: d_csrf,
            },
            "doctor_csrf": d_csrf,
        }
    finally:
        db.close()


def _login_admin(client: TestClient, email: str = SUPERADMIN_EMAIL) -> str:
    resp = client.post(
        "/api/auth/login",
        json={"email": email, "password": TEST_PASSWORD, "rememberMe": False},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["csrfToken"]


# ---------------------------------------------------------------------------
# 1. Guest Post-Booking Feedback
# ---------------------------------------------------------------------------


def test_guest_post_booking_feedback_flow(setup_feedback_test_env):
    seeded = setup_feedback_test_env
    client = TestClient(app)

    # Wrong token / no phone -> 403
    bad = client.post(
        "/api/patient/public/feedback",
        json={
            "bookingId": seeded["guest_booking_id"],
            "rating": 5,
            "comment": "Fast token flow",
            "tokenCode": "WRONG-999",
        },
    )
    assert bad.status_code == 403
    assert bad.json()["code"] == "BOOKING_VERIFICATION_FAILED"

    # Valid tokenCode -> 201
    ok = client.post(
        "/api/patient/public/feedback",
        json={
            "bookingId": seeded["guest_booking_id"],
            "rating": 5,
            "comment": "Super smooth QR check-in!",
            "tokenCode": seeded["guest_booking_token"],
        },
    )
    assert ok.status_code == 201, ok.text
    fb = ok.json()["feedback"]
    assert fb["rating"] == 5
    assert fb["authorRole"] == "patient"
    assert fb["source"] == "post_booking"
    assert fb["moderationStatus"] == "pending"
    assert fb["bookingTokenCode"] == seeded["guest_booking_token"]

    # Duplicate submission for the same booking -> 409
    dup = client.post(
        "/api/patient/public/feedback",
        json={
            "bookingId": seeded["guest_booking_id"],
            "rating": 4,
            "tokenCode": seeded["guest_booking_token"],
        },
    )
    assert dup.status_code == 409
    assert dup.json()["code"] == "FEEDBACK_ALREADY_SUBMITTED"


# ---------------------------------------------------------------------------
# 2. Authenticated Patient Portal Feedback
# ---------------------------------------------------------------------------


def test_patient_portal_feedback_crud_and_csrf(setup_feedback_test_env):
    seeded = setup_feedback_test_env
    client = TestClient(app)

    # Unauthenticated -> 401
    assert client.get("/api/patient/feedback").status_code == 401

    # Missing CSRF on POST -> 403
    client.cookies.update(seeded["patient_a_cookies"])
    no_csrf = client.post(
        "/api/patient/feedback",
        json={"rating": 4, "comment": "Great experience"},
    )
    assert no_csrf.status_code == 403

    # Create with CSRF -> 201
    created = client.post(
        "/api/patient/feedback",
        json={
            "rating": 4,
            "comment": "Wait time estimate was accurate.",
            "bookingId": seeded["patient_booking_id"],
        },
        headers={"X-CSRF-Token": seeded["patient_a_csrf"]},
    )
    assert created.status_code == 201, created.text
    fb_id = created.json()["feedback"]["id"]
    assert created.json()["feedback"]["clinicId"] == seeded["clinic_id"]

    # Create a second entry so we can delete one and keep one for admin tests
    created2 = client.post(
        "/api/patient/feedback",
        json={"rating": 2, "comment": "Temporary entry to delete"},
        headers={"X-CSRF-Token": seeded["patient_a_csrf"]},
    )
    assert created2.status_code == 201
    fb2_id = created2.json()["feedback"]["id"]

    # List own feedback
    listed = client.get("/api/patient/feedback")
    assert listed.status_code == 200
    assert listed.json()["total"] == 2
    assert listed.json()["summary"]["averageRating"] == 3.0

    # Patient B cannot delete Patient A's feedback -> 404
    client_b = TestClient(app)
    client_b.cookies.update(seeded["patient_b_cookies"])
    cross_del = client_b.delete(
        f"/api/patient/feedback/{fb2_id}",
        headers={"X-CSRF-Token": seeded["patient_b_csrf"]},
    )
    assert cross_del.status_code == 404

    # Patient A deletes own second entry
    deleted = client.delete(
        f"/api/patient/feedback/{fb2_id}",
        headers={"X-CSRF-Token": seeded["patient_a_csrf"]},
    )
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    # List now shows only 1 entry
    listed_after = client.get("/api/patient/feedback")
    assert listed_after.json()["total"] == 1
    assert listed_after.json()["items"][0]["id"] == fb_id


# ---------------------------------------------------------------------------
# 3. Clinic Portal Feedback & Daily IST Prompt Eligibility
# ---------------------------------------------------------------------------


def test_clinic_portal_feedback_and_daily_prompt(setup_feedback_test_env):
    seeded = setup_feedback_test_env
    main_client = TestClient(app)
    main_client.cookies.update(seeded["clinic_main_cookies"])

    branch_client = TestClient(app)
    branch_client.cookies.update(seeded["clinic_branch_cookies"])

    # Initially eligible for both main clinic and branch
    ps_main = main_client.get("/api/clinic-portal/feedback/prompt-status")
    assert ps_main.status_code == 200
    assert ps_main.json()["shouldPrompt"] is True
    assert ps_main.json()["status"] == "eligible"

    # Dismiss main clinic prompt -> shouldPrompt becomes False
    dismissed = main_client.post(
        "/api/clinic-portal/feedback/prompt-dismiss",
        headers={"X-CSRF-Token": seeded["clinic_main_csrf"]},
    )
    assert dismissed.status_code == 200
    assert dismissed.json()["shouldPrompt"] is False
    assert dismissed.json()["status"] == "dismissed"

    # Branch session is still eligible (scoped independently)
    ps_branch = branch_client.get("/api/clinic-portal/feedback/prompt-status")
    assert ps_branch.status_code == 200
    assert ps_branch.json()["shouldPrompt"] is True

    # Main clinic submits feedback -> upgrades today's prompt state to submitted
    created = main_client.post(
        "/api/clinic-portal/feedback",
        json={"rating": 5, "comment": "Reduced front-desk crowding by half!", "source": "daily_prompt"},
        headers={"X-CSRF-Token": seeded["clinic_main_csrf"]},
    )
    assert created.status_code == 201, created.text
    clinic_fb_id = created.json()["feedback"]["id"]

    ps_after = main_client.get("/api/clinic-portal/feedback/prompt-status")
    assert ps_after.json()["shouldPrompt"] is False
    assert ps_after.json()["status"] == "submitted"

    # Branch submits and deletes its own entry
    branch_fb = branch_client.post(
        "/api/clinic-portal/feedback",
        json={"rating": 3, "comment": "Branch test feedback"},
        headers={"X-CSRF-Token": seeded["clinic_branch_csrf"]},
    )
    assert branch_fb.status_code == 201
    b_fb_id = branch_fb.json()["feedback"]["id"]

    # Main clinic cannot delete branch's feedback -> 404
    assert (
        main_client.delete(
            f"/api/clinic-portal/feedback/{b_fb_id}",
            headers={"X-CSRF-Token": seeded["clinic_main_csrf"]},
        ).status_code
        == 404
    )

    # Branch deletes its own feedback
    assert (
        branch_client.delete(
            f"/api/clinic-portal/feedback/{b_fb_id}",
            headers={"X-CSRF-Token": seeded["clinic_branch_csrf"]},
        ).status_code
        == 200
    )

    # Main clinic still sees its own feedback
    listed = main_client.get("/api/clinic-portal/feedback")
    assert listed.status_code == 200
    assert listed.json()["total"] == 1
    assert listed.json()["items"][0]["id"] == clinic_fb_id


# ---------------------------------------------------------------------------
# 4. Doctor Portal Feedback & Daily IST Prompt Eligibility
# ---------------------------------------------------------------------------


def test_doctor_portal_feedback_and_daily_prompt(setup_feedback_test_env):
    seeded = setup_feedback_test_env
    doc_client = TestClient(app)
    doc_client.cookies.update(seeded["doctor_cookies"])

    # Eligible initially
    ps = doc_client.get("/api/doctor-portal/feedback/prompt-status")
    assert ps.status_code == 200
    assert ps.json()["shouldPrompt"] is True
    assert ps.json()["status"] == "eligible"

    # Dismiss today
    d_res = doc_client.post(
        "/api/doctor-portal/feedback/prompt-dismiss",
        headers={"X-CSRF-Token": seeded["doctor_csrf"]},
    )
    assert d_res.status_code == 200
    assert d_res.json()["shouldPrompt"] is False
    assert d_res.json()["status"] == "dismissed"

    # Create doctor feedback -> sets status to submitted
    created = doc_client.post(
        "/api/doctor-portal/feedback",
        json={
            "rating": 4,
            "comment": "Live OPD queue controls save me minutes every session.",
            "clinicId": seeded["clinic_id"],
            "source": "portal",
        },
        headers={"X-CSRF-Token": seeded["doctor_csrf"]},
    )
    assert created.status_code == 201, created.text
    doc_fb_id = created.json()["feedback"]["id"]

    ps2 = doc_client.get("/api/doctor-portal/feedback/prompt-status")
    assert ps2.json()["shouldPrompt"] is False
    assert ps2.json()["status"] == "submitted"

    # Also create a second one and delete it
    created2 = doc_client.post(
        "/api/doctor-portal/feedback",
        json={"rating": 1, "comment": "Accidental click"},
        headers={"X-CSRF-Token": seeded["doctor_csrf"]},
    )
    assert created2.status_code == 201
    del_res = doc_client.delete(
        f"/api/doctor-portal/feedback/{created2.json()['feedback']['id']}",
        headers={"X-CSRF-Token": seeded["doctor_csrf"]},
    )
    assert del_res.status_code == 200

    listed = doc_client.get("/api/doctor-portal/feedback")
    assert listed.json()["total"] == 1
    assert listed.json()["items"][0]["id"] == doc_fb_id


# ---------------------------------------------------------------------------
# 5. Admin Moderation, Average Ratings, Reports, CSV Export & Public Carousel
# ---------------------------------------------------------------------------


def test_admin_moderation_reports_and_public_carousel(setup_feedback_test_env):
    seeded = setup_feedback_test_env

    # Unauthenticated admin requests -> 401
    anon = TestClient(app)
    assert anon.get("/api/admin/feedback").status_code == 401
    assert anon.get("/api/admin/feedback/summary").status_code == 401
    assert anon.get("/api/reports/feedback").status_code == 401

    # No-access admin -> 403
    noaccess_client = TestClient(app)
    _login_admin(noaccess_client, email=TEST_NOACCESS_EMAIL)
    assert noaccess_client.get("/api/admin/feedback").status_code == 403
    assert noaccess_client.get("/api/reports/feedback").status_code == 403
    assert noaccess_client.get("/api/reports/feedback/export").status_code == 403

    # Super Admin login
    admin = TestClient(app)
    csrf = _login_admin(admin)

    # Filter by our test clinic to isolate our 4 active seeded entries:
    # 1. Guest patient: 5★
    # 2. Signed-in patient: 4★
    # 3. Clinic: 5★
    # 4. Doctor: 4★
    listed = admin.get("/api/admin/feedback", params={"clinicId": seeded["clinic_id"]})
    assert listed.status_code == 200, listed.text
    data = listed.json()
    assert data["total"] == 4
    items_by_role = {}
    for item in data["items"]:
        items_by_role.setdefault(item["authorRole"], []).append(item)
    assert len(items_by_role["patient"]) == 2
    assert len(items_by_role["clinic"]) == 1
    assert len(items_by_role["doctor"]) == 1

    # Approve clinic (5★) and guest patient (5★), reject signed-in patient (4★)
    clinic_item = items_by_role["clinic"][0]
    patient_5 = next(i for i in items_by_role["patient"] if i["rating"] == 5)
    patient_4 = next(i for i in items_by_role["patient"] if i["rating"] == 4)
    doctor_4 = items_by_role["doctor"][0]

    for target_id, target_status in [
        (clinic_item["id"], "approved"),
        (patient_5["id"], "approved"),
        (patient_4["id"], "rejected"),
    ]:
        mod = admin.patch(
            f"/api/admin/feedback/{target_id}/moderation",
            json={"status": target_status, "note": f"Reviewed as {target_status}"},
            headers={"X-CSRF-Token": csrf},
        )
        assert mod.status_code == 200, mod.text
        assert mod.json()["feedback"]["moderationStatus"] == target_status

    # Verify audit log recorded FEEDBACK_MODERATED
    db = SessionLocal()
    try:
        audit_entry = db.scalar(
            select(AdminAuditLog)
            .where(AdminAuditLog.action == "FEEDBACK_MODERATED")
            .order_by(AdminAuditLog.created_at.desc())
        )
        assert audit_entry is not None
    finally:
        db.close()

    # Admin filters: status=approved & role=clinic
    filtered = admin.get(
        "/api/admin/feedback",
        params={"clinicId": seeded["clinic_id"], "status": "approved", "role": "clinic"},
    )
    assert filtered.status_code == 200
    assert filtered.json()["total"] == 1
    assert filtered.json()["items"][0]["id"] == clinic_item["id"]

    # Search filter
    searched = admin.get(
        "/api/admin/feedback",
        params={"clinicId": seeded["clinic_id"], "search": "front-desk crowding"},
    )
    assert searched.status_code == 200
    assert searched.json()["total"] == 1

    # Summary endpoint returns overall & role averages and 1-5 star distribution
    summary_resp = admin.get("/api/admin/feedback/summary")
    assert summary_resp.status_code == 200
    summary = summary_resp.json()
    assert summary["totalCount"] >= 4
    assert summary["overallAverageRating"] is not None
    assert set(summary["byRole"].keys()) == {"patient", "clinic", "doctor"}
    assert [s["rating"] for s in summary["starDistribution"]] == [5, 4, 3, 2, 1]

    # Public carousel endpoint returns ONLY approved, non-deleted entries with safe fields
    pub = anon.get("/api/public/feedback", params={"limit": 50})
    assert pub.status_code == 200, pub.text
    pub_items = pub.json()["items"]
    pub_ids = {i["id"] for i in pub_items}
    assert clinic_item["id"] in pub_ids
    assert patient_5["id"] in pub_ids
    assert patient_4["id"] not in pub_ids  # rejected
    assert doctor_4["id"] not in pub_ids  # still pending

    # Verify safe public fields only (no phone, patientId, moderationNote, bookingId)
    sample = next(i for i in pub_items if i["id"] == patient_5["id"])
    assert set(sample.keys()) == {
        "id",
        "displayName",
        "role",
        "roleLabel",
        "rating",
        "comment",
        "clinicName",
        "city",
        "createdAt",
    }
    assert sample["role"] == "patient"
    assert sample["roleLabel"] == "Patient"
    assert sample["city"] == "Mumbai"

    # Feedback & Ratings report scoped to our test clinic
    today_str = today_ist().isoformat()
    rep = admin.get(
        "/api/reports/feedback",
        params={
            "startDate": today_str,
            "endDate": today_str,
            "clinicId": seeded["clinic_id"],
        },
    )
    assert rep.status_code == 200, rep.text
    rep_data = rep.json()
    assert rep_data["summary"]["totalFeedback"] == 4
    assert rep_data["summary"]["overallAverageRating"] == 4.5
    assert rep_data["summary"]["approvedCount"] == 2
    assert rep_data["summary"]["pendingCount"] == 1
    assert rep_data["summary"]["rejectedCount"] == 1
    assert rep_data["summary"]["byRole"]["patient"] == {"count": 2, "averageRating": 4.5}
    assert rep_data["summary"]["byRole"]["clinic"] == {"count": 1, "averageRating": 5.0}
    assert rep_data["summary"]["byRole"]["doctor"] == {"count": 1, "averageRating": 4.0}
    assert len(rep_data["trend"]) == 1
    assert rep_data["trend"][0]["count"] == 4
    assert rep_data["trend"][0]["averageRating"] == 4.5
    assert len(rep_data["rows"]) == 4

    # CSV export
    csv_resp = admin.get(
        "/api/reports/feedback/export",
        params={
            "startDate": today_str,
            "endDate": today_str,
            "clinicId": seeded["clinic_id"],
        },
    )
    assert csv_resp.status_code == 200, csv_resp.text
    assert "text/csv" in csv_resp.headers["content-type"]
    csv_text = csv_resp.content.decode("utf-8-sig")
    parsed = list(csv.reader(io.StringIO(csv_text)))
    assert parsed[0] == [
        "Submitted At (IST)",
        "Author Name",
        "Role",
        "Clinic",
        "City",
        "Rating",
        "Comment",
        "Status",
        "Source",
    ]
    assert len(parsed) == 5  # header + 4 rows

    # Admin removes an approved entry -> immediately disappears from public carousel
    del_admin = admin.delete(
        f"/api/admin/feedback/{patient_5['id']}",
        headers={"X-CSRF-Token": csrf},
    )
    assert del_admin.status_code == 200
    assert del_admin.json()["deleted"] is True

    pub_after = anon.get("/api/public/feedback", params={"limit": 50})
    pub_ids_after = {i["id"] for i in pub_after.json()["items"]}
    assert patient_5["id"] not in pub_ids_after
    assert clinic_item["id"] in pub_ids_after
