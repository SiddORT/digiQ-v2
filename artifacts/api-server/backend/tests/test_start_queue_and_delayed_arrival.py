"""
Tests for Task #300:
- Explicit Start Queue action in Clinic & Doctor Portal session status endpoints
- Recording started_at timestamp, computing lateStartMinutes, and notifying waiting patients
- Auto-starting an unstarted queue session when a consultation begins
- Delayed reaching (liveRecommendedArrivalTime) calculation for late starts, unstarted overdue slots, early runs, and paused/stopped/ended states
- Patient Portal booking responses reflecting Not Started, Started/Live, Paused, Stopped, and Ended states
"""

import secrets
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    DoctorAccount,
    PatientAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service  # noqa: E402
from app.services.patient_booking_service import (  # noqa: E402
    IST,
    VALID_DAYS,
    compute_live_queue_metrics,
    today_ist,
)


def _make_fake_booking(
    *,
    token_number: int,
    queue_position: int,
    status: str = "booked",
    booking_date=None,
    slot_start_time: str = "10:00",
    slot_end_time: str = "12:00",
    tentative_time: str = "10:15",
    recommended_arrival_time: str = "10:05",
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
        recommended_arrival_time=recommended_arrival_time,
        avg_consultation_minutes=avg_consultation_minutes,
        consultation_started_at=consultation_started_at,
        called_at=consultation_started_at,
    )


def test_compute_live_queue_metrics_start_queue_and_delayed_reaching_time():
    today = today_ist()
    b1 = _make_fake_booking(
        token_number=1,
        queue_position=1,
        tentative_time="10:00",
        recommended_arrival_time="09:50",
        booking_date=today,
    )
    b2 = _make_fake_booking(
        token_number=2,
        queue_position=2,
        tentative_time="10:15",
        recommended_arrival_time="10:05",
        booking_date=today,
    )

    # 1. Before slot start, queue not started -> original arrival time unchanged
    at_0945 = datetime(today.year, today.month, today.day, 9, 45, tzinfo=IST)
    m_before = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=None, now_dt=at_0945)
    assert m_before["queueStarted"] is False
    assert m_before["scheduleStatus"] == "not_started"
    assert m_before["scheduleStatusLabel"] == "Not Started"
    assert m_before["delayMinutes"] == 0
    assert m_before["liveEstimatedTime"] == "10:15"
    assert m_before["liveRecommendedArrivalTime"] == "10:05"
    assert m_before["liveRecommendedArrivalTimeDisplay"] == "10:05 AM"

    # 2. Past slot start (10:20), queue still NOT started -> Not Started + delayed reaching time
    at_1020 = datetime(today.year, today.month, today.day, 10, 20, tzinfo=IST)
    m_overdue_unstarted = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=None, now_dt=at_1020)
    assert m_overdue_unstarted["queueStarted"] is False
    assert m_overdue_unstarted["scheduleStatus"] == "not_started"
    assert m_overdue_unstarted["delayMinutes"] == 20
    assert "Delayed ~20 min" in m_overdue_unstarted["scheduleStatusLabel"]
    assert m_overdue_unstarted["liveEstimatedTime"] == "10:35"
    assert m_overdue_unstarted["liveRecommendedArrivalTime"] == "10:25"
    assert m_overdue_unstarted["liveRecommendedArrivalTimeDisplay"] == "10:25 AM"

    # 3. Queue explicitly started on time at 10:00 (no consultation started yet)
    at_1000 = datetime(today.year, today.month, today.day, 10, 0, tzinfo=IST)
    on_time_qs = SimpleNamespace(status="active", started_at=at_1000)
    m_started_on_time = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=on_time_qs, now_dt=at_1000)
    assert m_started_on_time["queueStarted"] is True
    assert m_started_on_time["lateStartMinutes"] == 0
    assert m_started_on_time["queueStartedAtDisplay"] == "10:00 AM"
    assert m_started_on_time["scheduleStatus"] == "on_time"
    assert m_started_on_time["delayMinutes"] == 0
    assert m_started_on_time["liveEstimatedTime"] == "10:15"
    assert m_started_on_time["liveRecommendedArrivalTime"] == "10:05"

    # 4. Queue explicitly started 20 minutes late at 10:20 -> shifted reaching time for waiting patients
    late_qs = SimpleNamespace(status="active", started_at=at_1020)
    m_started_late = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=late_qs, now_dt=at_1020)
    assert m_started_late["queueStarted"] is True
    assert m_started_late["lateStartMinutes"] == 20
    assert m_started_late["queueStartedAtDisplay"] == "10:20 AM"
    assert m_started_late["scheduleStatus"] == "delayed"
    assert m_started_late["delayMinutes"] == 20
    assert m_started_late["scheduleStatusLabel"] == "Delayed by ~20 min"
    assert m_started_late["liveEstimatedTime"] == "10:35"
    assert m_started_late["liveRecommendedArrivalTime"] == "10:25"
    assert m_started_late["liveRecommendedArrivalTimeDisplay"] == "10:25 AM"

    # 5. Paused session -> scheduleStatus == paused, liveRecommendedArrivalTime still computed
    paused_qs = SimpleNamespace(status="paused", started_at=at_1020)
    m_paused = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=paused_qs, now_dt=at_1020)
    assert m_paused["scheduleStatus"] == "paused"
    assert m_paused["scheduleStatusLabel"] == "Queue Paused"
    assert m_paused["liveRecommendedArrivalTime"] == "10:25"

    # 6. Stopped session -> scheduleStatus == stopped, no misleading live ETA
    stopped_qs = SimpleNamespace(status="stopped", started_at=at_1020)
    m_stopped = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=stopped_qs, now_dt=at_1020)
    assert m_stopped["scheduleStatus"] == "stopped"
    assert m_stopped["scheduleStatusLabel"] == "Queue Stopped"
    assert m_stopped["liveEstimatedTime"] is None
    assert m_stopped["liveRecommendedArrivalTime"] is None

    # 7. Ended session -> scheduleStatus == ended
    ended_qs = SimpleNamespace(status="ended", started_at=at_1020)
    m_ended = compute_live_queue_metrics(b2, slot_peers=[b1, b2], queue_session=ended_qs, now_dt=at_1020)
    assert m_ended["scheduleStatus"] == "ended"
    assert m_ended["scheduleStatusLabel"] == "Queue Ended"
    assert m_ended["liveEstimatedTime"] is None
    assert m_ended["liveRecommendedArrivalTime"] is None


def test_start_queue_clinic_doctor_and_patient_portal_e2e(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    enqueued_batches: list[list[dict]] = []

    def fake_enqueue(items):
        enqueued_batches.append(list(items))

    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", fake_enqueue)
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "14:00")

    clinic_password = f"Clinic#{secrets.token_hex(3)}99!"
    doctor_password = f"Doctor#{secrets.token_hex(3)}99!"
    clinic_phone = f"+9193{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    patient_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"

    clinic_id = None
    doctor_account_id = None
    patient_id = None

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Start Queue Clinic {suffix}",
            slug=f"start-queue-{suffix}",
            clinic_type="individual",
            phone=clinic_phone,
            email=f"clinic-sq-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(clinic_password),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doc_account = DoctorAccount(
            phone=doctor_phone,
            full_name=f"Dr. Start Queue {suffix}",
            email=f"doc-sq-{suffix}@example.com",
            password_hash=hash_password(doctor_password),
            status="active",
            phone_verified_at=utcnow(),
            activated_at=utcnow(),
        )
        db.add(doc_account)
        db.flush()
        doctor_account_id = doc_account.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Start Queue {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
            phone=doctor_phone,
            doctor_account_id=doc_account.id,
            portal_link_status="accepted",
        )
        db.add(doctor)
        db.flush()

        # Slot 1: Clinic Portal Start Queue + Pause/Resume/Stop/End lifecycle
        slot1 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="12:00",
            label="Morning OPD",
            display_order=0,
        )
        # Slot 2: Doctor Portal Start Queue verification
        slot2 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="14:00",
            end_time="17:00",
            label="Afternoon OPD",
            display_order=1,
        )
        db.add_all([slot1, slot2])
        db.flush()

        patient = PatientAccount(
            phone=patient_phone,
            full_name=f"Patient SQ {suffix}",
            email=f"patient-sq-{suffix}@example.com",
            status="active",
        )
        db.add(patient)
        db.flush()
        patient_id = patient.id

        b1 = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot1.id,
            patient_id=patient.id,
            booking_date=today,
            slot_start_time="09:00",
            slot_end_time="12:00",
            slot_label="Morning OPD",
            token_number=1,
            token_code="SQ1",
            queue_position=1,
            patient_name=patient.full_name,
            patient_phone=patient.phone,
            avg_consultation_minutes=15,
            tentative_time="09:00",
            recommended_arrival_time="08:50",
            booking_source="qr_patient",
            status="booked",
        )
        db.add(b1)
        db.commit()

        doctor_id_str = str(doctor.id)
        slot1_id_str = str(slot1.id)
        slot2_id_str = str(slot2.id)
        booking1_id_str = str(b1.id)

    try:
        # 1. Clinic Portal login & verify initial Not Started state
        clinic_client = TestClient(app)
        login_res = clinic_client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password},
        )
        assert login_res.status_code == 200, login_res.text
        clinic_csrf = login_res.json()["csrfToken"]

        q_res = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={doctor_id_str}&date={today.isoformat()}&slotId={slot1_id_str}"
        )
        assert q_res.status_code == 200, q_res.text
        q_data = q_res.json()
        assert q_data["session"]["status"] == "active"
        assert q_data["session"]["isStarted"] is False
        assert q_data["session"]["startedAt"] is None

        # 2. Clinic clicks Start Queue -> records startedAt, notifies waiting patient
        start_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert start_res.status_code == 200, start_res.text
        start_payload = start_res.json()
        assert start_payload["session"]["status"] == "active"
        assert start_payload["session"]["isStarted"] is True
        assert start_payload["session"]["startedAt"] is not None
        assert start_payload["session"]["startedAtDisplay"] is not None
        assert isinstance(start_payload["session"]["lateStartMinutes"], int)
        first_started_at = start_payload["session"]["startedAt"]

        assert len(enqueued_batches) == 1
        assert len(enqueued_batches[0]) == 1
        assert enqueued_batches[0][0]["template_key"] == "opd_session_status_changed"
        assert enqueued_batches[0][0]["variables"]["session_status"] == "Started"

        # 3. Calling Start Queue again is idempotent (no duplicate notification, startedAt preserved)
        start_again = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert start_again.status_code == 200
        assert start_again.json()["session"]["startedAt"] == first_started_at
        assert len(enqueued_batches) == 1

        # 4. Verify Patient Portal sees Started / Live + liveRecommendedArrivalTime
        with SessionLocal() as db:
            from app.services.patient_booking_service import list_patient_bookings

            p_acc = db.get(PatientAccount, patient_id)
            p_bookings = list_patient_bookings(db, patient=p_acc, scope="all")
            booking_item = next(b for b in p_bookings if b["id"] == booking1_id_str)
            assert booking_item["queueStatus"] == "active"
            assert booking_item["queueStarted"] is True
            assert booking_item["queueStartedAt"] == first_started_at
            assert booking_item["liveRecommendedArrivalTime"] is not None
            assert booking_item["liveRecommendedArrivalTimeDisplay"] is not None

        # 5. Pause -> Patient sees paused + reason
        pause_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "pause",
                "reason": "Doctor on brief emergency call",
            },
        )
        assert pause_res.status_code == 200
        with SessionLocal() as db:
            p_acc = db.get(PatientAccount, patient_id)
            p_bookings = list_patient_bookings(db, patient=p_acc, scope="all")
            booking_item = next(b for b in p_bookings if b["id"] == booking1_id_str)
            assert booking_item["queueStatus"] == "paused"
            assert booking_item["queueStatusReason"] == "Doctor on brief emergency call"
            assert booking_item["scheduleStatus"] == "paused"

        # 6. Stop -> Patient sees stopped + reason
        stop_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "stop",
                "reason": "Slot closed early",
            },
        )
        assert stop_res.status_code == 200
        with SessionLocal() as db:
            p_acc = db.get(PatientAccount, patient_id)
            p_bookings = list_patient_bookings(db, patient=p_acc, scope="all")
            booking_item = next(b for b in p_bookings if b["id"] == booking1_id_str)
            assert booking_item["queueStatus"] == "stopped"
            assert booking_item["queueStatusReason"] == "Slot closed early"
            assert booking_item["scheduleStatus"] == "stopped"

        # 7. End -> Patient sees ended + reason, cannot restart ended queue
        end_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "end",
                "reason": "OPD finished",
            },
        )
        assert end_res.status_code == 200
        with SessionLocal() as db:
            p_acc = db.get(PatientAccount, patient_id)
            p_bookings = list_patient_bookings(db, patient=p_acc, scope="all")
            booking_item = next(b for b in p_bookings if b["id"] == booking1_id_str)
            assert booking_item["queueStatus"] == "ended"
            assert booking_item["queueStatusReason"] == "OPD finished"
            assert booking_item["scheduleStatus"] == "ended"

        reopen_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert reopen_res.status_code == 409

        # 8. Doctor Portal Start Queue on Slot 2
        doc_client = TestClient(app)
        doc_login = doc_client.post(
            "/api/doctor-auth/login",
            json={"phone": doctor_phone, "password": doctor_password, "rememberMe": False},
        )
        assert doc_login.status_code == 200, doc_login.text
        doc_csrf = doc_login.json()["csrfToken"]

        doc_start = doc_client.post(
            "/api/doctor-portal/queue/session/status",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "clinicDoctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot2_id_str,
                "action": "start",
            },
        )
        assert doc_start.status_code == 200, doc_start.text
        assert doc_start.json()["session"]["isStarted"] is True
        assert doc_start.json()["session"]["startedAt"] is not None
    finally:
        with SessionLocal() as db:
            if clinic_id is not None:
                db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
                db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
            if doctor_account_id is not None:
                db.execute(delete(DoctorAccount).where(DoctorAccount.id == doctor_account_id))
            if patient_id is not None:
                db.execute(delete(PatientAccount).where(PatientAccount.id == patient_id))
            db.commit()


def test_early_queue_start_blocked_before_30_min_window_and_allowed_within_window(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    current_hhmm = {"value": "11:51"}

    enqueued_batches: list[list[dict]] = []
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda items: enqueued_batches.append(list(items)),
    )
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: current_hhmm["value"])

    clinic_password = f"Clinic#{secrets.token_hex(3)}99!"
    doctor_password = f"Doctor#{secrets.token_hex(3)}99!"
    clinic_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9197{secrets.randbelow(90000000) + 10000000}"

    clinic_id = None
    doctor_account_id = None

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Early Guard Clinic {suffix}",
            slug=f"early-guard-{suffix}",
            clinic_type="individual",
            phone=clinic_phone,
            email=f"clinic-eg-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(clinic_password),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doc_account = DoctorAccount(
            phone=doctor_phone,
            full_name=f"Dr. Early Guard {suffix}",
            email=f"doc-eg-{suffix}@example.com",
            password_hash=hash_password(doctor_password),
            status="active",
            phone_verified_at=utcnow(),
            activated_at=utcnow(),
        )
        db.add(doc_account)
        db.flush()
        doctor_account_id = doc_account.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Early Guard {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
            phone=doctor_phone,
            doctor_account_id=doc_account.id,
            portal_link_status="accepted",
        )
        db.add(doctor)
        db.flush()

        evening_slot_1 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="19:00",
            end_time="20:30",
            label="Evening OPD 1",
            display_order=0,
        )
        evening_slot_2 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="21:00",
            end_time="22:00",
            label="Late Evening OPD",
            display_order=1,
        )
        midnight_slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="00:15",
            end_time="01:15",
            label="Midnight OPD",
            display_order=2,
        )
        db.add_all([evening_slot_1, evening_slot_2, midnight_slot])
        db.commit()

        doctor_id_str = str(doctor.id)
        slot1_id_str = str(evening_slot_1.id)
        slot2_id_str = str(evening_slot_2.id)
        midnight_slot_id_str = str(midnight_slot.id)

    try:
        clinic_client = TestClient(app)
        c_login = clinic_client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password},
        )
        assert c_login.status_code == 200, c_login.text
        clinic_csrf = c_login.json()["csrfToken"]

        doc_client = TestClient(app)
        d_login = doc_client.post(
            "/api/doctor-auth/login",
            json={"phone": doctor_phone, "password": doctor_password, "rememberMe": False},
        )
        assert d_login.status_code == 200, d_login.text
        doc_csrf = d_login.json()["csrfToken"]

        # 1. At 11:51 AM IST for a 7:00 PM slot -> metadata reports canStartNow=False, earliest=6:30 PM
        q_clinic = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={doctor_id_str}&date={today.isoformat()}&slotId={slot1_id_str}"
        )
        assert q_clinic.status_code == 200, q_clinic.text
        sess_meta = q_clinic.json()["session"]
        assert sess_meta["canStartNow"] is False
        assert sess_meta["earliestStartTime"] == "18:30"
        assert sess_meta["earliestStartTimeDisplay"] == "6:30 PM"
        assert sess_meta["earlyStartBufferMinutes"] == 30

        q_doc = doc_client.get(
            f"/api/doctor-portal/queue/slot?clinicDoctorId={doctor_id_str}&date={today.isoformat()}&slotId={slot1_id_str}"
        )
        assert q_doc.status_code == 200, q_doc.text
        assert q_doc.json()["session"]["canStartNow"] is False
        assert q_doc.json()["session"]["earliestStartTimeDisplay"] == "6:30 PM"

        # 2. Both Clinic Portal and Doctor Portal reject starting at 11:51 AM
        c_early = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert c_early.status_code == 400, c_early.text
        assert c_early.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "6:30 PM" in c_early.json()["error"]

        d_early = doc_client.post(
            "/api/doctor-portal/queue/session/status",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "clinicDoctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert d_early.status_code == 400, d_early.text
        assert d_early.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "6:30 PM" in d_early.json()["error"]

        # Verify no QueueSession row was created and no notifications were enqueued
        with SessionLocal() as db:
            rows = db.execute(
                select(QueueSession).where(QueueSession.clinic_id == clinic_id)
            ).scalars().all()
            assert rows == []
        assert enqueued_batches == []

        # 3. Boundary: at 18:29 (31 minutes before 19:00), still blocked
        current_hhmm["value"] = "18:29"
        c_boundary = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "start",
            },
        )
        assert c_boundary.status_code == 400
        assert c_boundary.json()["code"] == "QUEUE_START_TOO_EARLY"

        # 4. Resuming a paused session that was never started is also blocked before 18:30
        pause_unstarted = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "pause",
                "reason": "Doctor delayed before OPD",
            },
        )
        assert pause_unstarted.status_code == 200, pause_unstarted.text
        assert pause_unstarted.json()["session"]["isStarted"] is False
        assert pause_unstarted.json()["session"]["canStartNow"] is False

        c_resume_early = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "resume",
            },
        )
        assert c_resume_early.status_code == 400, c_resume_early.text
        assert c_resume_early.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "6:30 PM" in c_resume_early.json()["error"]

        d_resume_early = doc_client.post(
            "/api/doctor-portal/queue/session/status",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "clinicDoctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "resume",
            },
        )
        assert d_resume_early.status_code == 400, d_resume_early.text
        assert d_resume_early.json()["code"] == "QUEUE_START_TOO_EARLY"

        # 5. At 18:30 (exactly 30 minutes before 19:00), window opens and resume succeeds
        current_hhmm["value"] = "18:30"
        q_open = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={doctor_id_str}&date={today.isoformat()}&slotId={slot1_id_str}"
        )
        assert q_open.status_code == 200
        assert q_open.json()["session"]["canStartNow"] is True

        c_resume_ok = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot1_id_str,
                "action": "resume",
            },
        )
        assert c_resume_ok.status_code == 200, c_resume_ok.text
        assert c_resume_ok.json()["session"]["isStarted"] is True
        assert c_resume_ok.json()["session"]["startedAt"] is not None

        # 6. Doctor Portal starting slot2 (21:00) at 20:30 (30 min before) succeeds
        current_hhmm["value"] = "20:30"
        d_start_ok = doc_client.post(
            "/api/doctor-portal/queue/session/status",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "clinicDoctorId": doctor_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot2_id_str,
                "action": "start",
            },
        )
        assert d_start_ok.status_code == 200, d_start_ok.text
        assert d_start_ok.json()["session"]["isStarted"] is True

        # 7. Early morning slot (00:15) clamps earliest start time to 00:00 (12:00 AM) on same day
        current_hhmm["value"] = "00:00"
        q_midnight = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={doctor_id_str}&date={today.isoformat()}&slotId={midnight_slot_id_str}"
        )
        assert q_midnight.status_code == 200, q_midnight.text
        m_sess = q_midnight.json()["session"]
        assert m_sess["earliestStartTime"] == "00:00"
        assert m_sess["earliestStartTimeDisplay"] == "12:00 AM"
        assert m_sess["canStartNow"] is True
    finally:
        with SessionLocal() as db:
            if clinic_id is not None:
                db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
                db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
            if doctor_account_id is not None:
                db.execute(delete(DoctorAccount).where(DoctorAccount.id == doctor_account_id))
            db.commit()


def test_custom_early_queue_start_buffer_setting_and_enforcement(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    current_hhmm = {"value": "17:59"}

    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", lambda items: None)
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: current_hhmm["value"])

    clinic_password = f"Clinic#{secrets.token_hex(3)}99!"
    branch_password = f"Branch#{secrets.token_hex(3)}99!"
    doctor_password = f"Doctor#{secrets.token_hex(3)}99!"
    clinic_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9194{secrets.randbelow(90000000) + 10000000}"
    branch_login_id = f"brn-{suffix}"

    clinic_id = None
    doctor_account_id = None

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Custom Buffer Clinic {suffix}",
            slug=f"custom-buffer-{suffix}",
            clinic_type="group",
            phone=clinic_phone,
            email=f"clinic-cb-{suffix}@example.com",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
            status="active",
            password_hash=hash_password(clinic_password),
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        branch = ClinicBranch(
            clinic_id=clinic.id,
            branch_name=f"Main Branch {suffix}",
            branch_code=f"MB{suffix[:3].upper()}",
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 MG Road",
            login_id=branch_login_id,
            login_enabled=True,
            password_hash=hash_password(branch_password),
            is_primary=True,
            status="active",
        )
        db.add(branch)
        db.flush()

        doc_account = DoctorAccount(
            phone=doctor_phone,
            full_name=f"Dr. Buffer Test {suffix}",
            email=f"doc-cb-{suffix}@example.com",
            password_hash=hash_password(doctor_password),
            status="active",
            phone_verified_at=utcnow(),
            activated_at=utcnow(),
        )
        db.add(doc_account)
        db.flush()
        doctor_account_id = doc_account.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=branch.id,
            full_name=f"Dr. Buffer Test {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
            phone=doctor_phone,
            doctor_account_id=doc_account.id,
            portal_link_status="accepted",
        )
        db.add(doctor)
        db.flush()

        slot_60 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch.id,
            day_of_week=today_dow,
            start_time="19:00",
            end_time="20:00",
            label="Evening 1",
            display_order=0,
        )
        slot_15 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch.id,
            day_of_week=today_dow,
            start_time="20:00",
            end_time="21:00",
            label="Evening 2",
            display_order=1,
        )
        slot_0 = ClinicDoctorSlot(
            doctor_id=doctor.id,
            branch_id=branch.id,
            day_of_week=today_dow,
            start_time="21:00",
            end_time="22:00",
            label="Evening 3",
            display_order=2,
        )
        db.add_all([slot_60, slot_15, slot_0])
        db.commit()

        branch_id_str = str(branch.id)
        doctor_id_str = str(doctor.id)
        slot_60_id = str(slot_60.id)
        slot_15_id = str(slot_15.id)
        slot_0_id = str(slot_0.id)

    try:
        clinic_client = TestClient(app)
        c_login = clinic_client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": clinic_phone, "password": clinic_password},
        )
        assert c_login.status_code == 200, c_login.text
        clinic_csrf = c_login.json()["csrfToken"]
        assert c_login.json()["clinic"]["earlyQueueStartBufferMinutes"] == 30
        assert c_login.json()["clinic"]["defaultEarlyQueueStartBufferMinutes"] == 30

        branch_client = TestClient(app)
        b_login = branch_client.post(
            "/api/clinic-portal/auth/login",
            json={"identifier": branch_login_id, "password": branch_password},
        )
        assert b_login.status_code == 200, b_login.text
        branch_csrf = b_login.json()["csrfToken"]

        doc_client = TestClient(app)
        d_login = doc_client.post(
            "/api/doctor-auth/login",
            json={"phone": doctor_phone, "password": doctor_password, "rememberMe": False},
        )
        assert d_login.status_code == 200, d_login.text
        doc_csrf = d_login.json()["csrfToken"]

        # 1. Branch-scoped login cannot change clinic-wide early queue start buffer
        b_patch = branch_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": branch_csrf},
            json={"earlyQueueStartBufferMinutes": 60},
        )
        assert b_patch.status_code == 403, b_patch.text

        # 2. Invalid out-of-range values rejected by validation
        bad_low = clinic_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"earlyQueueStartBufferMinutes": -5},
        )
        assert bad_low.status_code == 400

        bad_high = clinic_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"earlyQueueStartBufferMinutes": 121},
        )
        assert bad_high.status_code == 400

        # 3. Configure 60-minute early start buffer
        upd_60 = clinic_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"earlyQueueStartBufferMinutes": 60},
        )
        assert upd_60.status_code == 200, upd_60.text
        assert upd_60.json()["clinic"]["earlyQueueStartBufferMinutes"] == 60

        # At 17:59 (61 min before 19:00), both portals report earliest=6:00 PM, buffer=60, canStartNow=False
        q_c = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={doctor_id_str}&branchId={branch_id_str}&date={today.isoformat()}&slotId={slot_60_id}"
        )
        assert q_c.status_code == 200, q_c.text
        assert q_c.json()["session"]["earlyStartBufferMinutes"] == 60
        assert q_c.json()["session"]["earliestStartTime"] == "18:00"
        assert q_c.json()["session"]["earliestStartTimeDisplay"] == "6:00 PM"
        assert q_c.json()["session"]["canStartNow"] is False

        q_d = doc_client.get(
            f"/api/doctor-portal/queue/slot?clinicDoctorId={doctor_id_str}&branchId={branch_id_str}&date={today.isoformat()}&slotId={slot_60_id}"
        )
        assert q_d.status_code == 200, q_d.text
        assert q_d.json()["session"]["earlyStartBufferMinutes"] == 60
        assert q_d.json()["session"]["earliestStartTimeDisplay"] == "6:00 PM"
        assert q_d.json()["session"]["canStartNow"] is False

        c_block = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "branchId": branch_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_60_id,
                "action": "start",
            },
        )
        assert c_block.status_code == 400
        assert c_block.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "6:00 PM" in c_block.json()["error"]
        assert "60 minutes" in c_block.json()["error"]

        # At 18:00 (60 min before 19:00), starting succeeds
        current_hhmm["value"] = "18:00"
        d_ok = doc_client.post(
            "/api/doctor-portal/queue/session/status",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "clinicDoctorId": doctor_id_str,
                "branchId": branch_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_60_id,
                "action": "start",
            },
        )
        assert d_ok.status_code == 200, d_ok.text
        assert d_ok.json()["session"]["isStarted"] is True
        assert d_ok.json()["session"]["earlyStartBufferMinutes"] == 60

        # 4. Configure 15-minute early start buffer
        upd_15 = clinic_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"earlyQueueStartBufferMinutes": 15},
        )
        assert upd_15.status_code == 200, upd_15.text
        assert upd_15.json()["clinic"]["earlyQueueStartBufferMinutes"] == 15

        # At 19:30 (30 min before 20:00), starting is now blocked because buffer is 15 min (earliest 7:45 PM)
        current_hhmm["value"] = "19:30"
        c_block_15 = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "branchId": branch_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_15_id,
                "action": "start",
            },
        )
        assert c_block_15.status_code == 400
        assert c_block_15.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "7:45 PM" in c_block_15.json()["error"]
        assert "15 minutes" in c_block_15.json()["error"]

        # At 19:45, starting succeeds
        current_hhmm["value"] = "19:45"
        c_ok_15 = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "branchId": branch_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_15_id,
                "action": "start",
            },
        )
        assert c_ok_15.status_code == 200, c_ok_15.text
        assert c_ok_15.json()["session"]["earlyStartBufferMinutes"] == 15

        # 5. Configure 0-minute buffer (at scheduled start time)
        upd_0 = clinic_client.patch(
            "/api/clinic-portal/profile",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"earlyQueueStartBufferMinutes": 0},
        )
        assert upd_0.status_code == 200, upd_0.text
        assert upd_0.json()["clinic"]["earlyQueueStartBufferMinutes"] == 0

        current_hhmm["value"] = "20:59"
        c_block_0 = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": doctor_id_str,
                "branchId": branch_id_str,
                "bookingDate": today.isoformat(),
                "slotId": slot_0_id,
                "action": "start",
            },
        )
        assert c_block_0.status_code == 400
        assert c_block_0.json()["code"] == "QUEUE_START_TOO_EARLY"
        assert "9:00 PM" in c_block_0.json()["error"]
        assert "scheduled" in c_block_0.json()["error"]
    finally:
        with SessionLocal() as db:
            if clinic_id is not None:
                db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
                db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
            if doctor_account_id is not None:
                db.execute(delete(DoctorAccount).where(DoctorAccount.id == doctor_account_id))
            db.commit()
