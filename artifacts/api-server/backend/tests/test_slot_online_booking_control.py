"""
Tests for per-slot patient online booking controls:
- Weekly recurring onlineBookingEnabled toggle on ClinicDoctorSlot (default True)
  across Clinic Portal, Doctor Portal, and Super Admin APIs.
- Per-date Stop / Reopen Online Booking override on QueueSession for today and
  upcoming dates without altering OPD queue status or cancelling existing tokens.
- Public availability & booking enforcement (409 ONLINE_BOOKING_CLOSED) while
  keeping manual reception walk-in / phone bookings open.
- Reopening online booking restores public availability and booking immediately.
"""

import secrets
import sys
import uuid
from datetime import timedelta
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
    AdminUser,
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
from app.services import clinic_queue_service, patient_booking_service  # noqa: E402
from app.services.patient_booking_service import (  # noqa: E402
    VALID_DAYS,
    resolve_slot_online_booking_state,
    today_ist,
)


def test_resolve_slot_online_booking_state_precedence():
    slot_on = SimpleNamespace(online_booking_enabled=True)
    slot_off = SimpleNamespace(online_booking_enabled=False)

    # No session -> inherits weekly default
    assert resolve_slot_online_booking_state(slot_on, None)["onlineBookingEnabled"] is True
    assert resolve_slot_online_booking_state(slot_off, None)["onlineBookingEnabled"] is False

    # Session with override=None -> inherits weekly default
    sess_none = SimpleNamespace(
        online_booking_enabled_override=None,
        online_booking_closed_reason=None,
        online_booking_updated_at=None,
    )
    assert resolve_slot_online_booking_state(slot_on, sess_none)["onlineBookingEnabled"] is True
    assert resolve_slot_online_booking_state(slot_off, sess_none)["onlineBookingEnabled"] is False

    # Session override=False overrides weekly True and exposes reason
    sess_closed = SimpleNamespace(
        online_booking_enabled_override=False,
        online_booking_closed_reason="Walk-in rush today",
        online_booking_updated_at=utcnow(),
    )
    state_closed = resolve_slot_online_booking_state(slot_on, sess_closed)
    assert state_closed["onlineBookingEnabled"] is False
    assert state_closed["onlineBookingWeeklyDefault"] is True
    assert state_closed["onlineBookingOverride"] is False
    assert state_closed["onlineBookingClosedReason"] == "Walk-in rush today"

    # Session override=True overrides weekly False and clears reason
    sess_reopened = SimpleNamespace(
        online_booking_enabled_override=True,
        online_booking_closed_reason="Old reason",
        online_booking_updated_at=utcnow(),
    )
    state_reopened = resolve_slot_online_booking_state(slot_off, sess_reopened)
    assert state_reopened["onlineBookingEnabled"] is True
    assert state_reopened["onlineBookingWeeklyDefault"] is False
    assert state_reopened["onlineBookingOverride"] is True
    assert state_reopened["onlineBookingClosedReason"] is None


def test_slot_online_booking_end_to_end_lifecycle(monkeypatch):
    # Isolate outbound messaging transports
    monkeypatch.setattr(
        clinic_queue_service, "enqueue_template_notifications", lambda *a, **kw: False
    )
    monkeypatch.setattr(
        patient_booking_service, "enqueue_template_notifications", lambda *a, **kw: False
    )

    unique = secrets.token_hex(4)
    tomorrow = today_ist() + timedelta(days=1)
    yesterday = today_ist() - timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]
    yesterday_dow = VALID_DAYS[yesterday.weekday()]

    clinic_id = uuid.uuid4()
    doctor_id = uuid.uuid4()
    doctor_account_id = uuid.uuid4()
    patient_id = uuid.uuid4()
    slot_open_id = uuid.uuid4()
    slot_closed_id = uuid.uuid4()
    slot_yesterday_id = uuid.uuid4()

    clinic_slug = f"ob-ctrl-{unique}"
    clinic_email = f"clinic-ob-{unique}@example.com"
    clinic_phone = f"+9198{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9197{secrets.randbelow(90000000) + 10000000}"
    patient_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"
    walkin_phone = f"+9195{secrets.randbelow(90000000) + 10000000}"
    password = "TestPassword!123"

    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            id=clinic_id,
            clinic_name=f"Online Booking Test Clinic {unique}",
            slug=clinic_slug,
            clinic_type="individual",
            phone=clinic_phone,
            email=clinic_email,
            password_hash=hash_password(password),
            pincode="400001",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="101 Test St",
            status="active",
        )
        db.add(clinic)
        db.flush()

        doc_acct = DoctorAccount(
            id=doctor_account_id,
            full_name=f"Dr. Online Control {unique}",
            phone=doctor_phone,
            email=f"doc-ob-{unique}@example.com",
            password_hash=hash_password(password),
            status="active",
        )
        db.add(doc_acct)
        db.flush()

        doctor = ClinicDoctor(
            id=doctor_id,
            clinic_id=clinic_id,
            doctor_account_id=doctor_account_id,
            portal_link_status="accepted",
            full_name=f"Online Control {unique}",
            salutation="Dr.",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
            clinic_days=[tomorrow_dow],
            clinic_start_time="09:00",
            clinic_end_time="20:00",
        )
        db.add(doctor)
        db.flush()

        slot_open = ClinicDoctorSlot(
            id=slot_open_id,
            doctor_id=doctor_id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="12:00",
            label="Morning",
            display_order=0,
            online_booking_enabled=True,
        )
        slot_closed = ClinicDoctorSlot(
            id=slot_closed_id,
            doctor_id=doctor_id,
            day_of_week=tomorrow_dow,
            start_time="17:00",
            end_time="20:00",
            label="Evening",
            display_order=1,
            online_booking_enabled=False,
        )
        db.add_all([slot_open, slot_closed])
        if yesterday_dow != tomorrow_dow:
            db.add(
                ClinicDoctorSlot(
                    id=slot_yesterday_id,
                    doctor_id=doctor_id,
                    day_of_week=yesterday_dow,
                    start_time="09:00",
                    end_time="12:00",
                    label="Past",
                    display_order=0,
                    online_booking_enabled=True,
                )
            )

        patient = PatientAccount(
            id=patient_id,
            phone=patient_phone,
            full_name="Online Patient",
            status="active",
        )
        db.add(patient)
        db.commit()

        # Create a signed-in patient session token directly for public booking tests
        from app.security import ClientMetadata

        meta = ClientMetadata(
            ip_address="127.0.0.1",
            user_agent="pytest",
            device_name="pytest",
            browser="pytest",
            operating_system="Linux",
        )
        p_sess, p_raw_token = patient_booking_service._create_patient_session(
            db, patient=patient, remember_me=False, metadata=meta
        )
        db.commit()
        p_csrf = p_sess.csrf_token

        with TestClient(app) as client:
            # 1. Login as clinic
            login_res = client.post(
                "/api/clinic-portal/auth/login",
                json={"identifier": clinic_email, "password": password},
            )
            assert login_res.status_code == 200, login_res.text
            clinic_csrf = client.cookies.get("digiq_clinic_csrf_token")
            clinic_headers = {"X-CSRF-Token": clinic_csrf}

            # 2. Verify weekly slot serialization includes onlineBookingEnabled
            docs_res = client.get("/api/clinic-portal/doctors")
            assert docs_res.status_code == 200
            doc_item = next(d for d in docs_res.json()["doctors"] if d["id"] == str(doctor_id))
            slots_by_id = {s["id"]: s for s in doc_item["slots"]}
            assert slots_by_id[str(slot_open_id)]["onlineBookingEnabled"] is True
            assert slots_by_id[str(slot_closed_id)]["onlineBookingEnabled"] is False

            # 3. Verify public availability reflects weekly default:
            #    slot_open is bookable, slot_closed has isOnlineBookingClosed=True & isBookable=False
            avail_res = client.get(
                f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability?days=3"
            )
            assert avail_res.status_code == 200, avail_res.text
            tmrw_day = next(
                d for d in avail_res.json()["days"] if d["date"] == tomorrow.isoformat()
            )
            avail_by_id = {s["id"]: s for s in tmrw_day["slots"]}
            assert avail_by_id[str(slot_open_id)]["onlineBookingEnabled"] is True
            assert avail_by_id[str(slot_open_id)]["isOnlineBookingClosed"] is False
            assert avail_by_id[str(slot_open_id)]["isBookable"] is True

            assert avail_by_id[str(slot_closed_id)]["onlineBookingEnabled"] is False
            assert avail_by_id[str(slot_closed_id)]["isOnlineBookingClosed"] is True
            assert avail_by_id[str(slot_closed_id)]["isUnavailable"] is False
            assert avail_by_id[str(slot_closed_id)]["isBookable"] is False

            # 4. Direct public booking on weekly-closed slot is rejected with 409 ONLINE_BOOKING_CLOSED
            patient_client = TestClient(app)
            patient_client.cookies.set("digiq_patient_session", p_raw_token)
            patient_client.cookies.set("digiq_patient_csrf_token", p_csrf)
            book_closed_res = patient_client.post(
                f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
                headers={"X-CSRF-Token": p_csrf},
                json={
                    "bookingDate": tomorrow.isoformat(),
                    "slotId": str(slot_closed_id),
                    "patientName": "Online Patient",
                },
            )
            assert book_closed_res.status_code == 409, book_closed_res.text
            assert book_closed_res.json()["code"] == "ONLINE_BOOKING_CLOSED"

            # 5. Stop online booking for slot_open on tomorrow with a reason via Clinic Portal
            stop_res = client.post(
                "/api/clinic-portal/queue/session/online-booking",
                headers=clinic_headers,
                json={
                    "doctorId": str(doctor_id),
                    "bookingDate": tomorrow.isoformat(),
                    "slotId": str(slot_open_id),
                    "enabled": False,
                    "reason": "Heavy walk-in rush",
                },
            )
            assert stop_res.status_code == 200, stop_res.text
            stop_session = stop_res.json()["session"]
            assert stop_session["status"] == "active"
            assert stop_session["isStarted"] is False
            assert stop_session["onlineBookingEnabled"] is False
            assert stop_session["onlineBookingOverride"] is False
            assert stop_session["onlineBookingClosedReason"] == "Heavy walk-in rush"

            # 6. Past date override is rejected with 400 PAST_DATE_NOT_ALLOWED
            past_res = client.post(
                "/api/clinic-portal/queue/session/online-booking",
                headers=clinic_headers,
                json={
                    "doctorId": str(doctor_id),
                    "bookingDate": yesterday.isoformat(),
                    "slotId": str(slot_yesterday_id if yesterday_dow != tomorrow_dow else slot_open_id),
                    "enabled": False,
                },
            )
            assert past_res.status_code == 400
            assert past_res.json()["code"] == "PAST_DATE_NOT_ALLOWED"

            # 7. Public availability now shows slot_open as Online Booking Closed with reason
            avail_after_stop = client.get(
                f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/availability?days=3"
            )
            tmrw_after_stop = next(
                d for d in avail_after_stop.json()["days"] if d["date"] == tomorrow.isoformat()
            )
            open_slot_after_stop = next(
                s for s in tmrw_after_stop["slots"] if s["id"] == str(slot_open_id)
            )
            assert open_slot_after_stop["isOnlineBookingClosed"] is True
            assert open_slot_after_stop["isBookable"] is False
            assert open_slot_after_stop["onlineBookingClosedReason"] == "Heavy walk-in rush"

            # 8. Manual reception walk-in booking STILL succeeds on the online-closed slot!
            manual_res = client.post(
                "/api/clinic-portal/queue/tokens",
                headers=clinic_headers,
                json={
                    "doctorId": str(doctor_id),
                    "bookingDate": tomorrow.isoformat(),
                    "slotId": str(slot_open_id),
                    "bookingSource": "walk_in",
                    "patientName": "Walk-in Patient",
                    "patientPhone": walkin_phone,
                },
            )
            assert manual_res.status_code == 201, manual_res.text
            assert manual_res.json()["token"]["bookingSource"] == "walk_in"

            # 9. Doctor Portal can reopen the weekly-closed slot for tomorrow via per-date override
            doc_client = TestClient(app)
            doc_login = doc_client.post(
                "/api/doctor-auth/login",
                json={"phone": doctor_phone, "password": password},
            )
            assert doc_login.status_code == 200, doc_login.text
            doc_csrf = doc_client.cookies.get("digiq_doctor_csrf_token")
            reopen_res = doc_client.post(
                "/api/doctor-portal/queue/session/online-booking",
                headers={"X-CSRF-Token": doc_csrf},
                json={
                    "clinicDoctorId": str(doctor_id),
                    "bookingDate": tomorrow.isoformat(),
                    "slotId": str(slot_closed_id),
                    "enabled": True,
                },
            )
            assert reopen_res.status_code == 200, reopen_res.text
            reopen_sess = reopen_res.json()["session"]
            assert reopen_sess["onlineBookingEnabled"] is True
            assert reopen_sess["onlineBookingWeeklyDefault"] is False
            assert reopen_sess["onlineBookingOverride"] is True

            # 10. Public booking on the reopened slot now succeeds!
            book_reopened_res = patient_client.post(
                f"/api/patient/public/{clinic_slug}/doctors/{doctor_id}/book",
                headers={"X-CSRF-Token": p_csrf},
                json={
                    "bookingDate": tomorrow.isoformat(),
                    "slotId": str(slot_closed_id),
                    "patientName": "Online Patient",
                },
            )
            assert book_reopened_res.status_code == 201, book_reopened_res.text

            # 11. Doctor Portal schedule update persists onlineBookingEnabled toggle
            sched_res = doc_client.put(
                f"/api/doctor-portal/clinics/{doctor_id}/schedule",
                headers={"X-CSRF-Token": doc_csrf},
                json={
                    "avgConsultationMinutes": 15,
                    "slots": [
                        {
                            "id": str(slot_open_id),
                            "dayOfWeek": tomorrow_dow,
                            "startTime": "09:00",
                            "endTime": "12:00",
                            "onlineBookingEnabled": False,
                        },
                        {
                            "id": str(slot_closed_id),
                            "dayOfWeek": tomorrow_dow,
                            "startTime": "17:00",
                            "endTime": "20:00",
                            "onlineBookingEnabled": True,
                        },
                    ],
                },
            )
            assert sched_res.status_code == 200, sched_res.text
            updated_slots = {s["id"]: s for s in sched_res.json()["slots"]}
            assert updated_slots[str(slot_open_id)]["onlineBookingEnabled"] is False
            assert updated_slots[str(slot_closed_id)]["onlineBookingEnabled"] is True
    finally:
        # Clean up all test rows
        db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
        db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
        db.execute(delete(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id == doctor_id))
        db.execute(delete(ClinicDoctor).where(ClinicDoctor.id == doctor_id))
        db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
        db.execute(delete(DoctorAccount).where(DoctorAccount.id == doctor_account_id))
        db.execute(delete(PatientAccount).where(PatientAccount.id == patient_id))
        db.commit()
        db.close()
