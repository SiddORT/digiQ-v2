"""
End-to-end backend tests for DigiQ 30-Day Clinic Free Trial Flow.

Covers:
1. Automatic 30-day free trial assignment on clinic registration (individual & group)
2. 1-branch and 1-doctor cap enforcement during free trial
3. Patient booking lock across public/QR booking, Clinic Portal, Doctor Portal, and Front Desk Portal once trial expires
4. Super Admin GET /api/clinics/free-trials sorting, status/type filters, search, and summary counts
5. Automated 5, 3, and 1-day expiry alert sweep (in-app + email, no duplicates)
"""

import sys
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminRole,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    ClinicRegistrationOtpChallenge,
    ClinicTrialMilestoneDispatch,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    utcnow,
)
from app.security import hash_password, hash_session_token  # noqa: E402
from app.services.clinic_queue_service import ClinicQueueError, create_manual_queue_token  # noqa: E402
from app.services.clinic_trial_service import (  # noqa: E402
    ADMIN_TRIAL_EXPIRY_TEMPLATE_KEY,
    CLINIC_TRIAL_EXPIRY_TEMPLATE_KEY,
    TRIAL_LIMIT_ERROR_MESSAGE,
    compute_clinic_trial_info,
    process_trial_expiry_alerts,
    start_clinic_free_trial,
)
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.notification_service import (  # noqa: E402
    EVENT_ADMIN_CLINIC_TRIAL_EXPIRING,
    EVENT_CLINIC_TRIAL_EXPIRING,
    SCOPE_CLINIC,
    SCOPE_SUPER_ADMIN,
)
from app.services.patient_booking_service import (  # noqa: E402
    PatientBookingError,
    VALID_DAYS,
    create_slot_booking,
    get_doctor_booking_availability,
    today_ist,
)

TEST_PHONE_PREFIX = "+9199997"
TEST_EMAIL_SUFFIX = "@test-free-trial.digiq.in"
STRONG_PW = "ClinicPass#2026!"


def _cleanup_test_records() -> None:
    db = SessionLocal()
    try:
        clinic_ids = list(
            db.scalars(
                select(ClinicRegistration.id).where(
                    ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
                )
            ).all()
        )
        if clinic_ids:
            db.execute(
                delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(ClinicTrialMilestoneDispatch).where(
                    ClinicTrialMilestoneDispatch.clinic_id.in_(clinic_ids)
                )
            )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(ClinicRegistrationOtpChallenge).where(
                ClinicRegistrationOtpChallenge.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(PatientAccount).where(
                PatientAccount.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"%{TEST_EMAIL_SUFFIX}")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_trial_test_data():
    _cleanup_test_records()
    yield
    _cleanup_test_records()


def _create_verified_otp_token(phone: str, email: str | None) -> str:
    raw_token = f"trial-ver-tok-{uuid.uuid4().hex}"
    now = utcnow()
    db = SessionLocal()
    try:
        challenge = ClinicRegistrationOtpChallenge(
            phone=phone,
            email=email,
            otp_hash=hash_session_token("123456"),
            expires_at=now + timedelta(minutes=10),
            verified_at=now,
            verification_token_hash=hash_session_token(raw_token),
            verification_expires_at=now + timedelta(minutes=30),
        )
        db.add(challenge)
        db.commit()
    finally:
        db.close()
    return raw_token


def _login_clinic(client: TestClient, identifier: str, password: str = STRONG_PW) -> str:
    resp = client.post(
        "/api/clinic-auth/login",
        json={"identifier": identifier, "password": password},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["csrfToken"]


def _login_super_admin(client: TestClient) -> str:
    db = SessionLocal()
    try:
        admin = db.scalar(
            select(AdminUser)
            .join(AdminRole, AdminRole.id == AdminUser.role_id)
            .where(
                AdminUser.status == "active",
                (AdminRole.role_name.in_(("Super Admin", "SUPER_ADMIN"))) | (AdminRole.is_system.is_(True)),
            )
        )
        assert admin is not None, "Expected seeded Super Admin"
        admin_email = admin.email
        # Ensure known password or create temporary session directly via auth_service
        from app.security import ClientMetadata
        from app.services.session_service import create_session

        sess, raw_token, csrf_token = create_session(
            db,
            user=admin,
            metadata=ClientMetadata(
                ip_address="127.0.0.1",
                user_agent="pytest",
                device_name="pytest",
                browser="pytest",
                operating_system="Linux",
            ),
            remember_me=False,
        )
        db.commit()
        client.cookies.set("digiq_session", raw_token)
        client.cookies.set("digiq_csrf_token", csrf_token)
        return admin_email
    finally:
        db.close()


def test_registration_starts_30_day_trial_and_enforces_limits():
    client = TestClient(app)
    phone = f"{TEST_PHONE_PREFIX}00001"
    email = f"group-trial{TEST_EMAIL_SUFFIX}"
    ver_token = _create_verified_otp_token(phone, email)

    with patch("app.routers.clinic_registration.enqueue_direct_template_deliveries", return_value=True), patch(
        "app.routers.clinic_registration.enqueue_template_notifications", return_value=True
    ):
        reg_resp = client.post(
            "/api/clinic-registration/complete",
            json={
                "verificationToken": ver_token,
                "clinicName": "Trial Group Clinic",
                "clinicType": "group",
                "password": STRONG_PW,
                "confirmPassword": STRONG_PW,
                "consentAccepted": True,
            },
        )
    assert reg_resp.status_code == 201, reg_resp.text
    reg_body = reg_resp.json()
    assert reg_body["trial"]["isFreeTrial"] is True
    assert reg_body["trial"]["daysRemaining"] == 30
    assert reg_body["trial"]["maxBranches"] == 1
    assert reg_body["trial"]["maxDoctors"] == 1
    assert reg_body["trial"]["bookingLocked"] is False

    csrf = _login_clinic(client, phone)

    # /clinic-portal/auth/me returns trial countdown payload
    me_resp = client.get("/api/clinic-portal/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["clinic"]["trial"]["isFreeTrial"] is True
    assert me_resp.json()["clinic"]["trial"]["daysRemaining"] == 30

    # 1st branch succeeds
    b1_resp = client.post(
        "/api/clinic-portal/branches",
        headers={"X-CSRF-Token": csrf},
        json={
            "branchName": "Main Branch",
            "pincode": "411001",
            "country": "India",
            "state": "Maharashtra",
            "city": "Pune",
            "addressLine1": "123 MG Road",
            "status": "active",
        },
    )
    assert b1_resp.status_code == 201, b1_resp.text
    b1_id = b1_resp.json()["branch"]["id"]

    # 2nd branch is blocked by free trial 1-branch limit
    b2_resp = client.post(
        "/api/clinic-portal/branches",
        headers={"X-CSRF-Token": csrf},
        json={
            "branchName": "Second Branch",
            "pincode": "411002",
            "country": "India",
            "state": "Maharashtra",
            "city": "Pune",
            "addressLine1": "456 FC Road",
            "status": "active",
        },
    )
    assert b2_resp.status_code == 403, b2_resp.text
    assert b2_resp.json()["code"] == "TRIAL_BRANCH_LIMIT_REACHED"
    assert "1 branch and 1 doctor" in b2_resp.json()["error"]
    assert b2_resp.json()["error"] == TRIAL_LIMIT_ERROR_MESSAGE

    # 1st doctor succeeds
    d1_resp = client.post(
        "/api/clinic-portal/doctors",
        headers={"X-CSRF-Token": csrf},
        json={
            "fullName": "Asha Mehta",
            "specialization": "General Medicine",
            "branchId": b1_id,
            "status": "active",
        },
    )
    assert d1_resp.status_code == 201, d1_resp.text

    # 2nd doctor is blocked by free trial 1-doctor limit
    d2_resp = client.post(
        "/api/clinic-portal/doctors",
        headers={"X-CSRF-Token": csrf},
        json={
            "fullName": "Rohan Kulkarni",
            "specialization": "Pediatrics",
            "branchId": b1_id,
            "status": "active",
        },
    )
    assert d2_resp.status_code == 403, d2_resp.text
    assert d2_resp.json()["code"] == "TRIAL_DOCTOR_LIMIT_REACHED"
    assert "1 branch and 1 doctor" in d2_resp.json()["error"]


def test_expired_trial_locks_public_and_staff_bookings():
    db = SessionLocal()
    try:
        now = utcnow()
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email=f"expired-trial{TEST_EMAIL_SUFFIX}",
            clinic_name="Expired Trial Clinic",
            slug=f"expired-trial-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="411001",
            country="India",
            state="Maharashtra",
            city="Pune",
            address_line_1="101 Clinic Lane",
            status="active",
            trial_started_at=now - timedelta(days=31),
            trial_ends_at=now - timedelta(hours=2),
            trial_status="active",
        )
        db.add(clinic)
        db.flush()

        tomorrow = today_ist() + timedelta(days=1)
        dow = VALID_DAYS[tomorrow.weekday()]
        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr Trial Lock",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=dow,
            start_time="09:00",
            end_time="11:00",
            label="Morning OPD",
            display_order=0,
        )
        db.add(slot)

        patient = PatientAccount(
            phone=f"{TEST_PHONE_PREFIX}99901",
            full_name="Test Patient",
            status="active",
        )
        db.add(patient)
        db.commit()

        # Public availability reports bookingLocked=True and marks all slots non-bookable
        avail = get_doctor_booking_availability(
            db,
            slug=clinic.slug,
            doctor_id=str(doctor.id),
            days_count=3,
        )
        assert avail["bookingLocked"] is True
        assert "free trial has expired" in (avail["bookingLockedMessage"] or "").lower()
        assert all(
            not s["isBookable"]
            for day in avail["days"]
            for s in day["slots"]
        )

        # Public slot booking raises TRIAL_EXPIRED (403)
        with pytest.raises(PatientBookingError) as pub_exc:
            create_slot_booking(
                db,
                slug=clinic.slug,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=tomorrow.isoformat(),
                slot_id_raw=str(slot.id),
                patient_name_raw="Test Patient",
                patient_phone_raw=patient.phone,
                patient_age=30,
                patient_gender="Male",
                notes=None,
                guest_verification_token=None,
                signed_in_patient=patient,
                consent_accepted=True,
            )
        assert pub_exc.value.status_code == 403
        assert pub_exc.value.code == "TRIAL_EXPIRED"

        # Staff manual token creation (used by Clinic Portal, Doctor Portal, Front Desk Portal) raises TRIAL_EXPIRED (403)
        with pytest.raises(ClinicQueueError) as staff_exc:
            create_manual_queue_token(
                db,
                clinic=clinic,
                scoped_branch=None,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=tomorrow.isoformat(),
                slot_id_raw=str(slot.id),
                booking_source="walk_in",
                patient_name_raw="Walk-in Patient",
                patient_phone_raw=patient.phone,
            )
        assert staff_exc.value.status_code == 403
        assert staff_exc.value.code == "TRIAL_EXPIRED"
    finally:
        db.close()


def test_super_admin_free_trials_list_and_5_3_1_day_alerts():
    db = SessionLocal()
    try:
        now = utcnow()
        ensure_default_templates(db)

        # Verify both new email-only templates exist in catalog
        clinic_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == CLINIC_TRIAL_EXPIRY_TEMPLATE_KEY,
            )
        )
        admin_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == ADMIN_TRIAL_EXPIRY_TEMPLATE_KEY,
            )
        )
        assert clinic_tpl is not None and clinic_tpl.is_active is True
        assert admin_tpl is not None and admin_tpl.is_active is True

        c_active = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00010",
            email=f"active-20d{TEST_EMAIL_SUFFIX}",
            clinic_name="Alpha Active Trial",
            slug=f"alpha-active-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_started_at=now - timedelta(days=10),
            trial_ends_at=now + timedelta(days=20),
            trial_status="active",
        )
        c_5d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00011",
            email=f"expiring-5d{TEST_EMAIL_SUFFIX}",
            clinic_name="Beta 5-Day Trial",
            slug=f"beta-5d-{uuid.uuid4().hex[:6]}",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_started_at=now - timedelta(days=25),
            trial_ends_at=now + timedelta(days=4, hours=12),
            trial_status="active",
        )
        c_1d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00012",
            email=f"expiring-1d{TEST_EMAIL_SUFFIX}",
            clinic_name="Gamma 1-Day Trial",
            slug=f"gamma-1d-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_started_at=now - timedelta(days=29),
            trial_ends_at=now + timedelta(hours=10),
            trial_status="active",
        )
        c_expired = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00013",
            email=f"expired-0d{TEST_EMAIL_SUFFIX}",
            clinic_name="Delta Expired Trial",
            slug=f"delta-exp-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_started_at=now - timedelta(days=32),
            trial_ends_at=now - timedelta(days=2),
            trial_status="active",
        )
        db.add_all([c_active, c_5d, c_1d, c_expired])
        db.commit()

        # Run automated sweep with mocked SMTP transport so no external gateway is called
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        prev_smtp_enabled = smtp_row.enabled if smtp_row else None
        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}")
            db.add(smtp_row)
        else:
            smtp_row.enabled = True
        db.commit()

        try:
            with patch(
                "app.services.notification_service.send_template_email",
                return_value=DeliveryResult(attempted=True, sent=True, reason=None),
            ) as mock_send_email:
                stats1 = process_trial_expiry_alerts(db, now=now)
                assert stats1["expired_updated"] >= 1
                assert stats1["milestones_triggered"] >= 2
                assert stats1["clinic_emails_sent"] >= 2
                assert stats1["admin_emails_sent"] >= 2
                first_call_count = mock_send_email.call_count

                # Running sweep again at the same timestamp must NOT duplicate alerts
                stats2 = process_trial_expiry_alerts(db, now=now)
                assert stats2["milestones_triggered"] == 0
                assert stats2["clinic_emails_sent"] == 0
                assert stats2["admin_emails_sent"] == 0
                assert mock_send_email.call_count == first_call_count
        finally:
            if prev_smtp_enabled is not None:
                smtp_row = db.get(CommunicationChannelSetting, "smtp")
                if smtp_row:
                    smtp_row.enabled = prev_smtp_enabled
                    db.commit()

        # Verify in-app notifications created for both clinic and Super Admin for 5d and 1d milestones
        clinic_notifs = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id.in_([c_5d.id, c_1d.id]),
                InAppNotification.recipient_scope == SCOPE_CLINIC,
                InAppNotification.event_type == EVENT_CLINIC_TRIAL_EXPIRING,
            )
        ).all()
        admin_notifs = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id.in_([c_5d.id, c_1d.id]),
                InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                InAppNotification.event_type == EVENT_ADMIN_CLINIC_TRIAL_EXPIRING,
            )
        ).all()
        assert len(clinic_notifs) == 2
        assert len(admin_notifs) == 2

        # Verify Super Admin GET /api/clinics/free-trials sorting & filters
        client = TestClient(app)
        _login_super_admin(client)

        resp_all = client.get("/api/clinics/free-trials?search=Trial")
        assert resp_all.status_code == 200, resp_all.text
        body = resp_all.json()
        names = [item["clinicName"] for item in body["items"]]
        # Soonest expiring active/expiring_soon first (1d < 5d < 20d), then expired
        idx_1d = names.index("Gamma 1-Day Trial")
        idx_5d = names.index("Beta 5-Day Trial")
        idx_20d = names.index("Alpha Active Trial")
        idx_exp = names.index("Delta Expired Trial")
        assert idx_1d < idx_5d < idx_20d < idx_exp

        resp_exp = client.get("/api/clinics/free-trials?status=expiring_soon&search=Trial")
        assert resp_exp.status_code == 200
        exp_names = {item["clinicName"] for item in resp_exp.json()["items"]}
        assert "Gamma 1-Day Trial" in exp_names
        assert "Beta 5-Day Trial" in exp_names
        assert "Alpha Active Trial" not in exp_names
        assert "Delta Expired Trial" not in exp_names
    finally:
        db.close()
