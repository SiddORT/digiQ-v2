"""
Regression tests for Task #313:
- Manual token creation via Clinic Portal Queue Management returns promptly
  even when SMTP and KIT SMS gateways are slow/blocked.
- In-app clinic booking notification and token persistence happen synchronously
  before the HTTP response returns.
- Patient (`appointment_booked_patient`) and clinic (`appointment_booked_clinic`)
  email & SMS notifications still dispatch asynchronously in the background worker
  and are recorded in Communication Logs once drained.
"""

import secrets
import sys
import time
import uuid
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
    QueueBooking,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_jobs, notification_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402


def test_manual_token_booking_dispatches_notifications_in_background_without_blocking(monkeypatch):
    login_rate_limiter.reset()
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "08:30")
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    delivery_started = Event()
    release_delivery = Event()
    delivered: list[dict] = []

    def slow_send_email(db, *, template_key: str, to_email: str, variables: dict):
        if template_key in ("appointment_booked_patient", "appointment_booked_clinic"):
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
        if template_key in ("appointment_booked_patient", "appointment_booked_clinic"):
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

    monkeypatch.setattr(notification_service, "send_template_email", slow_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", slow_send_sms)

    clinic_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    clinic_email = f"manual-async-clinic-{suffix}@example.com"
    clinic_password = f"Clinic#{suffix}99!"

    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"manual-async-patient-{suffix}@example.com"
    patient_name = f"Walkin Patient {suffix}"

    clinic_id: uuid.UUID | None = None
    patient_id: uuid.UUID | None = None
    prev_smtp: bool | None = None
    prev_sms: bool | None = None
    created_smtp = False
    created_sms = False
    orig_tpl_states: dict[tuple[str, str], bool] = {}

    with SessionLocal() as db:
        ensure_default_templates(db)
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

        for ch, key in (
            ("email", "appointment_booked_patient"),
            ("sms", "appointment_booked_patient"),
            ("email", "appointment_booked_clinic"),
            ("sms", "appointment_booked_clinic"),
        ):
            tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == ch,
                    CommunicationTemplate.template_key == key,
                )
            )
            assert tpl is not None, f"Missing template {ch}:{key}"
            orig_tpl_states[(ch, key)] = tpl.is_active
            tpl.is_active = True

        clinic = ClinicRegistration(
            clinic_name=f"Manual Async Clinic {suffix}",
            slug=f"manual-async-{suffix}",
            clinic_type="individual",
            phone=clinic_phone,
            email=clinic_email,
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(clinic_password),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Kavya Rao {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="13:00",
            label="Morning OPD",
            display_order=0,
        )
        db.add(slot)
        db.flush()

        patient = PatientAccount(
            phone=patient_phone,
            full_name=patient_name,
            email=patient_email,
            status="active",
        )
        db.add(patient)
        db.flush()
        patient_id = patient.id

        doctor_id_str = str(doctor.id)
        slot_id_str = str(slot.id)
        db.commit()

    try:
        client = TestClient(app)
        login_res = client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password, "rememberMe": False},
        )
        assert login_res.status_code == 200, login_res.text
        client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

        started_at = time.monotonic()
        res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_id_str,
                "bookingSource": "walk_in",
                "patientName": patient_name,
                "patientPhone": patient_phone,
            },
        )
        elapsed = time.monotonic() - started_at

        assert res.status_code == 201, res.text
        # Must return well before the 5-second simulated gateway stall.
        assert elapsed < 2.0, f"Manual token booking blocked for {elapsed:.2f}s waiting on notifications"

        body = res.json()
        token = body["token"]
        assert token["patientName"] == patient_name
        assert token["patientPhone"] == patient_phone
        assert token["tokenCode"]
        assert f"Token {token['tokenCode']} issued for {patient_name}." == body["message"]

        # Background worker has picked up the job and is blocked on the simulated gateway,
        # while the HTTP request has already returned.
        assert delivery_started.wait(timeout=2.0)
        assert delivered == []

        # Token and in-app clinic notification are already committed synchronously.
        with SessionLocal() as check_db:
            saved_booking = check_db.get(QueueBooking, uuid.UUID(token["id"]))
            assert saved_booking is not None
            assert saved_booking.token_code == token["tokenCode"]

            in_app = check_db.scalars(
                select(InAppNotification).where(
                    InAppNotification.clinic_id == clinic_id,
                    InAppNotification.event_type == "appointment_booked_manual",
                )
            ).all()
            assert len(in_app) == 1
            assert token["tokenCode"] in (in_app[0].message or "")

        # Release simulated slow gateways and wait for background delivery to finish.
        release_delivery.set()
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        delivered_keys = {(d["channel"], d["template_key"], d["recipient"]) for d in delivered}
        assert delivered_keys == {
            ("email", "appointment_booked_patient", patient_email),
            ("sms", "appointment_booked_patient", patient_phone),
            ("email", "appointment_booked_clinic", clinic_email),
            ("sms", "appointment_booked_clinic", clinic_phone),
        }

        # Verify all 4 deliveries are recorded in Communication Logs.
        with SessionLocal() as verify_db:
            logs = verify_db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key.in_(
                        ["appointment_booked_patient", "appointment_booked_clinic"]
                    ),
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    ),
                )
            ).all()
            assert len(logs) == 4
            assert {(log.channel, log.template_key, log.recipient) for log in logs} == delivered_keys
            assert all(log.status == "sent" for log in logs)
    finally:
        release_delivery.set()
        notification_jobs.wait_for_pending_notifications(timeout=5.0)
        with SessionLocal() as cleanup_db:
            if created_smtp:
                row = cleanup_db.get(CommunicationChannelSetting, "smtp")
                if row is not None:
                    cleanup_db.delete(row)
            elif prev_smtp is not None:
                row = cleanup_db.get(CommunicationChannelSetting, "smtp")
                if row is not None:
                    row.enabled = prev_smtp

            if created_sms:
                row = cleanup_db.get(CommunicationChannelSetting, "sms")
                if row is not None:
                    cleanup_db.delete(row)
            elif prev_sms is not None:
                row = cleanup_db.get(CommunicationChannelSetting, "sms")
                if row is not None:
                    row.enabled = prev_sms

            for (ch, key), orig in orig_tpl_states.items():
                tpl = cleanup_db.scalar(
                    select(CommunicationTemplate).where(
                        CommunicationTemplate.channel == ch,
                        CommunicationTemplate.template_key == key,
                    )
                )
                if tpl is not None:
                    tpl.is_active = orig

            cleanup_db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(
                        [patient_email, patient_phone, clinic_email, clinic_phone]
                    )
                )
            )
            if clinic_id is not None:
                cleanup_db.execute(
                    delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id)
                )
                c = cleanup_db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    cleanup_db.delete(c)
            if patient_id is not None:
                cleanup_db.execute(delete(PatientAccount).where(PatientAccount.id == patient_id))
            cleanup_db.commit()
