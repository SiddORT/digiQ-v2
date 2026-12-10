"""Tests for OPD Stop/End remaining-patient cancellation + SMS and active-session guards."""

from __future__ import annotations

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.database import SessionLocal
from app.main import app
from app.models import (
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    DoctorAccount,
    InAppNotification,
    PatientAccount,
    QueueBooking,
    QueueSession,
)
from app.security import hash_password
from app.services import messaging_service, notification_jobs, notification_service
from app.services.clinic_queue_service import VALID_DAYS, today_ist
from app.services.messaging_service import DeliveryResult, ensure_default_templates


def _seed_clinic_doctor_and_tokens(db, *, suffix: str, num_tokens: int = 4):
    today = today_ist()
    tomorrow = today + timedelta(days=1)
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    clinic_password = "Clinic#Pass123!"
    doctor_password = "Doctor#Pass123!"
    clinic_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"

    clinic = ClinicRegistration(
        clinic_name=f"OPD Guard Clinic {suffix}",
        slug=f"opd-guard-{suffix}",
        clinic_type="individual",
        phone=clinic_phone,
        email=f"opd-guard-{suffix}@example.com",
        city="Bengaluru",
        state="Karnataka",
        pincode="560001",
        status="active",
        password_hash=hash_password(clinic_password),
    )
    db.add(clinic)
    db.flush()

    doc_account = DoctorAccount(
        full_name=f"Dr. Guard {suffix}",
        phone=doctor_phone,
        email=f"dr-guard-{suffix}@example.com",
        password_hash=hash_password(doctor_password),
        status="active",
    )
    db.add(doc_account)
    db.flush()

    doctor = ClinicDoctor(
        clinic_id=clinic.id,
        doctor_account_id=doc_account.id,
        portal_link_status="accepted",
        full_name=f"Dr. Guard {suffix}",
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
        end_time="23:55",
        label="Full Day OPD",
    )
    slot_tomorrow = ClinicDoctorSlot(
        doctor_id=doctor.id,
        day_of_week=tomorrow_dow,
        start_time="09:00",
        end_time="13:00",
        label="Tomorrow Morning OPD",
    )
    db.add_all([slot_today, slot_tomorrow])
    db.flush()

    patients: list[PatientAccount] = []
    bookings: list[QueueBooking] = []
    base_phone = 9400000000 + secrets.randbelow(50000000)
    for i in range(1, num_tokens + 1):
        p_phone = f"+91{base_phone + i}"
        p_email = f"opd-guard-p{i}-{suffix}@example.com"
        patient = PatientAccount(
            phone=p_phone,
            full_name=f"Patient {i} {suffix}",
            email=p_email,
            status="active",
        )
        db.add(patient)
        db.flush()
        patients.append(patient)

        booking = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot_today.id,
            patient_id=patient.id,
            booking_date=today,
            slot_start_time=slot_today.start_time,
            slot_end_time=slot_today.end_time,
            slot_label=slot_today.label,
            token_number=i,
            token_code=f"G-{i:02d}",
            queue_position=i,
            patient_name=patient.full_name,
            patient_phone=p_phone,
            avg_consultation_minutes=15,
            tentative_time=f"{8 + ((i - 1) * 15) // 60:02d}:{((i - 1) * 15) % 60:02d}",
            recommended_arrival_time="08:00",
            status="checked_in" if i <= 2 else "booked",
            checked_in_at=clinic.created_at if i <= 2 else None,
        )
        db.add(booking)
        db.flush()
        bookings.append(booking)

    db.commit()
    return {
        "today": today,
        "tomorrow": tomorrow,
        "clinic_id": clinic.id,
        "clinic_phone": clinic_phone,
        "clinic_password": clinic_password,
        "doctor_account_id": doc_account.id,
        "doctor_phone": doctor_phone,
        "doctor_password": doctor_password,
        "doctor_id": doctor.id,
        "slot_today_id": slot_today.id,
        "slot_tomorrow_id": slot_tomorrow.id,
        "patient_ids": [p.id for p in patients],
        "patient_phones": [p.phone for p in patients],
        "patient_emails": [p.email for p in patients],
        "booking_ids": [b.id for b in bookings],
        "token_codes": [b.token_code for b in bookings],
    }


def _login_clinic(client: TestClient, phone: str, password: str):
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    client.headers.update({"X-CSRF-Token": res.json()["csrfToken"]})


def _login_doctor(client: TestClient, phone: str, password: str):
    res = client.post(
        "/api/doctor-auth/login",
        json={"phone": phone, "password": password, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    client.headers.update({"X-CSRF-Token": res.json()["csrfToken"]})


def _cleanup_seed(seed: dict):
    with SessionLocal() as db:
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.in_(seed["patient_phones"] + seed["patient_emails"])
            )
        )
        db.execute(delete(InAppNotification).where(InAppNotification.clinic_id == seed["clinic_id"]))
        db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == seed["clinic_id"]))
        db.execute(delete(QueueSession).where(QueueSession.clinic_id == seed["clinic_id"]))
        db.execute(delete(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id == seed["doctor_id"]))
        db.execute(delete(ClinicDoctor).where(ClinicDoctor.id == seed["doctor_id"]))
        db.execute(delete(DoctorAccount).where(DoctorAccount.id == seed["doctor_account_id"]))
        db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == seed["clinic_id"]))
        db.execute(delete(PatientAccount).where(PatientAccount.id.in_(seed["patient_ids"])))
        db.commit()


def test_active_session_guard_for_live_token_progression_actions(monkeypatch):
    """start_consultation, missed, late_insert (and direct complete on checked_in) require a started active session."""
    suffix = secrets.token_hex(4)
    for target in (messaging_service, notification_service):
        monkeypatch.setattr(
            target,
            "send_template_email",
            lambda db, **kw: DeliveryResult(attempted=True, sent=True),
        )
        monkeypatch.setattr(
            target,
            "send_template_sms",
            lambda db, **kw: DeliveryResult(attempted=True, sent=True),
        )

    with SessionLocal() as db:
        seed = _seed_clinic_doctor_and_tokens(db, suffix=suffix, num_tokens=5)

    try:
        clinic_client = TestClient(app)
        _login_clinic(clinic_client, seed["clinic_phone"], seed["clinic_password"])

        doctor_client = TestClient(app)
        _login_doctor(doctor_client, seed["doctor_phone"], seed["doctor_password"])

        b1, b2, b3, b4, b5 = [str(x) for x in seed["booking_ids"]]

        # 1. Not Started state: progression actions rejected in both portals
        for payload in (
            {"action": "start_consultation"},
            {"action": "missed"},
            {"action": "late_insert", "targetPosition": 1},
            {"action": "complete"},
        ):
            r_clinic = clinic_client.post(f"/api/clinic-portal/queue/tokens/{b1}/action", json=payload)
            assert r_clinic.status_code == 400, f"Clinic {payload} unexpectedly returned {r_clinic.status_code}: {r_clinic.text}"
            assert r_clinic.json()["code"] == "QUEUE_NOT_ACTIVE"

            r_doc = doctor_client.post(f"/api/doctor-portal/queue/tokens/{b1}/action", json=payload)
            assert r_doc.status_code == 400, f"Doctor {payload} unexpectedly returned {r_doc.status_code}: {r_doc.text}"
            assert r_doc.json()["code"] == "QUEUE_NOT_ACTIVE"

        # Arrived, Reschedule, and Cancel remain allowed while Not Started
        r_arr = clinic_client.post(f"/api/clinic-portal/queue/tokens/{b3}/action", json={"action": "arrived"})
        assert r_arr.status_code == 200, r_arr.text
        assert r_arr.json()["token"]["status"] == "checked_in"

        r_resched = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{b4}/reschedule",
            json={
                "bookingDate": seed["tomorrow"].isoformat(),
                "slotId": str(seed["slot_tomorrow_id"]),
                "reason": "Patient requested next day",
            },
        )
        assert r_resched.status_code == 200, r_resched.text

        r_cancel = doctor_client.post(
            f"/api/doctor-portal/queue/tokens/{b5}/action",
            json={"action": "cancel", "reason": "Patient cancelled"},
        )
        assert r_cancel.status_code == 200, r_cancel.text

        # 2. Start Queue -> progression actions now succeed
        r_start = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "start",
            },
        )
        assert r_start.status_code == 200, r_start.text

        r_in = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{b1}/action",
            json={"action": "start_consultation"},
        )
        assert r_in.status_code == 200, r_in.text
        assert r_in.json()["token"]["status"] == "in_consultation"

        # 3. Pause Queue -> progression on waiting tokens blocked, but completing already in_consultation b1 succeeds
        r_pause = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "pause",
                "reason": "Short break",
            },
        )
        assert r_pause.status_code == 200, r_pause.text

        for payload in (
            {"action": "missed"},
            {"action": "late_insert", "targetPosition": 1},
            {"action": "complete"},
        ):
            r_blk = clinic_client.post(f"/api/clinic-portal/queue/tokens/{b2}/action", json=payload)
            assert r_blk.status_code == 400
            assert r_blk.json()["code"] == "QUEUE_NOT_ACTIVE"

        # Completing already in-consultation b1 succeeds while paused
        r_out = doctor_client.post(
            f"/api/doctor-portal/queue/tokens/{b1}/action",
            json={"action": "complete"},
        )
        assert r_out.status_code == 200, r_out.text
        assert r_out.json()["token"]["status"] == "completed"

        # Now start_consultation on b2 while still paused is blocked
        r_in_paused = doctor_client.post(
            f"/api/doctor-portal/queue/tokens/{b2}/action",
            json={"action": "start_consultation"},
        )
        assert r_in_paused.status_code == 400
        assert r_in_paused.json()["code"] == "QUEUE_NOT_ACTIVE"

        # 4. Stop Queue -> progression blocked
        r_stop = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "stop",
                "reason": "Doctor unavailable",
                "cancelMode": "none",
            },
        )
        assert r_stop.status_code == 200, r_stop.text
        r_in_stopped = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{b2}/action",
            json={"action": "start_consultation"},
        )
        assert r_in_stopped.status_code == 400
        assert r_in_stopped.json()["code"] == "QUEUE_NOT_ACTIVE"

        # 5. End Queue -> progression blocked
        r_end = doctor_client.post(
            "/api/doctor-portal/queue/session/status",
            json={
                "clinicDoctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "end",
                "reason": "OPD finished",
                "cancelMode": "none",
            },
        )
        assert r_end.status_code == 200, r_end.text
        r_in_ended = doctor_client.post(
            f"/api/doctor-portal/queue/tokens/{b2}/action",
            json={"action": "start_consultation"},
        )
        assert r_in_ended.status_code == 400
        assert r_in_ended.json()["code"] == "QUEUE_NOT_ACTIVE"

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
    finally:
        _cleanup_seed(seed)


def test_stop_and_end_queue_cancel_all_selected_and_none_with_isolated_sms(monkeypatch):
    """Stop/End with all, selected, or none cancels matching waiting tokens and queues non-duplicate SMS/email alerts."""
    suffix = secrets.token_hex(4)
    sent_sms: list[dict] = []
    sent_email: list[dict] = []

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict, **kwargs):
        sent_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict, **kwargs):
        sent_email.append({"template_key": template_key, "to_email": to_email, "variables": dict(variables)})
        return DeliveryResult(attempted=True, sent=True)

    for target in (messaging_service, notification_service):
        monkeypatch.setattr(target, "send_template_sms", fake_send_sms)
        monkeypatch.setattr(target, "send_template_email", fake_send_email)

    orig_tpl_states: dict[tuple[str, str], bool] = {}
    prev_smtp = None
    prev_sms = None
    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_smtp = smtp_row.enabled if smtp_row else None
        prev_sms = sms_row.enabled if sms_row else None
        if smtp_row:
            smtp_row.enabled = True
        if sms_row:
            sms_row.enabled = True
        for ch, key in (
            ("sms", "appointment_cancelled_by_clinic"),
            ("email", "appointment_cancelled_by_clinic"),
            ("sms", "opd_session_status_changed"),
            ("email", "opd_session_status_changed"),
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
        db.commit()

        seed = _seed_clinic_doctor_and_tokens(db, suffix=suffix, num_tokens=4)

    try:
        clinic_client = TestClient(app)
        _login_clinic(clinic_client, seed["clinic_phone"], seed["clinic_password"])

        doctor_client = TestClient(app)
        _login_doctor(doctor_client, seed["doctor_phone"], seed["doctor_password"])

        b1, b2, b3, b4 = [str(x) for x in seed["booking_ids"]]
        p1_phone, p2_phone, p3_phone, p4_phone = seed["patient_phones"]

        # Start queue and put b1 into consultation so we verify in_consultation is NOT cancelled by bulk cancel
        assert clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "start",
            },
        ).status_code == 200
        assert clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{b1}/action",
            json={"action": "start_consultation"},
        ).status_code == 200
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        sent_sms.clear()
        sent_email.clear()

        # Validation: pause rejects cancelMode="all"
        r_bad_pause = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "pause",
                "reason": "Tea break",
                "cancelMode": "all",
            },
        )
        assert r_bad_pause.status_code == 400
        assert r_bad_pause.json()["code"] == "CANCEL_MODE_NOT_ALLOWED"

        # Validation: stop with cancelMode="selected" and empty list rejects
        r_bad_sel = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "stop",
                "reason": "Doctor called away",
                "cancelMode": "selected",
                "cancelBookingIds": [],
            },
        )
        assert r_bad_sel.status_code == 400
        assert r_bad_sel.json()["code"] == "CANCEL_SELECTION_REQUIRED"

        # 1. Stop Queue with cancelMode="selected" -> cancel ONLY b2; b3 & b4 stay waiting and get reindexed
        r_stop_sel = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "stop",
                "reason": "Emergency surgery",
                "cancelMode": "selected",
                "cancelBookingIds": [b2],
            },
        )
        assert r_stop_sel.status_code == 200, r_stop_sel.text
        stop_body = r_stop_sel.json()
        assert stop_body["session"]["status"] == "stopped"
        assert stop_body["cancelledCount"] == 1
        assert stop_body["cancelledTokenCodes"] == ["G-02"]

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        # Verify b2 received ONLY appointment_cancelled_by_clinic (no duplicate opd_session_status_changed)
        b2_sms_keys = [m["template_key"] for m in sent_sms if m["to_phone"] == p2_phone]
        assert b2_sms_keys == ["appointment_cancelled_by_clinic"]
        assert sent_sms[0]["variables"]["reason"] == "Emergency surgery"

        # Verify b3 & b4 received ONLY opd_session_status_changed (not cancelled)
        b3_sms_keys = [m["template_key"] for m in sent_sms if m["to_phone"] == p3_phone]
        b4_sms_keys = [m["template_key"] for m in sent_sms if m["to_phone"] == p4_phone]
        assert b3_sms_keys == ["opd_session_status_changed"]
        assert b4_sms_keys == ["opd_session_status_changed"]

        with SessionLocal() as db:
            db_b1 = db.get(QueueBooking, uuid.UUID(b1))
            db_b2 = db.get(QueueBooking, uuid.UUID(b2))
            db_b3 = db.get(QueueBooking, uuid.UUID(b3))
            db_b4 = db.get(QueueBooking, uuid.UUID(b4))
            assert db_b1.status == "in_consultation"
            assert db_b2.status == "cancelled"
            assert db_b2.cancel_reason == "Emergency surgery"
            assert db_b3.status == "booked"
            assert db_b4.status == "booked"
            # b1 is in_consultation (pos 1), so remaining waiting tokens b3 & b4 reindex to 2 and 3
            assert db_b3.queue_position == 2
            assert db_b4.queue_position == 3

        sent_sms.clear()
        sent_email.clear()

        # 2. End Queue from Doctor Portal with cancelMode="all" -> cancels remaining b3 & b4, leaves in_consultation b1 untouched
        r_end_all = doctor_client.post(
            "/api/doctor-portal/queue/session/status",
            json={
                "clinicDoctorId": str(seed["doctor_id"]),
                "bookingDate": seed["today"].isoformat(),
                "slotId": str(seed["slot_today_id"]),
                "action": "end",
                "reason": "Clinic closed early",
                "cancelMode": "all",
            },
        )
        assert r_end_all.status_code == 200, r_end_all.text
        end_body = r_end_all.json()
        assert end_body["session"]["status"] == "ended"
        assert end_body["cancelledCount"] == 2
        assert set(end_body["cancelledTokenCodes"]) == {"G-03", "G-04"}

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

        # Verify b3 and b4 received appointment_cancelled_by_clinic SMS and NO opd_session_status_changed
        cancelled_sms_phones = {
            m["to_phone"] for m in sent_sms if m["template_key"] == "appointment_cancelled_by_clinic"
        }
        status_sms_phones = {
            m["to_phone"] for m in sent_sms if m["template_key"] == "opd_session_status_changed"
        }
        assert cancelled_sms_phones == {p3_phone, p4_phone}
        assert status_sms_phones == set()
        assert p1_phone not in cancelled_sms_phones

        with SessionLocal() as db:
            db_b1 = db.get(QueueBooking, uuid.UUID(b1))
            db_b3 = db.get(QueueBooking, uuid.UUID(b3))
            db_b4 = db.get(QueueBooking, uuid.UUID(b4))
            assert db_b1.status == "in_consultation"
            assert db_b3.status == "cancelled"
            assert db_b3.cancel_reason == "Clinic closed early"
            assert db_b4.status == "cancelled"
            assert db_b4.cancel_reason == "Clinic closed early"
    finally:
        with SessionLocal() as db:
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
                if tpl:
                    tpl.is_active = orig
            db.commit()
        _cleanup_seed(seed)
