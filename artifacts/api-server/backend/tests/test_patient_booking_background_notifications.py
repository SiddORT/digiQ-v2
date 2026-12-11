"""
Regression tests for Task #323:
- Patient self-booking (guest auto-account creation and signed-in rebooking),
  patient cancellation, and new-patient OTP signup return promptly even when
  SMTP and KIT SMS gateways are slow, blocked, or unreachable.
- Booking persistence, cancellation state transitions, and synchronous in-app
  clinic notifications are committed before the HTTP response returns.
- Patient and clinic email & SMS template notifications dispatch asynchronously
  in the background worker via notification_jobs and are recorded in
  Communication Logs once drained.
"""

import secrets
import sys
import time
import uuid
from datetime import timedelta
from pathlib import Path
from threading import Event

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    PatientOtpChallenge,
    QueueBooking,
)
from app.security import (  # noqa: E402
    hash_password,
    patient_otp_send_rate_limiter,
    patient_otp_verify_rate_limiter,
)
from app.services import notification_jobs, notification_service, patient_booking_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

PATIENT_BOOKING_TEMPLATES = (
    ("email", "patient_registration_welcome"),
    ("sms", "patient_registration_welcome"),
    ("email", "appointment_booked_patient"),
    ("sms", "appointment_booked_patient"),
    ("email", "appointment_booked_clinic"),
    ("sms", "appointment_booked_clinic"),
    ("email", "appointment_cancelled_by_patient"),
    ("sms", "appointment_cancelled_by_patient"),
)

PATIENT_BOOKING_TEMPLATE_KEYS = {key for _, key in PATIENT_BOOKING_TEMPLATES}


def _enable_channels_and_templates(db, templates: tuple[tuple[str, str], ...]):
    ensure_default_templates(db)
    prev_smtp: bool | None = None
    prev_sms: bool | None = None
    created_smtp = False
    created_sms = False
    orig_tpl_states: dict[tuple[str, str], bool] = {}

    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    sms_row = db.get(CommunicationChannelSetting, "sms")
    if smtp_row is None:
        created_smtp = True
        smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}", secret_json="{}")
        db.add(smtp_row)
    else:
        prev_smtp = smtp_row.enabled
        smtp_row.enabled = True

    if sms_row is None:
        created_sms = True
        sms_row = CommunicationChannelSetting(channel="sms", enabled=True, config_json="{}", secret_json="{}")
        db.add(sms_row)
    else:
        prev_sms = sms_row.enabled
        sms_row.enabled = True

    for ch, key in templates:
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == ch,
                CommunicationTemplate.template_key == key,
            )
        )
        assert tpl is not None, f"Missing template {ch}:{key}"
        orig_tpl_states[(ch, key)] = tpl.is_active
        tpl.is_active = True

    return {
        "prev_smtp": prev_smtp,
        "prev_sms": prev_sms,
        "created_smtp": created_smtp,
        "created_sms": created_sms,
        "orig_tpl_states": orig_tpl_states,
    }


def _restore_channels_and_templates(db, saved: dict):
    if saved["created_smtp"]:
        row = db.get(CommunicationChannelSetting, "smtp")
        if row is not None:
            db.delete(row)
    elif saved["prev_smtp"] is not None:
        row = db.get(CommunicationChannelSetting, "smtp")
        if row is not None:
            row.enabled = saved["prev_smtp"]

    if saved["created_sms"]:
        row = db.get(CommunicationChannelSetting, "sms")
        if row is not None:
            db.delete(row)
    elif saved["prev_sms"] is not None:
        row = db.get(CommunicationChannelSetting, "sms")
        if row is not None:
            row.enabled = saved["prev_sms"]

    for (ch, key), orig in saved["orig_tpl_states"].items():
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == ch,
                CommunicationTemplate.template_key == key,
            )
        )
        if tpl is not None:
            tpl.is_active = orig


def test_patient_booking_and_cancel_dispatch_notifications_in_background_without_blocking(monkeypatch):
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()
    suffix = secrets.token_hex(4)
    tomorrow = today_ist() + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    delivery_started = Event()
    release_delivery = Event()
    delivered: list[dict] = []
    captured_otp: dict[str, str] = {}

    def fake_otp_sms(db, *, template_key: str, to_phone: str, variables: dict):
        captured_otp["otp"] = str(variables.get("otp") or "")
        return DeliveryResult(attempted=True, sent=True)

    def slow_send_email(db, *, template_key: str, to_email: str, variables: dict):
        if template_key in PATIENT_BOOKING_TEMPLATE_KEYS:
            delivery_started.set()
            release_delivery.wait(timeout=5.0)
            delivered.append(
                {
                    "channel": "email",
                    "template_key": template_key,
                    "recipient": to_email,
                    "variables": dict(variables),
                }
            )
        return DeliveryResult(attempted=True, sent=True)

    def slow_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        if template_key in PATIENT_BOOKING_TEMPLATE_KEYS:
            delivery_started.set()
            release_delivery.wait(timeout=5.0)
            delivered.append(
                {
                    "channel": "sms",
                    "template_key": template_key,
                    "recipient": to_phone,
                    "variables": dict(variables),
                }
            )
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service

    monkeypatch.setattr(
        patient_booking_service,
        "check_template_sms_ready",
        lambda *args, **kwargs: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_otp_sms)
    monkeypatch.setattr(notification_service, "send_template_email", slow_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", slow_send_sms)

    clinic_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    clinic_email = f"patient-async-clinic-{suffix}@example.com"
    clinic_slug = f"patient-async-{suffix}"
    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"patient-async-user-{suffix}@example.com"
    patient_name = f"Async Patient {suffix}"

    clinic_id: uuid.UUID | None = None
    saved_comm: dict | None = None

    with SessionLocal() as db:
        saved_comm = _enable_channels_and_templates(db, PATIENT_BOOKING_TEMPLATES)

        clinic = ClinicRegistration(
            clinic_name=f"Patient Async Clinic {suffix}",
            slug=clinic_slug,
            clinic_type="individual",
            phone=clinic_phone,
            email=clinic_email,
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(f"Clinic#{suffix}99!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Kavita Rao {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_morning = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="11:00",
            label="Morning OPD",
            display_order=0,
        )
        slot_evening = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="16:00",
            end_time="18:00",
            label="Evening OPD",
            display_order=1,
        )
        db.add_all([slot_morning, slot_evening])
        db.flush()

        doctor_id = str(doctor.id)
        slot_morning_id = str(slot_morning.id)
        slot_evening_id = str(slot_evening.id)
        db.commit()

    try:
        client = TestClient(app)

        # 1. Guest OTP send & verify
        otp_send = client.post(
            "/api/patient/guest/otp/send",
            json={"phone": patient_phone, "patientName": patient_name},
        )
        assert otp_send.status_code == 200, otp_send.text
        challenge_id = otp_send.json()["challengeId"]
        otp_code = captured_otp["otp"]
        assert len(otp_code) == 6

        otp_verify = client.post(
            "/api/patient/guest/otp/verify",
            json={"challengeId": challenge_id, "otp": otp_code},
        )
        assert otp_verify.status_code == 200, otp_verify.text
        guest_token = otp_verify.json()["verificationToken"]

        # 2. Patient self-booking (with auto-created patient account) returns promptly
        delivery_started.clear()
        release_delivery.clear()
        delivered.clear()

        started_at = time.monotonic()
        book_res = client.post(
            f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
            json={
                "bookingDate": tomorrow.isoformat(),
                "slotId": slot_morning_id,
                "patientName": patient_name,
                "patientPhone": patient_phone,
                "patientEmail": patient_email,
                "guestVerificationToken": guest_token,
                "bookingSource": "qr_guest",
                "consentAccepted": True,
            },
        )
        elapsed = time.monotonic() - started_at

        assert book_res.status_code == 201, book_res.text
        assert elapsed < 2.0, f"Patient booking blocked for {elapsed:.2f}s"

        book_body = book_res.json()
        booking_id = book_body["booking"]["id"]
        assert book_body["accountCreated"] is True
        client.headers.update({"X-CSRF-Token": book_body["csrfToken"]})

        # Background worker picked up the batch and is blocked on simulated gateway,
        # while the HTTP request already returned and DB state is already committed.
        assert delivery_started.wait(timeout=2.0), "Background booking delivery did not start"
        assert delivered == []

        with SessionLocal() as check_db:
            saved_booking = check_db.get(QueueBooking, uuid.UUID(booking_id))
            assert saved_booking is not None
            assert saved_booking.status == "booked"
            in_app = check_db.scalars(
                select(InAppNotification).where(InAppNotification.clinic_id == clinic_id)
            ).all()
            assert len(in_app) == 1

        release_delivery.set()
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        actual_booking_deliveries = {(d["channel"], d["template_key"], d["recipient"]) for d in delivered}
        assert actual_booking_deliveries == {
            ("email", "patient_registration_welcome", patient_email),
            ("sms", "patient_registration_welcome", patient_phone),
            ("email", "appointment_booked_patient", patient_email),
            ("sms", "appointment_booked_patient", patient_phone),
            ("email", "appointment_booked_clinic", clinic_email),
            ("sms", "appointment_booked_clinic", clinic_phone),
        }

        # 3. Signed-in patient cancellation returns promptly while clinic alert runs in background
        delivery_started.clear()
        release_delivery.clear()
        delivered.clear()

        started_at = time.monotonic()
        cancel_res = client.post(f"/api/patient/bookings/{booking_id}/cancel")
        elapsed = time.monotonic() - started_at

        assert cancel_res.status_code == 200, cancel_res.text
        assert elapsed < 2.0, f"Patient cancel blocked for {elapsed:.2f}s"
        assert cancel_res.json()["booking"]["status"] == "cancelled"

        assert delivery_started.wait(timeout=2.0), "Background cancel delivery did not start"
        assert delivered == []

        with SessionLocal() as check_db:
            saved_booking = check_db.get(QueueBooking, uuid.UUID(booking_id))
            assert saved_booking is not None
            assert saved_booking.status == "cancelled"

        release_delivery.set()
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        actual_cancel_deliveries = {(d["channel"], d["template_key"], d["recipient"]) for d in delivered}
        assert actual_cancel_deliveries == {
            ("email", "appointment_cancelled_by_patient", clinic_email),
            ("sms", "appointment_cancelled_by_patient", clinic_phone),
        }

        # 4. Signed-in patient rebooking into another slot returns promptly (no duplicate welcome)
        delivery_started.clear()
        release_delivery.clear()
        delivered.clear()

        started_at = time.monotonic()
        rebook_res = client.post(
            f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
            json={
                "bookingDate": tomorrow.isoformat(),
                "slotId": slot_evening_id,
                "bookingSource": "qr_patient",
            },
        )
        elapsed = time.monotonic() - started_at

        assert rebook_res.status_code == 201, rebook_res.text
        assert elapsed < 2.0, f"Patient rebooking blocked for {elapsed:.2f}s"

        assert delivery_started.wait(timeout=2.0), "Background rebook delivery did not start"
        assert delivered == []

        release_delivery.set()
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        actual_rebook_deliveries = {(d["channel"], d["template_key"], d["recipient"]) for d in delivered}
        assert actual_rebook_deliveries == {
            ("email", "appointment_booked_patient", patient_email),
            ("sms", "appointment_booked_patient", patient_phone),
            ("email", "appointment_booked_clinic", clinic_email),
            ("sms", "appointment_booked_clinic", clinic_phone),
        }

        # 5. Verify all 12 background deliveries were logged in Communication Logs
        with SessionLocal() as verify_db:
            logs = verify_db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key.in_(list(PATIENT_BOOKING_TEMPLATE_KEYS)),
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    ),
                )
            ).all()
            assert len(logs) == 12
            assert all(log.status == "sent" for log in logs)
            counts: dict[tuple[str, str], int] = {}
            for log in logs:
                k = (log.channel, log.template_key)
                counts[k] = counts.get(k, 0) + 1
            assert counts == {
                ("email", "patient_registration_welcome"): 1,
                ("sms", "patient_registration_welcome"): 1,
                ("email", "appointment_booked_patient"): 2,
                ("sms", "appointment_booked_patient"): 2,
                ("email", "appointment_booked_clinic"): 2,
                ("sms", "appointment_booked_clinic"): 2,
                ("email", "appointment_cancelled_by_patient"): 1,
                ("sms", "appointment_cancelled_by_patient"): 1,
            }
    finally:
        release_delivery.set()
        notification_jobs.wait_for_pending_notifications(timeout=5.0)
        with SessionLocal() as cleanup_db:
            if saved_comm is not None:
                _restore_channels_and_templates(cleanup_db, saved_comm)
            cleanup_db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    )
                )
            )
            cleanup_db.execute(
                delete(PatientOtpChallenge).where(PatientOtpChallenge.phone == patient_phone)
            )
            if clinic_id is not None:
                cleanup_db.execute(
                    delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id)
                )
                c = cleanup_db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    cleanup_db.delete(c)
            cleanup_db.execute(delete(PatientAccount).where(PatientAccount.phone == patient_phone))
            cleanup_db.commit()


def test_patient_booking_and_cancel_succeed_promptly_when_gateways_are_unreachable(monkeypatch):
    patient_otp_send_rate_limiter.reset()
    patient_otp_verify_rate_limiter.reset()
    suffix = secrets.token_hex(4)
    tomorrow = today_ist() + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]
    captured_otp: dict[str, str] = {}

    def fake_otp_sms(db, *, template_key: str, to_phone: str, variables: dict):
        captured_otp["otp"] = str(variables.get("otp") or "")
        return DeliveryResult(attempted=True, sent=True)

    def failing_send_email(db, *, template_key: str, to_email: str, variables: dict):
        return DeliveryResult(attempted=True, sent=False, error="SMTP gateway unreachable")

    def failing_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        return DeliveryResult(attempted=True, sent=False, error="SMS gateway unreachable")

    from app.services import messaging_service

    monkeypatch.setattr(
        patient_booking_service,
        "check_template_sms_ready",
        lambda *args, **kwargs: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_sms", fake_otp_sms)
    monkeypatch.setattr(notification_service, "send_template_email", failing_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", failing_send_sms)

    clinic_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    clinic_email = f"patient-fail-clinic-{suffix}@example.com"
    clinic_slug = f"patient-fail-{suffix}"
    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"patient-fail-user-{suffix}@example.com"
    patient_name = f"Unreachable Patient {suffix}"

    clinic_id: uuid.UUID | None = None
    saved_comm: dict | None = None

    with SessionLocal() as db:
        saved_comm = _enable_channels_and_templates(db, PATIENT_BOOKING_TEMPLATES)

        clinic = ClinicRegistration(
            clinic_name=f"Patient Fail Clinic {suffix}",
            slug=clinic_slug,
            clinic_type="individual",
            phone=clinic_phone,
            email=clinic_email,
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(f"Clinic#{suffix}99!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Sanjay Kulkarni {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="11:00",
            label="Morning OPD",
            display_order=0,
        )
        db.add(slot)
        db.flush()

        doctor_id = str(doctor.id)
        slot_id = str(slot.id)
        db.commit()

    try:
        client = TestClient(app)

        # Sign up via patient login OTP -> verifies welcome email/SMS also fails gracefully in background
        otp_send = client.post("/api/patient/auth/otp/send", json={"phone": patient_phone})
        assert otp_send.status_code == 200, otp_send.text
        challenge_id = otp_send.json()["challengeId"]
        otp_code = captured_otp["otp"]

        started_at = time.monotonic()
        verify_res = client.post(
            "/api/patient/auth/otp/verify",
            json={
                "challengeId": challenge_id,
                "otp": otp_code,
                "fullName": patient_name,
                "email": patient_email,
                "consentAccepted": True,
            },
        )
        assert verify_res.status_code == 200, verify_res.text
        assert time.monotonic() - started_at < 2.0
        client.headers.update({"X-CSRF-Token": verify_res.json()["csrfToken"]})

        # Book slot while gateways are unreachable
        started_at = time.monotonic()
        book_res = client.post(
            f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
            json={
                "bookingDate": tomorrow.isoformat(),
                "slotId": slot_id,
                "bookingSource": "qr_patient",
            },
        )
        assert book_res.status_code == 201, book_res.text
        assert time.monotonic() - started_at < 2.0
        booking_id = book_res.json()["booking"]["id"]

        # Cancel booking while gateways are unreachable
        started_at = time.monotonic()
        cancel_res = client.post(f"/api/patient/bookings/{booking_id}/cancel")
        assert cancel_res.status_code == 200, cancel_res.text
        assert time.monotonic() - started_at < 2.0
        assert cancel_res.json()["booking"]["status"] == "cancelled"

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        with SessionLocal() as verify_db:
            logs = verify_db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key.in_(list(PATIENT_BOOKING_TEMPLATE_KEYS)),
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    ),
                )
            ).all()
            assert len(logs) == 8
            assert all(log.status == "failed" for log in logs)
            assert {(log.channel, log.template_key) for log in logs} == set(PATIENT_BOOKING_TEMPLATES)
    finally:
        notification_jobs.wait_for_pending_notifications(timeout=5.0)
        with SessionLocal() as cleanup_db:
            if saved_comm is not None:
                _restore_channels_and_templates(cleanup_db, saved_comm)
            cleanup_db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    )
                )
            )
            cleanup_db.execute(
                delete(PatientOtpChallenge).where(PatientOtpChallenge.phone == patient_phone)
            )
            if clinic_id is not None:
                cleanup_db.execute(
                    delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id)
                )
                c = cleanup_db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    cleanup_db.delete(c)
            cleanup_db.execute(delete(PatientAccount).where(PatientAccount.phone == patient_phone))
            cleanup_db.commit()
