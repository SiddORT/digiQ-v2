"""
Tests for Clinic Admin Appointment Rescheduling:
- Catalog activation for both Email and SMS `appointment_rescheduled` templates
- Rescheduling an active booking to a new date/slot with new token, queue position,
  tentative/arrival time, and reschedule metadata
- SMS + Email template dispatch (with isolated transports) and patient in-app notification
- Validation: ineligible statuses, past dates, weekday mismatch, same slot,
  doctor unavailability, stopped queue session, duplicate phone, and capacity/overbook flow
"""

import secrets
import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminUser,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    QueueBooking,
    QueueSession,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


@pytest.fixture()
def superadmin_client():
    login_rate_limiter.reset()
    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD)
    with SessionLocal() as db:
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert sa is not None
        sa.password_hash = hash_password(SUPERADMIN_TEST_PASSWORD)
        sa.status = "active"
        sa.failed_login_count = 0
        sa.locked_until = None
        db.commit()
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={
            "email": SUPERADMIN_EMAIL,
            "password": SUPERADMIN_TEST_PASSWORD,
            "rememberMe": False,
        },
    )
    assert res.status_code == 200, res.text
    client.headers.update({"X-CSRF-Token": res.json()["csrfToken"]})
    return client


def _create_clinic_and_login(suffix: str) -> tuple[TestClient, dict]:
    phone = f"+9197{secrets.randbelow(90000000) + 10000000}"
    email = f"resched-clinic-{suffix}@example.com"
    password = f"Clinic#{suffix}99!"

    today = today_ist()
    tomorrow = today + timedelta(days=1)
    day_after = today + timedelta(days=2)
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]
    day_after_dow = VALID_DAYS[day_after.weekday()]

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Reschedule Test Clinic {suffix}",
            slug=f"resched-clinic-{suffix}",
            clinic_type="individual",
            phone=phone,
            email=email,
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(password),
        )
        db.add(clinic)
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Reschedule {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=30,
            status="active",
        )
        db.add(doctor)
        db.flush()

        # Slot 1: today morning (60 mins / 30 mins = 2 spots)
        slot_today_am = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="10:00",
            label="Morning OPD",
            display_order=0,
        )
        # Slot 2: today evening (30 mins / 30 mins = 1 spot — easy to test capacity)
        slot_today_pm = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="17:00",
            end_time="17:30",
            label="Evening OPD",
            display_order=1,
        )
        # Slot 3: tomorrow morning (60 mins / 30 mins = 2 spots)
        slot_tomorrow_am = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="11:00",
            label="Tomorrow Morning",
            display_order=2,
        )
        # Slot 4: day after tomorrow morning (for unavailability / stopped session tests)
        slot_day_after_am = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=day_after_dow,
            start_time="11:00",
            end_time="12:00",
            label="Day After OPD",
            display_order=3,
        )
        db.add_all([slot_today_am, slot_today_pm, slot_tomorrow_am, slot_day_after_am])
        db.commit()

        meta = {
            "clinic_id": str(clinic.id),
            "doctor_id": str(doctor.id),
            "today": today.isoformat(),
            "tomorrow": tomorrow.isoformat(),
            "day_after": day_after.isoformat(),
            "slot_today_am_id": str(slot_today_am.id),
            "slot_today_pm_id": str(slot_today_pm.id),
            "slot_tomorrow_am_id": str(slot_tomorrow_am.id),
            "slot_day_after_am_id": str(slot_day_after_am.id),
        }

    client = TestClient(app)
    login_res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})
    return client, meta


def test_appointment_rescheduled_templates_unlocked_and_toggleable(superadmin_client):
    for channel in ("email", "sms"):
        res = superadmin_client.get(f"/api/communication-templates?channel={channel}")
        assert res.status_code == 200, res.text
        target = next(
            item for item in res.json()["items"] if item["templateKey"] == "appointment_rescheduled"
        )
        assert target["eventAvailable"] is True
        assert target["eventUnavailableReason"] is None
        assert target["isActive"] is True

        orig_active = target["isActive"]
        try:
            for desired in (True, False, True):
                toggle = superadmin_client.patch(
                    f"/api/communication-templates/{target['id']}/status",
                    json={"isActive": desired},
                )
                assert toggle.status_code == 200, toggle.text
                assert toggle.json()["template"]["isActive"] is desired
        finally:
            superadmin_client.patch(
                f"/api/communication-templates/{target['id']}/status",
                json={"isActive": orig_active},
            )


def test_reschedule_end_to_end_notifications_and_metadata(superadmin_client, monkeypatch):
    suffix = secrets.token_hex(4)
    patient_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"resched-patient-{suffix}@example.com"

    sent_emails: list[dict] = []
    sent_sms: list[dict] = []

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append({"template_key": template_key, "to_email": to_email, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        sent_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    def sync_enqueue(notifications: list[dict]) -> bool:
        with SessionLocal() as db:
            for item in notifications:
                notification_service.dispatch_template_notifications(db, **item)
        return True

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)
    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", sync_enqueue)

    clinic_client, meta = _create_clinic_and_login(suffix)

    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_smtp_enabled = smtp_row.enabled if smtp_row else None
        prev_sms_enabled = sms_row.enabled if sms_row else None
        if smtp_row is None:
            db.add(CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}", secret_json="{}"))
        else:
            smtp_row.enabled = True
        if sms_row is None:
            db.add(CommunicationChannelSetting(channel="sms", enabled=True, config_json="{}", secret_json="{}"))
        else:
            sms_row.enabled = True

        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "appointment_rescheduled",
            )
        )
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_rescheduled",
            )
        )
        assert email_tpl is not None and sms_tpl is not None
        assert email_tpl.is_active is True
        assert sms_tpl.is_active is True

        patient = PatientAccount(
            full_name=f"Patient Resched {suffix}",
            phone=patient_phone,
            email=patient_email,
            status="active",
        )
        db.add(patient)
        db.commit()
        patient_id = patient.id

    try:
        # 1. Create a manual booking in today's morning slot
        create_res = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": meta["doctor_id"],
                "bookingDate": meta["today"],
                "slotId": meta["slot_today_am_id"],
                "bookingSource": "phone",
                "patientName": f"Patient Resched {suffix}",
                "patientPhone": patient_phone,
                "markArrived": False,
            },
        )
        assert create_res.status_code == 201, create_res.text
        orig_token = create_res.json()["token"]
        assert orig_token["tokenCode"].endswith("-01")
        assert len(orig_token["tokenCode"].split("-")) == 3
        assert orig_token["isRescheduled"] is False

        # Clear any booking confirmation notifications captured above
        sent_emails.clear()
        sent_sms.clear()

        # 2. Reschedule to tomorrow morning slot with a reason
        resched_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{orig_token['id']}/reschedule",
            json={
                "bookingDate": meta["tomorrow"],
                "slotId": meta["slot_tomorrow_am_id"],
                "reason": "Doctor conference in morning",
            },
        )
        assert resched_res.status_code == 200, resched_res.text
        body = resched_res.json()
        moved = body["token"]
        assert moved["id"] == orig_token["id"]
        assert moved["bookingDate"] == meta["tomorrow"]
        assert moved["slotId"] == meta["slot_tomorrow_am_id"]
        assert moved["slotStartTime"] == "10:00"
        assert moved["slotEndTime"] == "11:00"
        assert moved["tokenCode"] == orig_token["tokenCode"]
        assert moved["queuePosition"] == 1
        assert moved["tentativeTime"] == "10:00"
        assert moved["status"] == "booked"
        assert moved["isRescheduled"] is True
        assert moved["rescheduleCount"] == 1
        assert moved["rescheduledAt"] is not None
        assert moved["rescheduleReason"] == "Doctor conference in morning"
        assert meta["today"] in (moved["previousScheduleSummary"] or "")
        assert body["previousTokenCode"] == orig_token["tokenCode"]
        assert body["previousDate"] == meta["today"]

        # 3. Verify old slot is now empty and new slot contains the rescheduled token
        old_queue = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={meta['doctor_id']}&date={meta['today']}&slotId={meta['slot_today_am_id']}"
        )
        assert old_queue.status_code == 200
        assert len(old_queue.json()["tokens"]) == 0

        new_queue = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={meta['doctor_id']}&date={meta['tomorrow']}&slotId={meta['slot_tomorrow_am_id']}"
        )
        assert new_queue.status_code == 200
        assert len(new_queue.json()["tokens"]) == 1
        assert new_queue.json()["tokens"][0]["isRescheduled"] is True

        # 4. Verify SMS + Email dispatched with updated variables and logged
        assert len(sent_emails) == 1
        assert sent_emails[0]["template_key"] == "appointment_rescheduled"
        assert sent_emails[0]["to_email"] == patient_email
        assert sent_emails[0]["variables"]["booking_date"] == meta["tomorrow"]
        assert sent_emails[0]["variables"]["token_code"] == moved["tokenCode"]
        assert sent_emails[0]["variables"]["tentative_time"] == "10:00 AM"

        assert len(sent_sms) == 1
        assert sent_sms[0]["template_key"] == "appointment_rescheduled"
        assert sent_sms[0]["to_phone"] == patient_phone
        assert sent_sms[0]["variables"]["booking_date"] == meta["tomorrow"]
        assert sent_sms[0]["variables"]["token_code"] == moved["tokenCode"]

        with SessionLocal() as db:
            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == "appointment_rescheduled",
                    CommunicationLog.recipient.in_([patient_email, patient_phone]),
                )
            ).all()
            assert len(logs) == 2
            assert {log.channel for log in logs} == {"email", "sms"}
            assert all(log.status == "sent" for log in logs)

            in_app = db.scalar(
                select(InAppNotification).where(
                    InAppNotification.recipient_scope == "patient",
                    InAppNotification.patient_id == patient_id,
                    InAppNotification.event_type == "appointment_rescheduled",
                )
            )
            assert in_app is not None
            assert meta["tomorrow"] in in_app.message
            assert "Doctor conference in morning" in in_app.message
    finally:
        with SessionLocal() as db:
            if prev_smtp_enabled is not None:
                row = db.get(CommunicationChannelSetting, "smtp")
                if row:
                    row.enabled = prev_smtp_enabled
            if prev_sms_enabled is not None:
                row = db.get(CommunicationChannelSetting, "sms")
                if row:
                    row.enabled = prev_sms_enabled
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_([patient_email, patient_phone])
                )
            )
            db.execute(delete(InAppNotification).where(InAppNotification.patient_id == patient_id))
            p = db.get(PatientAccount, patient_id)
            if p:
                db.delete(p)
            c = db.get(ClinicRegistration, meta["clinic_id"])
            if c:
                db.delete(c)
            db.commit()


def test_reschedule_validations_and_overbook_override(monkeypatch):
    suffix = secrets.token_hex(4)
    phone_a = f"+9195{secrets.randbelow(90000000) + 10000000}"
    phone_b = f"+9194{secrets.randbelow(90000000) + 10000000}"

    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", lambda _items: True)
    monkeypatch.setattr(
        clinic_queue_service,
        "dispatch_template_notifications",
        lambda *a, **kw: {"email": {"sent": False}, "sms": {"sent": False}},
    )

    clinic_client, meta = _create_clinic_and_login(suffix)

    try:
        # Issue token A in today morning
        res_a = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": meta["doctor_id"],
                "bookingDate": meta["today"],
                "slotId": meta["slot_today_am_id"],
                "bookingSource": "walk_in",
                "patientName": "Patient Alpha",
                "patientPhone": phone_a,
                "markArrived": True,
            },
        )
        assert res_a.status_code == 201, res_a.text
        token_a = res_a.json()["token"]

        # Issue token B in today evening (fills its 1-spot capacity)
        res_b = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": meta["doctor_id"],
                "bookingDate": meta["today"],
                "slotId": meta["slot_today_pm_id"],
                "bookingSource": "phone",
                "patientName": "Patient Beta",
                "patientPhone": phone_b,
            },
        )
        assert res_b.status_code == 201, res_b.text
        token_b = res_b.json()["token"]

        # 1. Past date rejected
        yesterday = (today_ist() - timedelta(days=1)).isoformat()
        past_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": yesterday, "slotId": meta["slot_today_am_id"]},
        )
        assert past_res.status_code == 400
        assert past_res.json()["code"] == "PAST_DATE_NOT_ALLOWED"

        # 2. Weekday mismatch rejected (tomorrow slot used with today's date)
        mismatch_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": meta["today"], "slotId": meta["slot_tomorrow_am_id"]},
        )
        assert mismatch_res.status_code == 400
        assert mismatch_res.json()["code"] == "SLOT_DAY_MISMATCH"

        # 3. Same date and slot rejected
        same_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": meta["today"], "slotId": meta["slot_today_am_id"]},
        )
        assert same_res.status_code == 400
        assert same_res.json()["code"] == "SAME_SLOT_RESCHEDULE"

        # 4. Doctor unavailability rejected
        with SessionLocal() as db:
            unavail = ClinicDoctorUnavailability(
                doctor_id=meta["doctor_id"],
                unavailable_date=today_ist() + timedelta(days=2),
                is_full_day=False,
                slot_id=meta["slot_day_after_am_id"],
                reason="Surgery block",
            )
            db.add(unavail)
            db.commit()
            unavail_id = unavail.id

        unavail_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": meta["day_after"], "slotId": meta["slot_day_after_am_id"]},
        )
        assert unavail_res.status_code == 409
        assert unavail_res.json()["code"] == "DOCTOR_UNAVAILABLE"

        # Remove unavailability and test stopped queue session rejection
        with SessionLocal() as db:
            u = db.get(ClinicDoctorUnavailability, unavail_id)
            if u:
                db.delete(u)
            db.add(
                QueueSession(
                    clinic_id=meta["clinic_id"],
                    doctor_id=meta["doctor_id"],
                    slot_id=meta["slot_day_after_am_id"],
                    queue_date=today_ist() + timedelta(days=2),
                    slot_start_time="11:00",
                    slot_end_time="12:00",
                    status="stopped",
                    status_reason="Closed early",
                )
            )
            db.commit()

        stopped_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": meta["day_after"], "slotId": meta["slot_day_after_am_id"]},
        )
        assert stopped_res.status_code == 409
        assert stopped_res.json()["code"] == "QUEUE_STOPPED"

        # 5. Capacity reached requires explicit overbook confirmation
        cap_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={"bookingDate": meta["today"], "slotId": meta["slot_today_pm_id"]},
        )
        assert cap_res.status_code == 409
        assert cap_res.json()["code"] == "SLOT_CAPACITY_REACHED"
        assert cap_res.json()["requiresOverbookConfirm"] is True

        # Confirming overbook succeeds and assigns next token number T-02
        overbook_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_a['id']}/reschedule",
            json={
                "bookingDate": meta["today"],
                "slotId": meta["slot_today_pm_id"],
                "confirmOverbook": True,
                "overbookReason": "Urgent patient request",
                "reason": "Moved to evening slot",
            },
        )
        assert overbook_res.status_code == 200, overbook_res.text
        moved_a = overbook_res.json()["token"]
        assert moved_a["tokenCode"].endswith("-02")
        assert len(moved_a["tokenCode"].split("-")) == 3
        assert moved_a["isOverbooked"] is True
        assert moved_a["isRescheduled"] is True
        assert moved_a["status"] == "booked"

        # 6. Duplicate phone in target slot rejected
        dup_seed = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": meta["doctor_id"],
                "bookingDate": meta["tomorrow"],
                "slotId": meta["slot_tomorrow_am_id"],
                "bookingSource": "phone",
                "patientName": "Patient Beta",
                "patientPhone": phone_b,
            },
        )
        assert dup_seed.status_code == 201, dup_seed.text

        dup_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_b['id']}/reschedule",
            json={"bookingDate": meta["tomorrow"], "slotId": meta["slot_tomorrow_am_id"]},
        )
        assert dup_res.status_code == 409
        assert dup_res.json()["code"] == "DUPLICATE_BOOKING"

        # 7. Cancelled or completed appointments cannot be rescheduled
        cancel_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_b['id']}/action",
            json={"action": "cancel", "reason": "No longer needed"},
        )
        assert cancel_res.status_code == 200
        inval_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{token_b['id']}/reschedule",
            json={"bookingDate": meta["today"], "slotId": meta["slot_today_am_id"]},
        )
        assert inval_res.status_code == 400
        assert inval_res.json()["code"] == "INVALID_TRANSITION"
    finally:
        with SessionLocal() as db:
            c = db.get(ClinicRegistration, meta["clinic_id"])
            if c:
                db.delete(c)
            db.commit()
