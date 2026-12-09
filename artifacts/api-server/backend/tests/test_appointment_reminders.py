"""
Tests for Task #97: Scheduled appointment reminders via SMS and Email.
- Both Email and SMS `appointment_reminder` templates unlocked and toggleable
- Due-window selection (booked/checked_in inside lead window; excludes far-future, past, cancelled)
- SMS + Email dispatch with full template variables and Communication Logs recording
- Idempotency (no duplicate sends on repeated sweeps)
- Reset of `reminder_sent_at` on reschedule so rescheduled bookings receive a new reminder
- Clean skip without stamping when reminder templates are inactive
- Background scheduler guard during test runs
"""

import secrets
import sys
from datetime import date, datetime, time, timedelta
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
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    PatientAccount,
    QueueBooking,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.appointment_reminder_service import (  # noqa: E402
    REMINDER_TEMPLATE_KEY,
    process_due_appointment_reminders,
    should_run_reminder_scheduler,
)
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import IST  # noqa: E402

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


from app.models import AdminUser  # noqa: E402


def _isolate_transports(monkeypatch):
    sent_emails: list[dict] = []
    sent_sms: list[dict] = []

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        sent_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)
    return sent_emails, sent_sms


def _save_and_enable_reminder_state(db):
    ensure_default_templates(db)
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    sms_row = db.get(CommunicationChannelSetting, "sms")
    prev = {
        "smtp_enabled": smtp_row.enabled if smtp_row else None,
        "sms_enabled": sms_row.enabled if sms_row else None,
    }
    if smtp_row is None:
        smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}", secret_json="{}")
        db.add(smtp_row)
    else:
        smtp_row.enabled = True
    if sms_row is None:
        sms_row = CommunicationChannelSetting(channel="sms", enabled=True, config_json="{}", secret_json="{}")
        db.add(sms_row)
    else:
        sms_row.enabled = True

    email_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "email",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    sms_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "sms",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    assert email_tpl is not None and sms_tpl is not None
    prev["email_active"] = email_tpl.is_active
    prev["sms_active"] = sms_tpl.is_active
    email_tpl.is_active = True
    sms_tpl.is_active = True
    db.commit()
    return prev


def _restore_reminder_state(db, prev: dict):
    if prev["smtp_enabled"] is not None:
        row = db.get(CommunicationChannelSetting, "smtp")
        if row:
            row.enabled = prev["smtp_enabled"]
    if prev["sms_enabled"] is not None:
        row = db.get(CommunicationChannelSetting, "sms")
        if row:
            row.enabled = prev["sms_enabled"]
    email_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "email",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    sms_tpl = db.scalar(
        select(CommunicationTemplate).where(
            CommunicationTemplate.channel == "sms",
            CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
        )
    )
    if email_tpl is not None:
        email_tpl.is_active = prev["email_active"]
    if sms_tpl is not None:
        sms_tpl.is_active = prev["sms_active"]
    db.commit()


def test_scheduler_guard_disables_loop_in_pytest():
    assert should_run_reminder_scheduler() is False


def test_appointment_reminder_templates_unlocked_and_toggleable(superadmin_client):
    for channel in ("email", "sms"):
        res = superadmin_client.get(f"/api/communication-templates?channel={channel}")
        assert res.status_code == 200, res.text
        target = next(
            item for item in res.json()["items"] if item["templateKey"] == REMINDER_TEMPLATE_KEY
        )
        assert target["eventAvailable"] is True
        assert target["eventUnavailableReason"] is None

        original_active = target["isActive"]
        try:
            for desired in (False, True):
                toggle = superadmin_client.patch(
                    f"/api/communication-templates/{target['id']}/status",
                    json={"isActive": desired},
                )
                assert toggle.status_code == 200, toggle.text
                assert toggle.json()["template"]["isActive"] is desired
        finally:
            superadmin_client.patch(
                f"/api/communication-templates/{target['id']}/status",
                json={"isActive": original_active},
            )


def test_reminder_sweep_due_window_dispatch_idempotency_and_logs(monkeypatch):
    sent_emails, sent_sms = _isolate_transports(monkeypatch)
    suffix = secrets.token_hex(4)
    patient_email = f"reminder-patient-{suffix}@example.com"
    patient_phone = f"+9197{secrets.randbelow(90000000) + 10000000}"
    guest_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"

    # Use a fixed future date far enough from real bookings so only our test bookings match
    target_date = date(2030, 6, 15)
    now_ist = datetime.combine(target_date, time(9, 30), tzinfo=IST)

    clinic_id = None
    patient_id = None
    prev_state = None

    with SessionLocal() as db:
        prev_state = _save_and_enable_reminder_state(db)
        clinic = ClinicRegistration(
            clinic_name=f"Reminder Clinic {suffix}",
            slug=f"reminder-clinic-{suffix}",
            clinic_type="individual",
            phone=f"+9195{secrets.randbelow(90000000) + 10000000}",
            email=f"clinic-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560038",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Meera Nair",
            specialization="Cardiology",
            status="active",
        )
        db.add(doctor)
        db.flush()

        patient = PatientAccount(
            full_name="Aarav Sharma",
            phone=patient_phone,
            email=patient_email,
            status="active",
        )
        db.add(patient)
        db.flush()
        patient_id = patient.id

        # 1. Due in 30 min (10:00), booked, has email + phone -> both email & SMS
        due_booked = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            booking_date=target_date,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Aarav Sharma",
            patient_phone=patient_phone,
            tentative_time="10:00",
            recommended_arrival_time="09:45",
            status="booked",
        )
        # 2. Due in 45 min (10:15), checked_in, guest with phone only -> SMS only
        due_checked_in = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            booking_date=target_date,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=2,
            token_code="T-02",
            queue_position=2,
            patient_name="Guest Patient",
            patient_phone=guest_phone,
            tentative_time="10:15",
            recommended_arrival_time="10:00",
            status="checked_in",
        )
        # 3. Far future (14:00, 4.5h away) -> outside 60m lead window
        far_future = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            booking_date=target_date,
            slot_start_time="14:00",
            slot_end_time="16:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Aarav Sharma",
            patient_phone=patient_phone,
            tentative_time="14:00",
            recommended_arrival_time="13:45",
            status="booked",
        )
        # 4. Cancelled inside window (09:50) -> ineligible status
        cancelled_booking = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            booking_date=target_date,
            slot_start_time="09:50",
            slot_end_time="11:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Aarav Sharma",
            patient_phone=patient_phone,
            tentative_time="09:50",
            recommended_arrival_time="09:35",
            status="cancelled",
        )
        # 5. Past booking (09:15, 15m ago) -> already started
        past_booking = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            booking_date=target_date,
            slot_start_time="09:00",
            slot_end_time="10:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Aarav Sharma",
            patient_phone=patient_phone,
            tentative_time="09:15",
            recommended_arrival_time="09:00",
            status="booked",
        )
        db.add_all([due_booked, due_checked_in, far_future, cancelled_booking, past_booking])
        db.commit()

        due_booked_id = due_booked.id
        due_checked_in_id = due_checked_in.id
        far_future_id = far_future.id
        cancelled_id = cancelled_booking.id
        past_id = past_booking.id

    try:
        with SessionLocal() as db:
            stats = process_due_appointment_reminders(db, now=now_ist, lead_minutes=60)
            assert stats["claimed"] == 2
            assert stats["email_sent"] == 1
            assert stats["sms_sent"] == 2

            assert len(sent_emails) == 1
            assert sent_emails[0]["template_key"] == REMINDER_TEMPLATE_KEY
            assert sent_emails[0]["to_email"] == patient_email
            email_vars = sent_emails[0]["variables"]
            assert email_vars["patient_name"] == "Aarav Sharma"
            assert email_vars["token_code"] == "T-01"
            assert email_vars["doctor_name"] == "Dr. Meera Nair"
            assert email_vars["clinic_name"] == f"Reminder Clinic {suffix}"
            assert email_vars["booking_date"] == target_date.isoformat()
            assert email_vars["slot_time"] == "10:00 AM – 12:00 PM"
            assert email_vars["arrival_time"] == "9:45 AM"
            assert email_vars["portal_url"].endswith("/my-tokens")

            assert len(sent_sms) == 2
            assert {item["to_phone"] for item in sent_sms} == {patient_phone, guest_phone}

            # Verify reminder_sent_at stamped only on due active bookings
            assert db.get(QueueBooking, due_booked_id).reminder_sent_at is not None
            assert db.get(QueueBooking, due_checked_in_id).reminder_sent_at is not None
            assert db.get(QueueBooking, far_future_id).reminder_sent_at is None
            assert db.get(QueueBooking, cancelled_id).reminder_sent_at is None
            assert db.get(QueueBooking, past_id).reminder_sent_at is None

            # Verify Communication Logs recorded all 3 deliveries
            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == REMINDER_TEMPLATE_KEY,
                    CommunicationLog.recipient.in_([patient_email, patient_phone, guest_phone]),
                )
            ).all()
            assert len(logs) == 3
            assert all(log.status == "sent" for log in logs)

            # Second sweep at the same time must be idempotent (0 duplicates)
            sent_emails.clear()
            sent_sms.clear()
            stats2 = process_due_appointment_reminders(db, now=now_ist, lead_minutes=60)
            assert stats2["claimed"] == 0
            assert len(sent_emails) == 0
            assert len(sent_sms) == 0
    finally:
        with SessionLocal() as db:
            if prev_state is not None:
                _restore_reminder_state(db, prev_state)
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_([patient_email, patient_phone, guest_phone])
                )
            )
            if clinic_id is not None:
                c = db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    db.delete(c)
            if patient_id is not None:
                p = db.get(PatientAccount, patient_id)
                if p is not None:
                    db.delete(p)
            db.commit()


def test_reschedule_resets_reminder_state_and_allows_new_reminder(monkeypatch):
    sent_emails, sent_sms = _isolate_transports(monkeypatch)
    # Prevent background thread enqueue from running external notifications during reschedule
    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", lambda batch: True)

    suffix = secrets.token_hex(4)
    patient_email = f"resched-patient-{suffix}@example.com"
    patient_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"

    old_date = date(2030, 7, 10)  # Wednesday
    new_date = date(2030, 7, 11)  # Thursday
    clinic_id = None
    patient_id = None
    prev_state = None

    with SessionLocal() as db:
        prev_state = _save_and_enable_reminder_state(db)
        clinic = ClinicRegistration(
            clinic_name=f"Resched Clinic {suffix}",
            slug=f"resched-clinic-{suffix}",
            clinic_type="individual",
            phone=f"+9193{secrets.randbelow(90000000) + 10000000}",
            email=f"resched-clinic-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560038",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Vikram Rao",
            specialization="Orthopedics",
            status="active",
        )
        db.add(doctor)
        db.flush()
        doctor_id = doctor.id

        new_slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=clinic_queue_service.VALID_DAYS[new_date.weekday()],
            start_time="15:00",
            end_time="17:00",
            label="Afternoon",
        )
        db.add(new_slot)
        db.flush()
        new_slot_id = new_slot.id

        patient = PatientAccount(
            full_name="Priya Menon",
            phone=patient_phone,
            email=patient_email,
            status="active",
        )
        db.add(patient)
        db.flush()
        patient_id = patient.id

        booking = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            booking_date=old_date,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Priya Menon",
            patient_phone=patient_phone,
            tentative_time="10:00",
            recommended_arrival_time="09:45",
            status="booked",
            reminder_sent_at=datetime.combine(old_date, time(9, 30), tzinfo=IST),
        )
        db.add(booking)
        db.commit()
        booking_id = booking.id

    try:
        with SessionLocal() as db:
            clinic_obj = db.get(ClinicRegistration, clinic_id)
            clinic_queue_service.reschedule_queue_token(
                db,
                clinic=clinic_obj,
                scoped_branch=None,
                booking_id=str(booking_id),
                booking_date_raw=new_date.isoformat(),
                slot_id_raw=str(new_slot_id),
                reason="Patient requested afternoon slot",
            )
            refreshed = db.get(QueueBooking, booking_id)
            assert refreshed is not None
            assert refreshed.booking_date == new_date
            assert refreshed.reminder_sent_at is None

            # Sweep 30 minutes before the new slot -> reminder sent for new time
            new_now_ist = datetime.combine(new_date, time(14, 30), tzinfo=IST)
            stats = process_due_appointment_reminders(db, now=new_now_ist, lead_minutes=60)
            assert stats["claimed"] == 1
            assert stats["email_sent"] == 1
            assert stats["sms_sent"] == 1
            assert len(sent_emails) == 1
            assert sent_emails[0]["variables"]["booking_date"] == new_date.isoformat()
            assert len(sent_sms) == 1

            db.refresh(refreshed)
            assert refreshed.reminder_sent_at is not None
    finally:
        with SessionLocal() as db:
            if prev_state is not None:
                _restore_reminder_state(db, prev_state)
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_([patient_email, patient_phone])
                )
            )
            if clinic_id is not None:
                c = db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    db.delete(c)
            if patient_id is not None:
                p = db.get(PatientAccount, patient_id)
                if p is not None:
                    db.delete(p)
            db.commit()


def test_reminder_sweep_skips_cleanly_when_templates_inactive(monkeypatch):
    sent_emails, sent_sms = _isolate_transports(monkeypatch)
    suffix = secrets.token_hex(4)
    patient_phone = f"+9192{secrets.randbelow(90000000) + 10000000}"
    target_date = date(2030, 8, 20)
    now_ist = datetime.combine(target_date, time(9, 30), tzinfo=IST)

    clinic_id = None
    prev_state = None

    with SessionLocal() as db:
        prev_state = _save_and_enable_reminder_state(db)
        # Turn both reminder templates inactive
        for ch in ("email", "sms"):
            tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == ch,
                    CommunicationTemplate.template_key == REMINDER_TEMPLATE_KEY,
                )
            )
            assert tpl is not None
            tpl.is_active = False
        clinic = ClinicRegistration(
            clinic_name=f"Inactive Tpl Clinic {suffix}",
            slug=f"inactive-tpl-clinic-{suffix}",
            clinic_type="individual",
            phone=f"+9191{secrets.randbelow(90000000) + 10000000}",
            email=f"inactive-tpl-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560038",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Kavita Iyer",
            specialization="General Medicine",
            status="active",
        )
        db.add(doctor)
        db.flush()

        booking = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            booking_date=target_date,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=1,
            token_code="T-01",
            queue_position=1,
            patient_name="Guest Inactive",
            patient_phone=patient_phone,
            tentative_time="10:00",
            recommended_arrival_time="09:45",
            status="booked",
        )
        db.add(booking)
        db.commit()
        booking_id = booking.id

    try:
        with SessionLocal() as db:
            stats = process_due_appointment_reminders(db, now=now_ist, lead_minutes=60)
            assert stats["claimed"] == 0
            assert len(sent_emails) == 0
            assert len(sent_sms) == 0
            assert db.get(QueueBooking, booking_id).reminder_sent_at is None
    finally:
        with SessionLocal() as db:
            if prev_state is not None:
                _restore_reminder_state(db, prev_state)
            if clinic_id is not None:
                c = db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    db.delete(c)
            db.commit()
