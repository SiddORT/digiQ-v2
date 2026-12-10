"""
Tests for Task #141:
- Live queue timing & delay/on-time/early/paused/not_started/in_consultation calculation
- Consistent waiting-ahead count and OPD cabin/room exposure on patient bookings
- Automatic 3-ahead, 2-ahead, and next-in-line SMS + Email turn alerts with cabin/room
- Per-booking per-slot milestone deduplication, CommunicationLog recording, and reschedule reset
- Unlocked queue_turn_approaching & queue_turn_next template catalog and status toggling
"""

import secrets
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from threading import Event
from types import SimpleNamespace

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
    ClinicOpdRoom,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    PatientAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_jobs, notification_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.patient_booking_service import (  # noqa: E402
    IST,
    VALID_DAYS,
    compute_live_queue_metrics,
    list_patient_bookings,
    today_ist,
)

SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


def _make_fake_booking(
    *,
    token_number: int,
    queue_position: int,
    status: str = "booked",
    booking_date=None,
    slot_start_time: str = "10:00",
    slot_end_time: str = "12:00",
    tentative_time: str = "10:15",
    avg_consultation_minutes: int = 15,
    consultation_started_at=None,
):
    return SimpleNamespace(
        id=uuid.uuid4(),
        token_number=token_number,
        token_code=f"T-{token_number:02d}",
        queue_position=queue_position,
        status=status,
        booking_date=booking_date or today_ist(),
        slot_start_time=slot_start_time,
        slot_end_time=slot_end_time,
        tentative_time=tentative_time,
        avg_consultation_minutes=avg_consultation_minutes,
        consultation_started_at=consultation_started_at,
        called_at=consultation_started_at,
    )


def test_compute_live_queue_metrics_on_time_delayed_early_paused_not_started():
    today = today_ist()

    # 1. Not started yet (before slot start, no one seen)
    b1 = _make_fake_booking(token_number=1, queue_position=1, tentative_time="10:00", booking_date=today)
    b2 = _make_fake_booking(token_number=2, queue_position=2, tentative_time="10:15", booking_date=today)
    before_start = datetime(today.year, today.month, today.day, 9, 40, tzinfo=IST)
    m_not_started = compute_live_queue_metrics(b2, slot_peers=[b1, b2], now_dt=before_start)
    assert m_not_started["scheduleStatus"] == "not_started"
    assert m_not_started["patientsAhead"] == 1
    assert m_not_started["currentlyServingToken"] is None
    assert m_not_started["delayMinutes"] == 0

    # 2. On time: T-01 started at 10:00, now is 10:00 -> T-02 (0 waiting ahead) ETA 10:15 vs tentative 10:15
    at_1000 = datetime(today.year, today.month, today.day, 10, 0, tzinfo=IST)
    b1_serving = _make_fake_booking(
        token_number=1,
        queue_position=1,
        status="in_consultation",
        tentative_time="10:00",
        booking_date=today,
        consultation_started_at=at_1000,
    )
    m_on_time = compute_live_queue_metrics(b2, slot_peers=[b1_serving, b2], now_dt=at_1000)
    assert m_on_time["scheduleStatus"] == "on_time"
    assert m_on_time["scheduleStatusLabel"] == "On Time"
    assert m_on_time["patientsAhead"] == 0
    assert m_on_time["currentlyServingToken"] == "T-01"
    assert m_on_time["liveEstimatedTime"] == "10:15"
    assert m_on_time["estimatedWaitMinutes"] == 15

    # 3. Delayed: T-01 started late at 10:20, now is 10:20 -> T-02 ETA 10:35 vs tentative 10:15 (+20m)
    at_1020 = datetime(today.year, today.month, today.day, 10, 20, tzinfo=IST)
    b1_late = _make_fake_booking(
        token_number=1,
        queue_position=1,
        status="in_consultation",
        tentative_time="10:00",
        booking_date=today,
        consultation_started_at=at_1020,
    )
    m_delayed = compute_live_queue_metrics(b2, slot_peers=[b1_late, b2], now_dt=at_1020)
    assert m_delayed["scheduleStatus"] == "delayed"
    assert m_delayed["delayMinutes"] == 20
    assert m_delayed["scheduleStatusLabel"] == "Delayed by ~20 min"
    assert m_delayed["liveEstimatedTime"] == "10:35"

    # 4. Early: T-01 completed early and T-02 started at 10:05 -> T-03 (tentative 10:30) ETA 10:20 (-10m)
    at_1005 = datetime(today.year, today.month, today.day, 10, 5, tzinfo=IST)
    b1_done = _make_fake_booking(
        token_number=1, queue_position=1, status="completed", tentative_time="10:00", booking_date=today
    )
    b2_serving = _make_fake_booking(
        token_number=2,
        queue_position=2,
        status="in_consultation",
        tentative_time="10:15",
        booking_date=today,
        consultation_started_at=at_1005,
    )
    b3 = _make_fake_booking(token_number=3, queue_position=3, tentative_time="10:30", booking_date=today)
    m_early = compute_live_queue_metrics(b3, slot_peers=[b1_done, b2_serving, b3], now_dt=at_1005)
    assert m_early["scheduleStatus"] == "early"
    assert m_early["delayMinutes"] == -10
    assert m_early["scheduleStatusLabel"] == "Running ~10 min early"
    assert m_early["liveEstimatedTime"] == "10:20"
    assert m_early["patientsAhead"] == 0

    # 5. Paused session
    paused_qs = SimpleNamespace(status="paused")
    m_paused = compute_live_queue_metrics(
        b3, slot_peers=[b1_done, b2_serving, b3], queue_session=paused_qs, now_dt=at_1005
    )
    assert m_paused["scheduleStatus"] == "paused"
    assert m_paused["scheduleStatusLabel"] == "Queue Paused"

    # 6. In consultation
    m_in_consult = compute_live_queue_metrics(
        b2_serving, slot_peers=[b1_done, b2_serving, b3], now_dt=at_1005
    )
    assert m_in_consult["scheduleStatus"] == "in_consultation"
    assert m_in_consult["patientsAhead"] == 0
    assert m_in_consult["estimatedWaitMinutes"] == 0


def test_turn_alerts_3_2_next_sms_email_dedup_cabin_and_reschedule_reset(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    tomorrow = today + timedelta(days=1)
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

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

    created_phones: list[str] = []
    created_emails: list[str] = []
    clinic_id = None
    patient_ids: list[uuid.UUID] = []
    prev_smtp = None
    prev_sms = None
    orig_tpl_states: dict[tuple[str, str], bool] = {}

    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_smtp = smtp_row.enabled if smtp_row else None
        prev_sms = sms_row.enabled if sms_row else None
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

        for ch, key in (
            ("email", "queue_turn_approaching"),
            ("sms", "queue_turn_approaching"),
            ("email", "queue_turn_next"),
            ("sms", "queue_turn_next"),
            ("sms", "token_called"),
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
            clinic_name=f"Turn Alert Clinic {suffix}",
            slug=f"turn-alert-{suffix}",
            clinic_type="individual",
            phone=f"+9191{secrets.randbelow(90000000) + 10000000}",
            email=f"clinic-turn-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        room = ClinicOpdRoom(
            clinic_id=clinic.id,
            room_name="OPD Room 2 (Cabin B)",
            room_code="OPD-2B",
            status="active",
        )
        db.add(room)
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Meera Kulkarni",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_today = ClinicDoctorSlot(
            doctor_id=doctor.id,
            room_id=room.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="14:00",
            label="Morning OPD",
        )
        slot_tomorrow = ClinicDoctorSlot(
            doctor_id=doctor.id,
            room_id=room.id,
            day_of_week=tomorrow_dow,
            start_time="10:00",
            end_time="13:00",
            label="Next Day OPD",
        )
        db.add_all([slot_today, slot_tomorrow])
        db.flush()

        bookings: list[QueueBooking] = []
        base_phone = 9200000000 + secrets.randbelow(50000000)
        for i in range(1, 7):
            phone = f"+91{base_phone + i}"
            email = f"patient-{i}-{suffix}@example.com"
            created_phones.append(phone)
            created_emails.append(email)
            patient = PatientAccount(
                phone=phone,
                full_name=f"Patient {i}",
                email=email,
                status="active",
            )
            db.add(patient)
            db.flush()
            patient_ids.append(patient.id)

            b = QueueBooking(
                clinic_id=clinic.id,
                doctor_id=doctor.id,
                slot_id=slot_today.id,
                room_id=room.id,
                room_name=room.room_name,
                patient_id=patient.id,
                booking_date=today,
                slot_start_time=slot_today.start_time,
                slot_end_time=slot_today.end_time,
                slot_label=slot_today.label,
                token_number=i,
                token_code=f"T-{i:02d}",
                queue_position=i,
                patient_name=patient.full_name,
                patient_phone=phone,
                avg_consultation_minutes=15,
                tentative_time=f"{9 + ((i - 1) * 15) // 60:02d}:{((i - 1) * 15) % 60:02d}",
                recommended_arrival_time="08:50",
                status="booked",
            )
            db.add(b)
            bookings.append(b)

        db.commit()

        try:
            # Start the queue session before live progression actions
            clinic_queue_service.update_queue_session_status(
                db,
                clinic=clinic,
                scoped_branch=None,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=today.isoformat(),
                slot_id_raw=str(slot_today.id),
                action="start",
            )
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            sent_emails.clear()
            sent_sms.clear()

            # Step A: Check in and start consultation for T-01 -> waiting list becomes [T-02, T-03, T-04, T-05, T-06]
            # Expected milestones:
            # - T-02 (0 ahead) -> queue_turn_next (SMS + Email)
            # - T-04 (2 ahead) -> queue_turn_approaching (SMS + Email)
            # - T-05 (3 ahead) -> queue_turn_approaching (SMS + Email)
            # Plus T-01 receives token_called SMS with room_name
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[0].id),
                action="arrived",
            )
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[0].id),
                action="start_consultation",
            )
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

            called_sms = [m for m in sent_sms if m["template_key"] == "token_called"]
            assert len(called_sms) == 1
            assert called_sms[0]["variables"]["room_name"] == "OPD Room 2 (Cabin B)"

            next_sms = [m for m in sent_sms if m["template_key"] == "queue_turn_next"]
            next_email = [m for m in sent_emails if m["template_key"] == "queue_turn_next"]
            assert len(next_sms) == 1 and next_sms[0]["to_phone"] == created_phones[1]
            assert len(next_email) == 1 and next_email[0]["to_email"] == created_emails[1]
            assert next_sms[0]["variables"]["room_name"] == "OPD Room 2 (Cabin B)"
            assert next_email[0]["variables"]["room_name"] == "OPD Room 2 (Cabin B)"

            approaching_sms = [m for m in sent_sms if m["template_key"] == "queue_turn_approaching"]
            approaching_email = [m for m in sent_emails if m["template_key"] == "queue_turn_approaching"]
            assert {m["to_phone"] for m in approaching_sms} == {created_phones[3], created_phones[4]}
            assert {m["to_email"] for m in approaching_email} == {created_emails[3], created_emails[4]}
            for msg in approaching_sms + approaching_email:
                assert msg["variables"]["room_name"] == "OPD Room 2 (Cabin B)"
                assert msg["variables"]["patients_ahead"] in ("2", "3")

            # Verify CommunicationLogs recorded for both channels
            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key.in_(["queue_turn_approaching", "queue_turn_next"]),
                    CommunicationLog.recipient.in_(created_phones + created_emails),
                )
            ).all()
            assert len(logs) == 6
            assert {log.channel for log in logs} == {"sms", "email"}

            # Verify patient bookings API returns live queue metrics & roomName
            patient2 = db.get(PatientAccount, patient_ids[1])
            assert patient2 is not None
            p2_bookings = list_patient_bookings(db, patient=patient2, scope="upcoming")
            assert len(p2_bookings) == 1
            assert p2_bookings[0]["currentlyServingToken"] == "T-01"
            assert p2_bookings[0]["patientsAhead"] == 0
            assert p2_bookings[0]["roomName"] == "OPD Room 2 (Cabin B)"
            assert p2_bookings[0]["scheduleStatus"] in ("on_time", "delayed", "early", "not_started")

            # Step B: Complete T-01 -> waiting list is STILL [T-02, T-03, T-04, T-05, T-06]
            # Deduplication: ZERO duplicate turn alerts should fire!
            sent_emails.clear()
            sent_sms.clear()
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[0].id),
                action="complete",
            )
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            assert [m for m in sent_sms if m["template_key"] in ("queue_turn_approaching", "queue_turn_next")] == []
            assert [m for m in sent_emails if m["template_key"] in ("queue_turn_approaching", "queue_turn_next")] == []

            # Step C: Check in and start T-02 -> waiting list becomes [T-03, T-04, T-05, T-06]
            # T-03 gets next, T-05 (previously got "3") now gets "2", T-06 gets "3"!
            sent_emails.clear()
            sent_sms.clear()
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[1].id),
                action="arrived",
            )
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[1].id),
                action="start_consultation",
            )
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            assert {m["to_phone"] for m in sent_sms if m["template_key"] == "queue_turn_next"} == {created_phones[2]}
            assert {m["to_phone"] for m in sent_sms if m["template_key"] == "queue_turn_approaching"} == {
                created_phones[4],
                created_phones[5],
            }
            db.refresh(bookings[4])
            assert bookings[4].turn_alerts_sent == "3,2"

            # Step D: Reschedule T-05 to tomorrow -> turn_alerts_sent resets cleanly to None
            clinic_queue_service.reschedule_queue_token(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(bookings[4].id),
                booking_date_raw=tomorrow.isoformat(),
                slot_id_raw=str(slot_tomorrow.id),
                reason="Patient requested next day",
            )
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            db.refresh(bookings[4])
            assert bookings[4].turn_alerts_sent is None
        finally:
            notification_jobs.wait_for_pending_notifications(timeout=5.0)
            if prev_smtp is not None:
                row = db.get(CommunicationChannelSetting, "smtp")
                if row:
                    row.enabled = prev_smtp
            if prev_sms is not None:
                row = db.get(CommunicationChannelSetting, "sms")
                if row:
                    row.enabled = prev_sms
            for (ch, key), orig in orig_tpl_states.items():
                tpl = db.scalar(
                    select(CommunicationTemplate).where(
                        CommunicationTemplate.channel == ch,
                        CommunicationTemplate.template_key == key,
                    )
                )
                if tpl is not None:
                    tpl.is_active = orig
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(created_phones + created_emails)
                )
            )
            if clinic_id is not None:
                c = db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    db.delete(c)
            if patient_ids:
                db.execute(delete(PatientAccount).where(PatientAccount.id.in_(patient_ids)))
            db.commit()


def test_turn_alert_templates_unlocked_and_toggleable():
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
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_TEST_PASSWORD, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    client.headers.update({"X-CSRF-Token": res.json()["csrfToken"]})

    for channel in ("email", "sms"):
        items = client.get(f"/api/communication-templates?channel={channel}").json()["items"]
        for key in ("queue_turn_approaching", "queue_turn_next"):
            target = next((i for i in items if i["templateKey"] == key), None)
            assert target is not None, f"Missing {channel}:{key} in API response"
            assert target["eventAvailable"] is True
            assert target["eventUnavailableReason"] is None
            assert "room_name" in target["variables"]
            orig_active = target["isActive"]
            try:
                for desired in (False, True):
                    toggle = client.patch(
                        f"/api/communication-templates/{target['id']}/status",
                        json={"isActive": desired},
                    )
                    assert toggle.status_code == 200, toggle.text
                    assert toggle.json()["template"]["isActive"] is desired
            finally:
                client.patch(
                    f"/api/communication-templates/{target['id']}/status",
                    json={"isActive": orig_active},
                )


def test_turn_alerts_enqueue_asynchronously_without_blocking_queue_action(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    delivery_started = Event()
    release_delivery = Event()
    turn_alert_keys = ("queue_turn_approaching", "queue_turn_next")
    delivered_channels: list[tuple[str, str, str]] = []

    def slow_send_email(db, *, template_key: str, to_email: str, variables: dict):
        if template_key in turn_alert_keys:
            delivery_started.set()
            release_delivery.wait(timeout=5.0)
            delivered_channels.append(("email", template_key, to_email))
        return DeliveryResult(attempted=True, sent=True)

    def slow_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        if template_key in turn_alert_keys:
            delivery_started.set()
            release_delivery.wait(timeout=5.0)
            delivered_channels.append(("sms", template_key, to_phone))
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", slow_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", slow_send_sms)

    created_phones: list[str] = []
    created_emails: list[str] = []
    clinic_id = None
    patient_ids: list[uuid.UUID] = []
    booking_ids: list[uuid.UUID] = []
    prev_smtp = None
    prev_sms = None
    orig_tpl_states: dict[tuple[str, str], bool] = {}

    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_smtp = smtp_row.enabled if smtp_row else None
        prev_sms = sms_row.enabled if sms_row else None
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

        for ch, key in (
            ("email", "queue_turn_approaching"),
            ("sms", "queue_turn_approaching"),
            ("email", "queue_turn_next"),
            ("sms", "queue_turn_next"),
            ("sms", "token_called"),
        ):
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
            clinic_name=f"Async Turn Clinic {suffix}",
            slug=f"async-turn-{suffix}",
            clinic_type="individual",
            phone=f"+9192{secrets.randbelow(90000000) + 10000000}",
            email=f"async-turn-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        room = ClinicOpdRoom(
            clinic_id=clinic.id,
            room_name="OPD Room 3",
            room_code="OPD-3",
            status="active",
        )
        db.add(room)
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Arjun Nair",
            specialization="Cardiology",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_today = ClinicDoctorSlot(
            doctor_id=doctor.id,
            room_id=room.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="14:00",
            label="Morning OPD",
        )
        db.add(slot_today)
        db.flush()

        base_phone = 9300000000 + secrets.randbelow(50000000)
        for i in range(1, 6):
            phone = f"+91{base_phone + i}"
            email = f"async-patient-{i}-{suffix}@example.com"
            created_phones.append(phone)
            created_emails.append(email)
            patient = PatientAccount(
                phone=phone,
                full_name=f"Async Patient {i}",
                email=email,
                status="active",
            )
            db.add(patient)
            db.flush()
            patient_ids.append(patient.id)

            booking = QueueBooking(
                clinic_id=clinic.id,
                doctor_id=doctor.id,
                slot_id=slot_today.id,
                room_id=room.id,
                room_name=room.room_name,
                patient_id=patient.id,
                booking_date=today,
                slot_start_time=slot_today.start_time,
                slot_end_time=slot_today.end_time,
                slot_label=slot_today.label,
                token_number=i,
                token_code=f"T-{i:02d}",
                queue_position=i,
                patient_name=patient.full_name,
                patient_phone=phone,
                avg_consultation_minutes=15,
                tentative_time=f"{9 + ((i - 1) * 15) // 60:02d}:{((i - 1) * 15) % 60:02d}",
                recommended_arrival_time="08:50",
                status="booked",
            )
            db.add(booking)
            db.flush()
            booking_ids.append(booking.id)

        db.commit()

        try:
            # Start the queue session first so live progression actions are enabled
            clinic_queue_service.update_queue_session_status(
                db,
                clinic=clinic,
                scoped_branch=None,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=today.isoformat(),
                slot_id_raw=str(slot_today.id),
                action="start",
            )
            release_delivery.set()
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            release_delivery.clear()
            delivery_started.clear()
            delivered_channels.clear()

            # Check in T-01 first, then start consultation; action returns immediately even while external SMS/SMTP gateways are blocked.
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(booking_ids[0]),
                action="arrived",
            )
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(booking_ids[0]),
                action="start_consultation",
            )

            assert delivery_started.wait(timeout=2.0)
            assert delivered_channels == []

            # Deduplication state is already committed synchronously in the database.
            with SessionLocal() as check_db:
                b2 = check_db.get(QueueBooking, booking_ids[1])
                b4 = check_db.get(QueueBooking, booking_ids[3])
                b5 = check_db.get(QueueBooking, booking_ids[4])
                assert b2 is not None and b2.turn_alerts_sent == "next"
                assert b4 is not None and b4.turn_alerts_sent == "2"
                assert b5 is not None and b5.turn_alerts_sent == "3"

            # Re-evaluating milestones immediately produces no duplicate alerts.
            duplicate_dispatch = clinic_queue_service.dispatch_turn_milestone_alerts(
                db,
                clinic=clinic,
                doctor_id=doctor.id,
                branch_id=None,
                booking_date=today,
                slot_start_time=slot_today.start_time,
                slot_end_time=slot_today.end_time,
            )
            assert duplicate_dispatch == []

            # Unblock external gateways and confirm background worker records CommunicationLogs.
            release_delivery.set()
            assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
            assert len(delivered_channels) == 6

            with SessionLocal() as verify_db:
                logs = verify_db.scalars(
                    select(CommunicationLog).where(
                        CommunicationLog.template_key.in_(["queue_turn_approaching", "queue_turn_next"]),
                        CommunicationLog.recipient.in_(created_phones + created_emails),
                    )
                ).all()
                assert len(logs) == 6
                assert {log.channel for log in logs} == {"sms", "email"}
                assert all(log.status == "sent" for log in logs)
        finally:
            release_delivery.set()
            notification_jobs.wait_for_pending_notifications(timeout=5.0)
            if prev_smtp is not None:
                row = db.get(CommunicationChannelSetting, "smtp")
                if row:
                    row.enabled = prev_smtp
            if prev_sms is not None:
                row = db.get(CommunicationChannelSetting, "sms")
                if row:
                    row.enabled = prev_sms
            for (ch, key), orig in orig_tpl_states.items():
                tpl = db.scalar(
                    select(CommunicationTemplate).where(
                        CommunicationTemplate.channel == ch,
                        CommunicationTemplate.template_key == key,
                    )
                )
                if tpl is not None:
                    tpl.is_active = orig
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_(created_phones + created_emails)
                )
            )
            if clinic_id is not None:
                c = db.get(ClinicRegistration, clinic_id)
                if c is not None:
                    db.delete(c)
            if patient_ids:
                db.execute(delete(PatientAccount).where(PatientAccount.id.in_(patient_ids)))
            db.commit()
