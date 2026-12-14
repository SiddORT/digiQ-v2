"""End-to-end tests for clinic plan expiry, unified booking lock, clinic-scoped delivery logs, and admin overview."""

from __future__ import annotations

import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin
from app.config import settings
from app.database import SessionLocal
from app.main import app
from app.models import (
    AdminRole,
    AdminSession,
    AdminUser,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicMessagingTopupCredit,
    ClinicMonthlyMessagingUsage,
    ClinicRegistration,
    ClinicSession,
    CommunicationLog,
    PatientAccount,
    SubscriptionPlan,
    SupportTicket,
    utcnow,
)
from app.security import generate_csrf_token, generate_session_token, hash_password, hash_session_token
from app.services.clinic_quota_service import (
    current_usage_month_ist,
    record_clinic_messaging_usage,
)
from app.services.clinic_queue_service import ClinicQueueError, create_manual_queue_token
from app.services.messaging_service import DeliveryResult
from app.services.patient_booking_service import (
    VALID_DAYS,
    get_doctor_booking_availability,
    today_ist,
)

TEST_PREFIX = "99511"
STRONG_PW = "TestPass!511"


def _make_admin_client(db) -> tuple[TestClient, AdminUser, AdminSession]:
    admin = db.query(AdminUser).filter(AdminUser.email == SUPERADMIN_EMAIL).first()
    if admin is None:
        provision_superadmin(STRONG_PW)
        db.expire_all()
        admin = db.query(AdminUser).filter(AdminUser.email == SUPERADMIN_EMAIL).first()
    assert admin is not None

    raw_tok = generate_session_token()
    csrf = generate_csrf_token()
    sess = AdminSession(
        admin_user_id=admin.id,
        session_token_hash=hash_session_token(raw_tok),
        csrf_token=csrf,
        device_name="pytest",
        browser="pytest",
        operating_system="Linux",
        ip_address="127.0.0.1",
        expires_at=utcnow() + timedelta(hours=2),
    )
    db.add(sess)
    db.commit()

    client = TestClient(app)
    client.cookies.set(settings.session_cookie_name, raw_tok)
    client.cookies.set(settings.csrf_cookie_name, csrf)
    client.headers.update({"X-CSRF-Token": csrf})
    return client, admin, sess


def _make_clinic_client(db, clinic: ClinicRegistration) -> tuple[TestClient, ClinicSession]:
    raw_tok = generate_session_token()
    csrf = generate_csrf_token()
    sess = ClinicSession(
        clinic_id=clinic.id,
        session_token_hash=hash_session_token(raw_tok),
        csrf_token=csrf,
        device_name="pytest",
        browser="pytest",
        operating_system="Linux",
        ip_address="127.0.0.1",
        expires_at=utcnow() + timedelta(hours=2),
    )
    db.add(sess)
    db.commit()

    client = TestClient(app)
    client.cookies.set(settings.clinic_session_cookie_name, raw_tok)
    client.cookies.set(settings.clinic_csrf_cookie_name, csrf)
    client.headers.update({"X-CSRF-Token": csrf})
    return client, sess


def test_plan_expiry_override_and_booking_lock_lifecycle():
    db = SessionLocal()
    created_ids: dict[str, list] = {
        "clinics": [],
        "plans": [],
        "admins": [],
        "patients": [],
    }
    try:
        admin_client, _admin_user, admin_sess = _make_admin_client(db)
        created_ids["admins"].append(admin_sess.id)

        fixed_plan = SubscriptionPlan(
            name=f"Fixed Monthly 511 {uuid.uuid4().hex[:5]}",
            plan_code=f"FM511-{uuid.uuid4().hex[:4].upper()}",
            target_type="both",
            pricing_model="fixed_monthly_quota",
            billing_cycle="monthly",
            base_amount=1999,
            monthly_sms_quota=5,
            monthly_email_quota=10,
            status="active",
        )
        tiered_plan = SubscriptionPlan(
            name=f"Tiered Quarterly 511 {uuid.uuid4().hex[:5]}",
            plan_code=f"TQ511-{uuid.uuid4().hex[:4].upper()}",
            target_type="individual",
            pricing_model="per_patient_tiered",
            billing_cycle="quarterly",
            base_amount=999,
            status="active",
        )
        db.add_all([fixed_plan, tiered_plan])
        db.flush()
        created_ids["plans"].extend([fixed_plan.id, tiered_plan.id])

        now = utcnow()
        clinic = ClinicRegistration(
            phone=f"{TEST_PREFIX}{uuid.uuid4().int % 100000:05d}",
            email=f"clinic511-{uuid.uuid4().hex[:6]}@digiq.test",
            clinic_name="Lifecycle Test Clinic 511",
            slug=f"lifecycle-511-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="411001",
            country="India",
            state="Maharashtra",
            city="Pune",
            address_line_1="101 Test Street",
            status="active",
            trial_started_at=now - timedelta(days=5),
            trial_ends_at=now + timedelta(days=25),
            trial_status="active",
        )
        other_clinic = ClinicRegistration(
            phone=f"{TEST_PREFIX}{uuid.uuid4().int % 100000:05d}",
            email=f"other511-{uuid.uuid4().hex[:6]}@digiq.test",
            clinic_name="Other Tiered Clinic 511",
            slug=f"other-511-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="411001",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="202 Other Street",
            status="active",
        )
        db.add_all([clinic, other_clinic])
        db.flush()
        created_ids["clinics"].extend([clinic.id, other_clinic.id])

        tomorrow = today_ist() + timedelta(days=1)
        dow = VALID_DAYS[tomorrow.weekday()]
        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr Quota Test",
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
        db.commit()

        # 1. Assign plan with custom expiry date (45 days out)
        custom_expiry = (today_ist() + timedelta(days=45)).isoformat()
        res = admin_client.put(
            f"/api/clinics/{clinic.id}/plan",
            json={"planId": str(fixed_plan.id), "planExpiresAt": custom_expiry},
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["quotaUsage"]["planExpiry"]["hasPlan"] is True
        assert data["quotaUsage"]["planExpiry"]["isExpired"] is False
        assert data["quotaUsage"]["planExpiry"]["daysRemaining"] >= 44
        assert data["quotaUsage"]["bookingLock"]["bookingLocked"] is False

        # Assign tiered plan to other_clinic with default quarterly expiry
        res_other = admin_client.put(
            f"/api/clinics/{other_clinic.id}/plan",
            json={"planId": str(tiered_plan.id)},
        )
        assert res_other.status_code == 200, res_other.text
        assert res_other.json()["quotaUsage"]["planExpiry"]["daysRemaining"] >= 85

        # Invalid expiry before start date is rejected
        bad_res = admin_client.put(
            f"/api/clinics/{clinic.id}/plan",
            json={
                "planId": str(fixed_plan.id),
                "planStartedAt": "2026-12-20",
                "planExpiresAt": "2026-12-10",
            },
        )
        assert bad_res.status_code == 400
        assert bad_res.json().get("code") == "INVALID_PLAN_EXPIRY"

        # 2. Simulate plan expiry -> locks public availability, walk-in, and phone bookings
        db.expire_all()
        clinic = db.get(ClinicRegistration, clinic.id)
        clinic.plan_started_at = now - timedelta(days=35)
        clinic.plan_expires_at = now - timedelta(hours=3)
        db.commit()

        avail_expired = get_doctor_booking_availability(
            db, slug=clinic.slug, doctor_id=str(doctor.id), days_count=3
        )
        assert avail_expired["bookingLocked"] is True
        assert avail_expired["bookingLockReason"] == "plan_expired"
        assert all(
            not s["isBookable"]
            for day in avail_expired["days"]
            for s in day["slots"]
        )

        for source in ("walk_in", "phone"):
            try:
                create_manual_queue_token(
                    db,
                    clinic=clinic,
                    scoped_branch=None,
                    doctor_id=str(doctor.id),
                    branch_id_raw=None,
                    slot_id_raw=str(slot.id),
                    booking_date_raw=tomorrow.isoformat(),
                    booking_source=source,
                    patient_name_raw="Blocked Patient",
                    patient_phone_raw="9876500511",
                )
                assert False, f"Expected PLAN_EXPIRED lock for {source}"
            except ClinicQueueError as exc:
                assert exc.code == "PLAN_EXPIRED"
                assert exc.status_code == 403

        # Renew plan -> unlocks immediately
        renewed_expiry = (today_ist() + timedelta(days=30)).isoformat()
        renew_res = admin_client.put(
            f"/api/clinics/{clinic.id}/plan",
            json={"planId": str(fixed_plan.id), "planExpiresAt": renewed_expiry},
        )
        assert renew_res.status_code == 200
        assert renew_res.json()["quotaUsage"]["bookingLock"]["bookingLocked"] is False

        db.expire_all()
        clinic = db.get(ClinicRegistration, clinic.id)
        avail_renewed = get_doctor_booking_availability(
            db, slug=clinic.slug, doctor_id=str(doctor.id), days_count=3
        )
        assert avail_renewed["bookingLocked"] is False

        # 3. Exhaust monthly SMS quota (5/5) -> locks online, walk-in, and phone bookings
        with patch(
            "app.services.notification_service.send_template_email",
            return_value=DeliveryResult(attempted=True, sent=True),
        ):
            record_clinic_messaging_usage(db, clinic_id=clinic.id, channel="sms", count=5)
            db.commit()

        avail_quota = get_doctor_booking_availability(
            db, slug=clinic.slug, doctor_id=str(doctor.id), days_count=3
        )
        assert avail_quota["bookingLocked"] is True
        assert avail_quota["bookingLockReason"] == "quota_exhausted"

        for source in ("walk_in", "phone"):
            try:
                create_manual_queue_token(
                    db,
                    clinic=clinic,
                    scoped_branch=None,
                    doctor_id=str(doctor.id),
                    branch_id_raw=None,
                    slot_id_raw=str(slot.id),
                    booking_date_raw=tomorrow.isoformat(),
                    booking_source=source,
                    patient_name_raw="Quota Blocked",
                    patient_phone_raw="9876500512",
                )
                assert False, f"Expected QUOTA_EXHAUSTED lock for {source}"
            except ClinicQueueError as exc:
                assert exc.code == "QUOTA_EXHAUSTED"
                assert exc.status_code == 403

        # 4. Super Admin Plans Overview includes both Fixed Monthly & Tiered clinics + lock status
        overview_all = admin_client.get(
            f"/api/plans/quota-usage?search=511"
        )
        assert overview_all.status_code == 200, overview_all.text
        ov_data = overview_all.json()
        clinic_ids_in_ov = {item["clinicId"] for item in ov_data["items"]}
        assert str(clinic.id) in clinic_ids_in_ov
        assert str(other_clinic.id) in clinic_ids_in_ov
        assert ov_data["summary"]["lockedCount"] >= 1

        overview_locked = admin_client.get(
            "/api/plans/quota-usage?lockStatus=quota_exhausted&search=Lifecycle%20Test%20Clinic%20511"
        )
        assert overview_locked.status_code == 200
        assert overview_locked.json()["total"] == 1
        assert overview_locked.json()["items"][0]["bookingLock"]["reason"] == "quota_exhausted"

        # Credit top-up -> unlocks bookings immediately!
        topup_res = admin_client.post(
            f"/api/clinics/{clinic.id}/quota-topups",
            json={"channel": "sms", "quantity": 50, "note": "Unlock test"},
        )
        assert topup_res.status_code == 201, topup_res.text
        assert topup_res.json()["quotaUsage"]["bookingLock"]["bookingLocked"] is False

        db.expire_all()
        clinic = db.get(ClinicRegistration, clinic.id)
        avail_unlocked = get_doctor_booking_availability(
            db, slug=clinic.slug, doctor_id=str(doctor.id), days_count=3
        )
        assert avail_unlocked["bookingLocked"] is False

        # 5. Clinic-scoped SMS & Email Delivery Logs API
        curr_month = current_usage_month_ist()
        log_sms = CommunicationLog(
            clinic_id=clinic.id,
            channel="sms",
            recipient="+919876543210",
            owner_name="Aarav Sharma",
            owner_type="patient",
            template_key="booking_confirmed",
            subject="",
            message_preview="Token #A01 confirmed for Dr Quota Test",
            status="sent",
        )
        log_email = CommunicationLog(
            clinic_id=clinic.id,
            channel="email",
            recipient="aarav@example.com",
            owner_name="Aarav Sharma",
            owner_type="patient",
            template_key="appointment_reminder",
            subject="Your OPD appointment tomorrow",
            message_preview="Reminder for your appointment",
            status="failed",
            error_message="SMTP timeout",
        )
        log_other_clinic = CommunicationLog(
            clinic_id=other_clinic.id,
            channel="sms",
            recipient="+919999988888",
            owner_name="Private Patient",
            owner_type="patient",
            template_key="booking_confirmed",
            status="sent",
        )
        db.add_all([log_sms, log_email, log_other_clinic])
        db.commit()

        clinic_client, _ = _make_clinic_client(db, clinic)
        logs_res = clinic_client.get(f"/api/clinic-portal/communication-logs?month={curr_month}")
        assert logs_res.status_code == 200, logs_res.text
        logs_data = logs_res.json()
        assert logs_data["total"] >= 2
        assert logs_data["summary"]["totalSms"] == 1
        assert logs_data["summary"]["totalEmail"] >= 1
        assert logs_data["summary"]["totalSent"] >= 1
        assert logs_data["summary"]["totalFailed"] == 1
        recipients = {item["recipient"] for item in logs_data["items"]}
        assert "+919876543210" in recipients
        assert "aarav@example.com" in recipients
        assert "+919999988888" not in recipients  # Strict clinic isolation

        # Filter by channel & search
        sms_only = clinic_client.get(
            f"/api/clinic-portal/communication-logs?month={curr_month}&channel=sms&search=Aarav"
        )
        assert sms_only.status_code == 200
        assert sms_only.json()["total"] == 1
        assert sms_only.json()["items"][0]["eventLabel"] == "Booking Confirmed"

    finally:
        db.rollback()
        for cid in created_ids["clinics"]:
            db.query(CommunicationLog).filter(CommunicationLog.clinic_id == cid).delete()
            db.query(ClinicMessagingTopupCredit).filter(ClinicMessagingTopupCredit.clinic_id == cid).delete()
            db.query(ClinicMonthlyMessagingUsage).filter(ClinicMonthlyMessagingUsage.clinic_id == cid).delete()
            db.query(SupportTicket).filter(SupportTicket.requester_clinic_id == cid).delete()
            c_obj = db.get(ClinicRegistration, cid)
            if c_obj:
                db.delete(c_obj)
        for pid in created_ids["plans"]:
            p_obj = db.get(SubscriptionPlan, pid)
            if p_obj:
                db.delete(p_obj)
        for sid in created_ids["admins"]:
            db.query(AdminSession).filter(AdminSession.id == sid).delete()
        db.commit()
        db.close()
