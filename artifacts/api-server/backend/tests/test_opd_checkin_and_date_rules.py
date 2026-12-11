"""Tests enforcing OPD check-in requirements and future-date queue/session guards."""

from datetime import timedelta
from pathlib import Path
import sys
import uuid

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    DoctorAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.security import hash_password  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402


def _setup_clinic_and_doctor():
    """Create a clinic, accepted doctor account, and slots for yesterday, today, and tomorrow (IST)."""
    suffix = uuid.uuid4().hex[:8]
    clinic_phone = f"+9191{int(suffix[:8], 16) % 100000000:08d}"
    doctor_phone = f"+9192{int(suffix[:8], 16) % 100000000:08d}"
    password = "TestPassword@123"

    today = today_ist()
    yesterday = today - timedelta(days=1)
    tomorrow = today + timedelta(days=1)

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Guard Test Clinic {suffix}",
            slug=f"guard-test-clinic-{suffix}",
            clinic_type="individual",
            phone=clinic_phone,
            email=f"clinic-{suffix}@example.com",
            city="Mumbai",
            state="Maharashtra",
            pincode="400001",
            status="active",
            password_hash=hash_password(password),
        )
        db.add(clinic)
        db.flush()

        doc_account = DoctorAccount(
            full_name=f"Dr. Guard {suffix}",
            phone=doctor_phone,
            email=f"doc-{suffix}@example.com",
            password_hash=hash_password(password),
            status="active",
            phone_verified_at=utcnow(),
            activated_at=utcnow(),
        )
        db.add(doc_account)
        db.flush()

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name=f"Dr. Guard {suffix}",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
            doctor_account_id=doc_account.id,
            portal_link_status="accepted",
            phone=doctor_phone,
            email=f"doc-{suffix}@example.com",
        )
        db.add(doctor)
        db.flush()

        slots_by_label: dict[str, uuid.UUID] = {}
        for label, d in (("yesterday", yesterday), ("today", today), ("tomorrow", tomorrow)):
            slot = ClinicDoctorSlot(
                doctor_id=doctor.id,
                day_of_week=VALID_DAYS[d.weekday()],
                start_time="09:00",
                end_time="12:00",
                label=f"{label.title()} OPD",
            )
            db.add(slot)
            db.flush()
            slots_by_label[label] = slot.id

        db.commit()
        ids = {
            "clinic_id": clinic.id,
            "doctor_id": doctor.id,
            "doc_account_id": doc_account.id,
            "clinic_phone": clinic_phone,
            "doctor_phone": doctor_phone,
            "password": password,
            "today": today,
            "yesterday": yesterday,
            "tomorrow": tomorrow,
            "slot_yesterday": str(slots_by_label["yesterday"]),
            "slot_today": str(slots_by_label["today"]),
            "slot_tomorrow": str(slots_by_label["tomorrow"]),
        }
    return ids


def _cleanup(ids: dict) -> None:
    with SessionLocal() as db:
        db.query(QueueBooking).filter(QueueBooking.clinic_id == ids["clinic_id"]).delete()
        db.query(QueueSession).filter(QueueSession.clinic_id == ids["clinic_id"]).delete()
        db.query(ClinicDoctorSlot).filter(ClinicDoctorSlot.doctor_id == ids["doctor_id"]).delete()
        db.query(ClinicDoctor).filter(ClinicDoctor.id == ids["doctor_id"]).delete()
        db.query(DoctorAccount).filter(DoctorAccount.id == ids["doc_account_id"]).delete()
        db.query(ClinicRegistration).filter(ClinicRegistration.id == ids["clinic_id"]).delete()
        db.commit()


def _login_clients(ids: dict):
    clinic_client = TestClient(app)
    c_res = clinic_client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": ids["clinic_phone"], "password": ids["password"]},
    )
    assert c_res.status_code == 200, c_res.text
    clinic_csrf = c_res.json()["csrfToken"]

    doc_client = TestClient(app)
    d_res = doc_client.post(
        "/api/doctor-auth/login",
        json={"phone": ids["doctor_phone"], "password": ids["password"], "rememberMe": False},
    )
    assert d_res.status_code == 200, d_res.text
    doc_csrf = d_res.json()["csrfToken"]

    return clinic_client, clinic_csrf, doc_client, doc_csrf


def _isolate_notifications(monkeypatch):
    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", lambda batch: True)
    monkeypatch.setattr(
        notification_service,
        "dispatch_template_notifications",
        lambda *a, **kw: None,
    )


def test_checkin_required_before_start_or_complete_in_both_portals(monkeypatch):
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: ids["today"])
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "09:30")
    try:
        clinic_client, clinic_csrf, doc_client, doc_csrf = _login_clients(ids)
        today_iso = ids["today"].isoformat()

        def _create_booked(name: str, phone: str) -> dict:
            res = clinic_client.post(
                "/api/clinic-portal/queue/tokens",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": today_iso,
                    "slotId": ids["slot_today"],
                    "bookingSource": "phone",
                    "patientName": name,
                    "patientPhone": phone,
                    "markArrived": False,
                },
            )
            assert res.status_code == 201, res.text
            return res.json()["token"]

        t1 = _create_booked("Booked One", "9876500001")
        t2 = _create_booked("Booked Two", "9876500002")
        t3 = _create_booked("Missed Three", "9876500003")
        t4 = _create_booked("Missing Timestamp Four", "9876500004")

        start_session_res = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": today_iso,
                "slotId": ids["slot_today"],
                "action": "start",
            },
        )
        assert start_session_res.status_code == 200, start_session_res.text

        # 1. Booked token cannot be started or completed from Clinic Portal or Doctor Portal
        for act in ("start_consultation", "complete"):
            c_res = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": act},
            )
            assert c_res.status_code == 400, c_res.text
            assert c_res.json()["code"] == "CHECK_IN_REQUIRED"

            d_res = doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": act},
            )
            assert d_res.status_code == 400, d_res.text
            assert d_res.json()["code"] == "CHECK_IN_REQUIRED"

        # 2. Check in t1 -> start consultation -> complete succeeds
        arr_res = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "arrived"},
        )
        assert arr_res.status_code == 200, arr_res.text
        assert arr_res.json()["token"]["status"] == "checked_in"

        start_res = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "start_consultation"},
        )
        assert start_res.status_code == 200, start_res.text
        assert start_res.json()["token"]["status"] == "in_consultation"

        comp_res = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "complete"},
        )
        assert comp_res.status_code == 200, comp_res.text
        assert comp_res.json()["token"]["status"] == "completed"

        # 3. Check in t2 -> direct complete (without start_consultation) succeeds
        assert (
            clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "arrived"},
            ).status_code
            == 200
        )
        direct_comp = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "complete"},
        )
        assert direct_comp.status_code == 200, direct_comp.text
        assert direct_comp.json()["token"]["status"] == "completed"

        # 4. Missed token cannot be started or completed until checked in
        miss_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "missed"},
        )
        assert miss_res.status_code == 200, miss_res.text
        assert miss_res.json()["token"]["status"] == "missed"

        for act in ("start_consultation", "complete"):
            bad = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": act},
            )
            assert bad.status_code == 400, bad.text
            assert bad.json()["code"] == "CHECK_IN_REQUIRED"

        # Check in missed token -> direct complete succeeds
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "arrived"},
            ).status_code
            == 200
        )
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )

        # 5. Token with checked_in status but missing checked_in_at timestamp is rejected on complete
        with SessionLocal() as db:
            row = db.get(QueueBooking, uuid.UUID(t4["id"]))
            assert row is not None
            row.status = "checked_in"
            row.checked_in_at = None
            db.commit()

        no_ts_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t4['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "complete"},
        )
        assert no_ts_res.status_code == 400, no_ts_res.text
        assert no_ts_res.json()["code"] == "CHECK_IN_REQUIRED"
    finally:
        _cleanup(ids)


def test_future_date_blocks_live_actions_and_session_controls_but_allows_cancel_and_past_date(monkeypatch):
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
    try:
        clinic_client, clinic_csrf, doc_client, doc_csrf = _login_clients(ids)
        tomorrow_iso = ids["tomorrow"].isoformat()
        yesterday_iso = ids["yesterday"].isoformat()

        # 1. Creating scheduled bookings on a future date still works
        f1_res = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": tomorrow_iso,
                "slotId": ids["slot_tomorrow"],
                "bookingSource": "phone",
                "patientName": "Future Patient One",
                "patientPhone": "9876511111",
                "markArrived": False,
            },
        )
        assert f1_res.status_code == 201, f1_res.text
        f1 = f1_res.json()["token"]

        f2_res = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": tomorrow_iso,
                "slotId": ids["slot_tomorrow"],
                "bookingSource": "phone",
                "patientName": "Future Patient Two",
                "patientPhone": "9876511112",
                "markArrived": False,
            },
        )
        assert f2_res.status_code == 201, f2_res.text
        f2 = f2_res.json()["token"]

        # 2. All non-cancel token progression actions are blocked on future dates (both portals)
        progression_payloads = [
            {"action": "arrived"},
            {"action": "start_consultation"},
            {"action": "complete"},
            {"action": "missed"},
            {"action": "late_insert", "targetPosition": 1},
        ]
        for payload in progression_payloads:
            c_res = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{f1['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json=payload,
            )
            assert c_res.status_code == 400, (payload, c_res.text)
            assert c_res.json()["code"] == "FUTURE_DATE_ACTION_NOT_ALLOWED"

            d_res = doc_client.post(
                f"/api/doctor-portal/queue/tokens/{f1['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json=payload,
            )
            assert d_res.status_code == 400, (payload, d_res.text)
            assert d_res.json()["code"] == "FUTURE_DATE_ACTION_NOT_ALLOWED"

        # 3. All OPD session controls are blocked on future dates (both portals)
        session_actions = [
            ("start", None),
            ("pause", "Break"),
            ("resume", None),
            ("stop", "Closing"),
            ("end", "Done"),
        ]
        for act, reason in session_actions:
            c_body = {
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": tomorrow_iso,
                "slotId": ids["slot_tomorrow"],
                "action": act,
            }
            if reason:
                c_body["reason"] = reason
            c_sres = clinic_client.post(
                "/api/clinic-portal/queue/session/status",
                headers={"X-CSRF-Token": clinic_csrf},
                json=c_body,
            )
            assert c_sres.status_code == 400, (act, c_sres.text)
            assert c_sres.json()["code"] == "FUTURE_DATE_ACTION_NOT_ALLOWED"

            d_body = {
                "clinicDoctorId": str(ids["doctor_id"]),
                "bookingDate": tomorrow_iso,
                "slotId": ids["slot_tomorrow"],
                "action": act,
            }
            if reason:
                d_body["reason"] = reason
            d_sres = doc_client.post(
                "/api/doctor-portal/queue/session/status",
                headers={"X-CSRF-Token": doc_csrf},
                json=d_body,
            )
            assert d_sres.status_code == 400, (act, d_sres.text)
            assert d_sres.json()["code"] == "FUTURE_DATE_ACTION_NOT_ALLOWED"

        # 4. Cancelling future-date tokens still succeeds in both portals
        c_cancel = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{f1['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "cancel", "reason": "Patient requested cancellation"},
        )
        assert c_cancel.status_code == 200, c_cancel.text
        assert c_cancel.json()["token"]["status"] == "cancelled"

        d_cancel = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{f2['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "cancel", "reason": "Rescheduling"},
        )
        assert d_cancel.status_code == 200, d_cancel.text
        assert d_cancel.json()["token"]["status"] == "cancelled"

        # 5. Past-date OPD actions and session controls remain allowed
        with SessionLocal() as db:
            past_booking = QueueBooking(
                clinic_id=ids["clinic_id"],
                doctor_id=ids["doctor_id"],
                slot_id=uuid.UUID(ids["slot_yesterday"]),
                booking_date=ids["yesterday"],
                slot_start_time="09:00",
                slot_end_time="12:00",
                slot_label="Yesterday OPD",
                booking_source="phone",
                token_number=1,
                token_code="T-01",
                queue_position=1,
                patient_name="Past Patient",
                patient_phone="+919876522222",
                avg_consultation_minutes=15,
                tentative_time="09:00",
                recommended_arrival_time="08:50",
                status="booked",
                created_at=utcnow(),
                updated_at=utcnow(),
            )
            db.add(past_booking)
            db.commit()
            past_booking_id = str(past_booking.id)

        past_start_sess = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": yesterday_iso,
                "slotId": ids["slot_yesterday"],
                "action": "start",
            },
        )
        assert past_start_sess.status_code == 200, past_start_sess.text

        for act in ("arrived", "start_consultation", "complete"):
            p_act = doc_client.post(
                f"/api/doctor-portal/queue/tokens/{past_booking_id}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": act},
            )
            assert p_act.status_code == 200, (act, p_act.text)
    finally:
        _cleanup(ids)
