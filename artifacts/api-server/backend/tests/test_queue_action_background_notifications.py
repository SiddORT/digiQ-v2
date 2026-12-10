"""
Regression tests for Task #315:
- Queue token actions (start_consultation, complete, missed [1st & 2nd miss],
  late_insert, cancel) return promptly even when SMTP and KIT SMS gateways are
  slow, blocked, or unreachable.
- Booking state transitions and synchronous in-app clinic notifications are
  committed before the HTTP response returns.
- Patient email & SMS template notifications dispatch asynchronously in the
  background worker via notification_jobs and are recorded in Communication Logs
  once drained.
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
    utcnow,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import notification_jobs, notification_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

QUEUE_ACTION_TEMPLATES = (
    ("sms", "token_called"),
    ("email", "consultation_completed"),
    ("sms", "consultation_completed"),
    ("email", "token_missed"),
    ("sms", "token_missed"),
    ("sms", "token_late_inserted"),
    ("email", "appointment_cancelled_by_clinic"),
    ("sms", "appointment_cancelled_by_clinic"),
)

QUEUE_ACTION_TEMPLATE_KEYS = {key for _, key in QUEUE_ACTION_TEMPLATES}


def _create_booking(
    db,
    *,
    clinic_id: uuid.UUID,
    doctor_id: uuid.UUID,
    slot_id: uuid.UUID,
    patient_id: uuid.UUID,
    patient_name: str,
    patient_phone: str,
    booking_date,
    token_number: int,
    status: str = "booked",
) -> QueueBooking:
    booking = QueueBooking(
        clinic_id=clinic_id,
        doctor_id=doctor_id,
        slot_id=slot_id,
        patient_id=patient_id,
        patient_name=patient_name,
        patient_phone=patient_phone,
        booking_date=booking_date,
        slot_start_time="09:00",
        slot_end_time="13:00",
        slot_label="Morning OPD",
        token_number=token_number,
        token_code=f"T-{token_number:02d}",
        queue_position=token_number,
        avg_consultation_minutes=15,
        tentative_time="09:00",
        recommended_arrival_time="08:50",
        status=status,
        checked_in_at=utcnow() if status == "checked_in" else None,
    )
    db.add(booking)
    db.flush()
    return booking


def test_queue_actions_dispatch_notifications_in_background_without_blocking(monkeypatch):
    login_rate_limiter.reset()
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    delivery_started = Event()
    release_delivery = Event()
    delivered: list[dict] = []

    def slow_send_email(db, *, template_key: str, to_email: str, variables: dict):
        if template_key in QUEUE_ACTION_TEMPLATE_KEYS:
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
        if template_key in QUEUE_ACTION_TEMPLATE_KEYS:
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
    clinic_email = f"queue-action-async-clinic-{suffix}@example.com"
    clinic_password = f"Clinic#{suffix}99!"

    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"queue-action-async-patient-{suffix}@example.com"
    patient_name = f"Queue Patient {suffix}"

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

        for ch, key in QUEUE_ACTION_TEMPLATES:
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
            clinic_name=f"Queue Async Clinic {suffix}",
            slug=f"queue-async-{suffix}",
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
            full_name=f"Dr. Meera Nair {suffix}",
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

        b_consult = _create_booking(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            patient_id=patient.id,
            patient_name=patient_name,
            patient_phone=patient_phone,
            booking_date=today,
            token_number=1,
            status="checked_in",
        )
        b_miss = _create_booking(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            patient_id=patient.id,
            patient_name=patient_name,
            patient_phone=patient_phone,
            booking_date=today,
            token_number=2,
        )
        b_late = _create_booking(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            patient_id=patient.id,
            patient_name=patient_name,
            patient_phone=patient_phone,
            booking_date=today,
            token_number=3,
        )
        b_cancel = _create_booking(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            patient_id=patient.id,
            patient_name=patient_name,
            patient_phone=patient_phone,
            booking_date=today,
            token_number=4,
        )

        consult_id = str(b_consult.id)
        miss_id = str(b_miss.id)
        late_id = str(b_late.id)
        cancel_id = str(b_cancel.id)
        # Seed an already-started active queue session for the slot
        from app.models import QueueSession
        from datetime import datetime, timezone
        db.add(
            QueueSession(
                clinic_id=clinic.id,
                doctor_id=doctor.id,
                slot_id=slot.id,
                queue_date=today,
                slot_start_time=slot.start_time,
                slot_end_time=slot.end_time,
                slot_label=slot.label,
                status="active",
                started_at=datetime.now(timezone.utc),
            )
        )
        db.commit()

    try:
        client = TestClient(app)
        login_res = client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password, "rememberMe": False},
        )
        assert login_res.status_code == 200, login_res.text
        client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

        def run_non_blocking_action(
            booking_id: str,
            payload: dict,
            *,
            expected_status: str,
            expected_deliveries: set[tuple[str, str, str]],
        ) -> dict:
            delivery_started.clear()
            release_delivery.clear()
            delivered.clear()

            started_at = time.monotonic()
            res = client.post(
                f"/api/clinic-portal/queue/tokens/{booking_id}/action",
                json=payload,
            )
            elapsed = time.monotonic() - started_at

            assert res.status_code == 200, res.text
            assert elapsed < 2.0, f"Action {payload['action']} blocked for {elapsed:.2f}s"

            body = res.json()
            assert body["token"]["status"] == expected_status

            # Background worker picked up the notification and is blocked on simulated gateway,
            # while the HTTP request already returned and DB state is already committed.
            assert delivery_started.wait(timeout=2.0), f"Background delivery did not start for {payload['action']}"
            assert delivered == []

            with SessionLocal() as check_db:
                saved = check_db.get(QueueBooking, uuid.UUID(booking_id))
                assert saved is not None
                assert saved.status == expected_status

            # Release gateway and drain pending background notifications.
            release_delivery.set()
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

            actual_deliveries = {(d["channel"], d["template_key"], d["recipient"]) for d in delivered}
            assert actual_deliveries == expected_deliveries
            return body

        # 1. start_consultation -> token_called (SMS only)
        run_non_blocking_action(
            consult_id,
            {"action": "start_consultation"},
            expected_status="in_consultation",
            expected_deliveries={("sms", "token_called", patient_phone)},
        )

        # 2. complete -> consultation_completed (Email + SMS)
        run_non_blocking_action(
            consult_id,
            {"action": "complete"},
            expected_status="completed",
            expected_deliveries={
                ("email", "consultation_completed", patient_email),
                ("sms", "consultation_completed", patient_phone),
            },
        )

        # 3. missed (1st miss) -> token_missed (Email + SMS)
        run_non_blocking_action(
            miss_id,
            {"action": "missed"},
            expected_status="missed",
            expected_deliveries={
                ("email", "token_missed", patient_email),
                ("sms", "token_missed", patient_phone),
            },
        )

        # 4. missed (2nd miss -> auto-cancel) -> appointment_cancelled_by_clinic (Email + SMS)
        run_non_blocking_action(
            miss_id,
            {"action": "missed"},
            expected_status="cancelled",
            expected_deliveries={
                ("email", "appointment_cancelled_by_clinic", patient_email),
                ("sms", "appointment_cancelled_by_clinic", patient_phone),
            },
        )

        # 5. late_insert -> token_late_inserted (SMS only)
        run_non_blocking_action(
            late_id,
            {"action": "late_insert", "targetPosition": 1},
            expected_status="checked_in",
            expected_deliveries={("sms", "token_late_inserted", patient_phone)},
        )

        # 6. cancel -> appointment_cancelled_by_clinic (Email + SMS)
        run_non_blocking_action(
            cancel_id,
            {"action": "cancel", "reason": "Doctor unavailable"},
            expected_status="cancelled",
            expected_deliveries={
                ("email", "appointment_cancelled_by_clinic", patient_email),
                ("sms", "appointment_cancelled_by_clinic", patient_phone),
            },
        )

        # Verify all 10 background deliveries across the 6 actions were logged in Communication Logs.
        with SessionLocal() as verify_db:
            logs = verify_db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key.in_(list(QUEUE_ACTION_TEMPLATE_KEYS)),
                    CommunicationLog.recipient.in_([patient_email, patient_phone]),
                )
            ).all()
            assert len(logs) == 10
            assert all(log.status == "sent" for log in logs)
            counts: dict[tuple[str, str], int] = {}
            for log in logs:
                k = (log.channel, log.template_key)
                counts[k] = counts.get(k, 0) + 1
            assert counts == {
                ("sms", "token_called"): 1,
                ("email", "consultation_completed"): 1,
                ("sms", "consultation_completed"): 1,
                ("email", "token_missed"): 1,
                ("sms", "token_missed"): 1,
                ("sms", "token_late_inserted"): 1,
                ("email", "appointment_cancelled_by_clinic"): 2,
                ("sms", "appointment_cancelled_by_clinic"): 2,
            }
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
                    CommunicationLog.recipient.in_([patient_email, patient_phone])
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


def test_queue_action_succeeds_promptly_when_gateways_are_unreachable(monkeypatch):
    login_rate_limiter.reset()
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    def failing_send_email(db, *, template_key: str, to_email: str, variables: dict):
        return DeliveryResult(attempted=True, sent=False, error="SMTP gateway unreachable")

    def failing_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        return DeliveryResult(attempted=True, sent=False, error="SMS gateway unreachable")

    monkeypatch.setattr(notification_service, "send_template_email", failing_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", failing_send_sms)

    clinic_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    clinic_email = f"queue-action-fail-clinic-{suffix}@example.com"
    clinic_password = f"Clinic#{suffix}99!"

    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    patient_email = f"queue-action-fail-patient-{suffix}@example.com"
    patient_name = f"Unreachable Gateway Patient {suffix}"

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

        for ch, key in (("email", "appointment_cancelled_by_clinic"), ("sms", "appointment_cancelled_by_clinic")):
            tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == ch,
                    CommunicationTemplate.template_key == key,
                )
            )
            assert tpl is not None
            orig_tpl_states[(ch, key)] = tpl.is_active
            tpl.is_active = True

        clinic = ClinicRegistration(
            clinic_name=f"Queue Fail Clinic {suffix}",
            slug=f"queue-fail-{suffix}",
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
            full_name=f"Dr. Arun Verma {suffix}",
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

        booking = _create_booking(
            db,
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            patient_id=patient.id,
            patient_name=patient_name,
            patient_phone=patient_phone,
            booking_date=today,
            token_number=1,
        )
        booking_id = str(booking.id)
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
            f"/api/clinic-portal/queue/tokens/{booking_id}/action",
            json={"action": "cancel", "reason": "Clinic emergency"},
        )
        elapsed = time.monotonic() - started_at

        assert res.status_code == 200, res.text
        assert elapsed < 2.0
        assert res.json()["token"]["status"] == "cancelled"

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        with SessionLocal() as verify_db:
            logs = verify_db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == "appointment_cancelled_by_clinic",
                    CommunicationLog.recipient.in_([patient_email, patient_phone]),
                )
            ).all()
            assert len(logs) == 2
            assert {log.channel for log in logs} == {"email", "sms"}
            assert all(log.status == "failed" for log in logs)
    finally:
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
                    CommunicationLog.recipient.in_([patient_email, patient_phone])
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
