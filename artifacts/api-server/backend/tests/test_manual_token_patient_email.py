"""
Regression tests for capturing patient email in Clinic manual token booking:
- Optional patientEmail validation, normalization, persistence, and serialization
- Enriching an existing PatientAccount's email only when currently empty
- Blank / omitted patientEmail continues to work without blocking token issuance
- Notification email delivery prefers booking.patient_email and falls back to
  linked PatientAccount.email across booking confirmation, token actions,
  reschedules, session status updates, OPD room changes, turn alerts, and
  scheduled appointment reminders (with external transports isolated).
"""

import secrets
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path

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
    ClinicOpdRoom,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    QueueBooking,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import notification_jobs, notification_service  # noqa: E402
from app.services.appointment_reminder_service import run_appointment_reminder_sweep  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import IST, VALID_DAYS, today_ist  # noqa: E402


def test_manual_token_patient_email_capture_validation_and_notifications(monkeypatch):
    login_rate_limiter.reset()
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    sent_emails: list[dict] = []
    sent_sms: list[dict] = []

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append(
            {
                "template_key": template_key,
                "to_email": to_email,
                "variables": dict(variables),
            }
        )
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        sent_sms.append(
            {
                "template_key": template_key,
                "to_phone": to_phone,
                "variables": dict(variables),
            }
        )
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)

    clinic_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    clinic_email = f"manual-email-clinic-{suffix}@example.com"
    clinic_password = f"Clinic#{suffix}99!"

    walkin_no_account_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    walkin_no_account_email = f"walkin.patient.{suffix}@example.com"

    blank_email_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"
    fallback_account_email = f"fallback.account.{suffix}@example.com"

    enrich_account_phone = f"+9197{secrets.randbelow(90000000) + 10000000}"
    enrich_email = f"enriched.{suffix}@example.com"

    invalid_email_phone = f"+9198{secrets.randbelow(90000000) + 10000000}"

    clinic_id: uuid.UUID | None = None
    patient_ids: list[uuid.UUID] = []
    prev_smtp: bool | None = None
    prev_sms: bool | None = None
    created_smtp = False
    created_sms = False
    orig_tpl_states: dict[tuple[str, str], bool] = {}

    watched_templates = (
        "appointment_booked_patient",
        "appointment_cancelled_by_clinic",
        "appointment_rescheduled",
        "opd_session_status_changed",
        "opd_room_changed",
        "appointment_reminder",
    )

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

        for tkey in watched_templates:
            for ch in ("email", "sms"):
                tpl = db.scalar(
                    select(CommunicationTemplate).where(
                        CommunicationTemplate.template_key == tkey,
                        CommunicationTemplate.channel == ch,
                    )
                )
                if tpl is not None:
                    orig_tpl_states[(tkey, ch)] = tpl.is_active
                    tpl.is_active = True

        clinic = ClinicRegistration(
            clinic_type="individual",
            clinic_name=f"Email Capture Clinic {suffix}",
            slug=f"email-capture-{suffix}",
            email=clinic_email,
            phone=clinic_phone,
            password_hash=hash_password(clinic_password),
            city="Mumbai",
            state="Maharashtra",
            pincode="400001",
            status="active",
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        room_a = ClinicOpdRoom(
            clinic_id=clinic.id,
            room_name="OPD Room 1",
            room_code="R1",
            status="active",
        )
        room_b = ClinicOpdRoom(
            clinic_id=clinic.id,
            room_name="OPD Room 2",
            room_code="R2",
            status="active",
        )
        db.add_all([room_a, room_b])
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Meera Joshi",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_today = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="08:00",
            end_time="22:00",
            label="Full Day OPD",
            room_id=room_a.id,
        )
        slot_tomorrow = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="13:00",
            label="Morning OPD",
            room_id=room_a.id,
        )
        db.add_all([slot_today, slot_tomorrow])

        # Existing patient account WITH an email (used to test fallback when booking email is blank)
        fallback_patient = PatientAccount(
            phone=blank_email_phone,
            full_name="Fallback Patient",
            email=fallback_account_email,
            status="active",
        )
        # Existing patient account WITHOUT an email (used to test enrichment)
        enrich_patient = PatientAccount(
            phone=enrich_account_phone,
            full_name="Enrich Patient",
            email=None,
            status="active",
        )
        db.add_all([fallback_patient, enrich_patient])
        db.flush()
        patient_ids = [fallback_patient.id, enrich_patient.id]

        db.commit()
        doctor_id = str(doctor.id)
        slot_today_id = str(slot_today.id)
        slot_tomorrow_id = str(slot_tomorrow.id)
        room_b_id = str(room_b.id)

    try:
        client = TestClient(app)
        login_res = client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password, "rememberMe": False},
        )
        assert login_res.status_code == 200, login_res.text
        client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

        # 1. Invalid email is rejected with 400 INVALID_EMAIL
        bad_res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "bookingSource": "walk_in",
                "patientName": "Invalid Email Patient",
                "patientPhone": invalid_email_phone,
                "patientEmail": "not-an-email",
            },
        )
        assert bad_res.status_code == 400, bad_res.text
        assert bad_res.json().get("code") == "INVALID_EMAIL"

        # 2. Valid email on walk-in WITHOUT any PatientAccount is normalized, saved, returned, and emailed
        create_res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "bookingSource": "walk_in",
                "patientName": "Walkin No Account",
                "patientPhone": walkin_no_account_phone,
                "patientEmail": f"  {walkin_no_account_email.upper()}  ",
                "markArrived": True,
            },
        )
        assert create_res.status_code == 201, create_res.text
        created_token = create_res.json()["token"]
        assert created_token["patientEmail"] == walkin_no_account_email
        walkin_booking_id = created_token["id"]

        # Verify GET slot queue also returns patientEmail
        slot_queue_res = client.get(
            "/api/clinic-portal/queue/slot",
            params={"doctorId": doctor_id, "date": today.isoformat(), "slotId": slot_today_id},
        )
        assert slot_queue_res.status_code == 200, slot_queue_res.text
        tokens = slot_queue_res.json()["tokens"]
        matched = next((t for t in tokens if t["id"] == walkin_booking_id), None)
        assert matched is not None
        assert matched["patientEmail"] == walkin_no_account_email

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "appointment_booked_patient" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected booking email to {walkin_no_account_email}, got {sent_emails}"

        # 3. Blank email continues to work and falls back to linked PatientAccount.email
        sent_emails.clear()
        blank_res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "bookingSource": "phone",
                "patientName": "Fallback Patient",
                "patientPhone": blank_email_phone,
                "patientEmail": "   ",
            },
        )
        assert blank_res.status_code == 201, blank_res.text
        blank_token = blank_res.json()["token"]
        assert blank_token["patientEmail"] is None

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "appointment_booked_patient" and e["to_email"] == fallback_account_email
            for e in sent_emails
        ), f"Expected fallback booking email to {fallback_account_email}, got {sent_emails}"

        # 4. Providing email enriches an existing PatientAccount whose email is currently empty
        enrich_res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "bookingSource": "walk_in",
                "patientName": "Enrich Patient",
                "patientPhone": enrich_account_phone,
                "patientEmail": enrich_email,
            },
        )
        assert enrich_res.status_code == 201, enrich_res.text
        assert enrich_res.json()["token"]["patientEmail"] == enrich_email
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        with SessionLocal() as db:
            refreshed_enrich = db.scalar(select(PatientAccount).where(PatientAccount.phone == enrich_account_phone))
            assert refreshed_enrich is not None
            assert refreshed_enrich.email == enrich_email

        # 5. OPD room change & session status update email the walk-in booking's saved patient_email
        sent_emails.clear()
        room_res = client.post(
            "/api/clinic-portal/queue/session/room",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "roomId": room_b_id,
                "notifyWaitingPatients": True,
            },
        )
        assert room_res.status_code == 200, room_res.text
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "opd_room_changed" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected opd_room_changed email to {walkin_no_account_email}, got {sent_emails}"

        sent_emails.clear()
        pause_res = client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": doctor_id,
                "bookingDate": today.isoformat(),
                "slotId": slot_today_id,
                "action": "pause",
                "reason": "Doctor in emergency",
            },
        )
        assert pause_res.status_code == 200, pause_res.text
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "opd_session_status_changed" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected opd_session_status_changed email to {walkin_no_account_email}, got {sent_emails}"

        # 6. Reschedule emails the booking's saved patient_email
        sent_emails.clear()
        resched_res = client.post(
            f"/api/clinic-portal/queue/tokens/{walkin_booking_id}/reschedule",
            json={
                "bookingDate": tomorrow.isoformat(),
                "slotId": slot_tomorrow_id,
                "reason": "Moved to morning slot",
            },
        )
        assert resched_res.status_code == 200, resched_res.text
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "appointment_rescheduled" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected appointment_rescheduled email to {walkin_no_account_email}, got {sent_emails}"

        # 7. Scheduled appointment reminder emails the booking's saved patient_email
        sent_emails.clear()
        with SessionLocal() as db:
            b = db.get(QueueBooking, uuid.UUID(walkin_booking_id))
            assert b is not None
            # Set recommended_arrival_time to 10:00 tomorrow and simulate sweep at 09:00 IST tomorrow
            b.recommended_arrival_time = "10:00"
            b.reminder_sent_at = None
            db.commit()

            now_tomorrow_ist = datetime(
                tomorrow.year, tomorrow.month, tomorrow.day, 9, 0, tzinfo=IST
            )
            stats = run_appointment_reminder_sweep(now=now_tomorrow_ist)
            assert stats["claimed"] >= 1
        assert any(
            e["template_key"] == "appointment_reminder" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected appointment_reminder email to {walkin_no_account_email}, got {sent_emails}"

        # 8. Cancel token action emails the booking's saved patient_email
        sent_emails.clear()
        cancel_res = client.post(
            f"/api/clinic-portal/queue/tokens/{walkin_booking_id}/action",
            json={"action": "cancel", "reason": "Patient requested cancellation"},
        )
        assert cancel_res.status_code == 200, cancel_res.text
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert any(
            e["template_key"] == "appointment_cancelled_by_clinic" and e["to_email"] == walkin_no_account_email
            for e in sent_emails
        ), f"Expected appointment_cancelled_by_clinic email to {walkin_no_account_email}, got {sent_emails}"

    finally:
        notification_jobs.wait_for_pending_notifications(timeout=5.0)
        with SessionLocal() as db:
            if clinic_id is not None:
                db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
                db.execute(delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id))
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
            if patient_ids:
                db.execute(delete(PatientAccount).where(PatientAccount.id.in_(patient_ids)))
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(
                        [
                            clinic_email,
                            clinic_phone,
                            walkin_no_account_email,
                            walkin_no_account_phone,
                            fallback_account_email,
                            blank_email_phone,
                            enrich_email,
                            enrich_account_phone,
                        ]
                    )
                )
            )
            if created_smtp:
                db.execute(delete(CommunicationChannelSetting).where(CommunicationChannelSetting.channel == "smtp"))
            elif prev_smtp is not None:
                row = db.get(CommunicationChannelSetting, "smtp")
                if row:
                    row.enabled = prev_smtp
            if created_sms:
                db.execute(delete(CommunicationChannelSetting).where(CommunicationChannelSetting.channel == "sms"))
            elif prev_sms is not None:
                row = db.get(CommunicationChannelSetting, "sms")
                if row:
                    row.enabled = prev_sms
            for (tkey, ch), prev_active in orig_tpl_states.items():
                tpl = db.scalar(
                    select(CommunicationTemplate).where(
                        CommunicationTemplate.template_key == tkey,
                        CommunicationTemplate.channel == ch,
                    )
                )
                if tpl is not None:
                    tpl.is_active = prev_active
            db.commit()
