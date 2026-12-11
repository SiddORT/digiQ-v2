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
                start_time="00:00",
                end_time="23:59",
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
                slot_start_time="00:00",
                slot_end_time="23:59",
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


def test_earliest_arrived_sequence_ignores_arrival_timestamp_and_blocks_direct_complete(monkeypatch):
    """Example 1: tokens 1, 2, 3 arrive in order 2 -> 1 -> 3; consultations must proceed 1 -> 2 -> 3."""
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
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

        t1 = _create_booked("Token One", "9876530001")
        t2 = _create_booked("Token Two", "9876530002")
        t3 = _create_booked("Token Three", "9876530003")

        # Arrive out of order before queue starts: 2 -> 1 -> 3
        for tok in (t2, t1, t3):
            res = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{tok['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "arrived"},
            )
            assert res.status_code == 200, res.text

        # Next Up in Clinic Queue, Doctor Portal Queue, and Clinic Dashboard must pick t1 (not t2)
        c_queue = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert c_queue.status_code == 200, c_queue.text
        assert c_queue.json()["nextUp"]["id"] == t1["id"]

        d_queue = doc_client.get(
            f"/api/doctor-portal/queue/slot?clinicDoctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert d_queue.status_code == 200, d_queue.text
        assert d_queue.json()["nextUp"]["id"] == t1["id"]

        dash = clinic_client.get("/api/clinic-portal/dashboard")
        assert dash.status_code == 200, dash.text
        live_queues = dash.json().get("liveQueues", [])
        matching_dash = next((q for q in live_queues if q["slot"]["id"] == ids["slot_today"]), None)
        assert matching_dash is not None
        assert matching_dash["nextToken"]["id"] == t1["id"]

        # Start queue session
        start_sess = clinic_client.post(
            "/api/clinic-portal/queue/session/status",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": today_iso,
                "slotId": ids["slot_today"],
                "action": "start",
            },
        )
        assert start_sess.status_code == 200, start_sess.text

        # Starting or directly completing t2 or t3 must fail with 409 naming t1
        for later_tok in (t2, t3):
            for act in ("start_consultation", "complete"):
                bad = clinic_client.post(
                    f"/api/clinic-portal/queue/tokens/{later_tok['id']}/action",
                    headers={"X-CSRF-Token": clinic_csrf},
                    json={"action": act},
                )
                assert bad.status_code == 409, (later_tok["tokenCode"], act, bad.text)
                assert bad.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"
                assert t1["tokenCode"] in bad.json()["error"]

        # Start t1 -> succeeds
        s1 = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "start_consultation"},
        )
        assert s1.status_code == 200, s1.text

        # While t1 is in_consultation, direct complete on t2 must fail with 409 CONSULTATION_ALREADY_IN_PROGRESS
        bypass = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "complete"},
        )
        assert bypass.status_code == 409, bypass.text
        assert bypass.json()["code"] == "CONSULTATION_ALREADY_IN_PROGRESS"

        # Complete t1 -> succeeds
        c1 = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "complete"},
        )
        assert c1.status_code == 200, c1.text

        # Now t3 is still blocked because t2 is earlier arrived
        bad_t3 = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "start_consultation"},
        )
        assert bad_t3.status_code == 409, bad_t3.text
        assert bad_t3.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"
        assert t2["tokenCode"] in bad_t3.json()["error"]

        # Call t2 in and complete -> then t3 in and complete
        for tok in (t2, t3):
            assert (
                doc_client.post(
                    f"/api/doctor-portal/queue/tokens/{tok['id']}/action",
                    headers={"X-CSRF-Token": doc_csrf},
                    json={"action": "start_consultation"},
                ).status_code
                == 200
            )
            assert (
                doc_client.post(
                    f"/api/doctor-portal/queue/tokens/{tok['id']}/action",
                    headers={"X-CSRF-Token": doc_csrf},
                    json={"action": "complete"},
                ).status_code
                == 200
            )
    finally:
        _cleanup(ids)


def test_unarrived_earlier_token_allows_next_arrived_then_preempts_when_it_arrives(monkeypatch):
    """Example 2: tokens 3 and 2 arrive while 1 is booked -> 2 is eligible, 3 blocked; when 1 arrives, 1 becomes first."""
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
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

        t1 = _create_booked("Late One", "9876540001")
        t2 = _create_booked("Second Two", "9876540002")
        t3 = _create_booked("Third Three", "9876540003")

        # Start queue session
        assert (
            clinic_client.post(
                "/api/clinic-portal/queue/session/status",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": today_iso,
                    "slotId": ids["slot_today"],
                    "action": "start",
                },
            ).status_code
            == 200
        )

        # Before anyone arrives, nextUp falls back to first waiting token (t1, booked)
        q0 = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert q0.status_code == 200, q0.text
        assert q0.json()["nextUp"]["id"] == t1["id"]
        assert q0.json()["nextUp"]["status"] == "booked"

        # Mark t3 then t2 arrived while t1 stays booked
        for tok in (t3, t2):
            assert (
                clinic_client.post(
                    f"/api/clinic-portal/queue/tokens/{tok['id']}/action",
                    headers={"X-CSRF-Token": clinic_csrf},
                    json={"action": "arrived"},
                ).status_code
                == 200
            )

        # Next Up is now t2 (earliest arrived by sequence), and t3 is blocked
        q1 = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert q1.status_code == 200, q1.text
        assert q1.json()["nextUp"]["id"] == t2["id"]

        bad_t3 = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "start_consultation"},
        )
        assert bad_t3.status_code == 409, bad_t3.text
        assert bad_t3.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"
        assert t2["tokenCode"] in bad_t3.json()["error"]

        # Now t1 arrives before t2 is called -> t1 immediately becomes the next eligible token
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "arrived"},
            ).status_code
            == 200
        )

        q2 = doc_client.get(
            f"/api/doctor-portal/queue/slot?clinicDoctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert q2.status_code == 200, q2.text
        assert q2.json()["nextUp"]["id"] == t1["id"]

        # t2 is now blocked because t1 has arrived
        for act in ("start_consultation", "complete"):
            bad_t2 = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": act},
            )
            assert bad_t2.status_code == 409, (act, bad_t2.text)
            assert bad_t2.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"
            assert t1["tokenCode"] in bad_t2.json()["error"]

        # Call t1 in and complete -> then direct complete t2 -> then t3
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "start_consultation"},
            ).status_code
            == 200
        )
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )
        assert (
            clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )
        assert (
            clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "start_consultation"},
            ).status_code
            == 200
        )
        assert (
            clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )
    finally:
        _cleanup(ids)


def test_rescheduled_prior_booked_and_past_date_tokens_checkin_and_sequence(monkeypatch):
    """Rescheduled tokens, prior-day bookings for today, and past-date pending tokens can arrive and run in sequence."""
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
    try:
        clinic_client, clinic_csrf, doc_client, doc_csrf = _login_clients(ids)
        today_iso = ids["today"].isoformat()
        tomorrow_iso = ids["tomorrow"].isoformat()
        yesterday_iso = ids["yesterday"].isoformat()

        # 1. Create a booking for today booked on a previous day (created_at = yesterday)
        prior_res = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": today_iso,
                "slotId": ids["slot_today"],
                "bookingSource": "phone",
                "patientName": "Prior Booked Patient",
                "patientPhone": "9876550001",
                "markArrived": False,
            },
        )
        assert prior_res.status_code == 201, prior_res.text
        prior_tok = prior_res.json()["token"]
        with SessionLocal() as db:
            row = db.get(QueueBooking, uuid.UUID(prior_tok["id"]))
            assert row is not None
            row.created_at = utcnow() - timedelta(days=2)
            db.commit()

        # 2. Create a booking for tomorrow, then reschedule it to today's slot
        future_res = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "doctorId": str(ids["doctor_id"]),
                "bookingDate": tomorrow_iso,
                "slotId": ids["slot_tomorrow"],
                "bookingSource": "phone",
                "patientName": "Rescheduled Patient",
                "patientPhone": "9876550002",
                "markArrived": False,
            },
        )
        assert future_res.status_code == 201, future_res.text
        resched_src = future_res.json()["token"]

        resched_res = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{resched_src['id']}/reschedule",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "bookingDate": today_iso,
                "slotId": ids["slot_today"],
                "reason": "Patient requested earlier day",
            },
        )
        assert resched_res.status_code == 200, resched_res.text
        resched_tok = resched_res.json()["token"]

        # Start today's queue and mark rescheduled token arrived first, then prior-booked token arrived
        assert (
            clinic_client.post(
                "/api/clinic-portal/queue/session/status",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": today_iso,
                    "slotId": ids["slot_today"],
                    "action": "start",
                },
            ).status_code
            == 200
        )

        for tok in (resched_tok, prior_tok):
            arr = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{tok['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "arrived"},
            )
            assert arr.status_code == 200, arr.text

        # Rescheduled token is later in queue sequence than prior_tok, so it must be blocked first
        blocked = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{resched_tok['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "start_consultation"},
        )
        assert blocked.status_code == 409, blocked.text
        assert blocked.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"

        # Complete prior_tok, then rescheduled token can be called in and completed
        for tok in (prior_tok, resched_tok):
            assert (
                clinic_client.post(
                    f"/api/clinic-portal/queue/tokens/{tok['id']}/action",
                    headers={"X-CSRF-Token": clinic_csrf},
                    json={"action": "start_consultation"},
                ).status_code
                == 200
            )
            assert (
                clinic_client.post(
                    f"/api/clinic-portal/queue/tokens/{tok['id']}/action",
                    headers={"X-CSRF-Token": clinic_csrf},
                    json={"action": "complete"},
                ).status_code
                == 200
            )

        # 3. Past-date pending tokens follow the exact same arrived + sequence rules
        with SessionLocal() as db:
            p1 = QueueBooking(
                clinic_id=ids["clinic_id"],
                doctor_id=ids["doctor_id"],
                slot_id=uuid.UUID(ids["slot_yesterday"]),
                booking_date=ids["yesterday"],
                slot_start_time="00:00",
                slot_end_time="23:59",
                slot_label="Yesterday OPD",
                booking_source="phone",
                token_number=1,
                token_code="T-01",
                queue_position=1,
                patient_name="Past One",
                patient_phone="+919876550011",
                avg_consultation_minutes=15,
                tentative_time="09:00",
                recommended_arrival_time="08:50",
                status="booked",
                created_at=utcnow() - timedelta(days=2),
                updated_at=utcnow(),
            )
            p2 = QueueBooking(
                clinic_id=ids["clinic_id"],
                doctor_id=ids["doctor_id"],
                slot_id=uuid.UUID(ids["slot_yesterday"]),
                booking_date=ids["yesterday"],
                slot_start_time="00:00",
                slot_end_time="23:59",
                slot_label="Yesterday OPD",
                booking_source="phone",
                token_number=2,
                token_code="T-02",
                queue_position=2,
                patient_name="Past Two",
                patient_phone="+919876550012",
                avg_consultation_minutes=15,
                tentative_time="09:15",
                recommended_arrival_time="09:05",
                status="booked",
                created_at=utcnow() - timedelta(days=2),
                updated_at=utcnow(),
            )
            db.add_all([p1, p2])
            db.commit()
            p1_id, p2_id = str(p1.id), str(p2.id)

        assert (
            clinic_client.post(
                "/api/clinic-portal/queue/session/status",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": yesterday_iso,
                    "slotId": ids["slot_yesterday"],
                    "action": "start",
                },
            ).status_code
            == 200
        )

        # Arrive p2 then p1 -> p2 blocked until p1 finishes
        for pid in (p2_id, p1_id):
            assert (
                doc_client.post(
                    f"/api/doctor-portal/queue/tokens/{pid}/action",
                    headers={"X-CSRF-Token": doc_csrf},
                    json={"action": "arrived"},
                ).status_code
                == 200
            )

        past_blocked = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{p2_id}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "start_consultation"},
        )
        assert past_blocked.status_code == 409, past_blocked.text
        assert past_blocked.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"

        for pid in (p1_id, p2_id):
            assert (
                doc_client.post(
                    f"/api/doctor-portal/queue/tokens/{pid}/action",
                    headers={"X-CSRF-Token": doc_csrf},
                    json={"action": "start_consultation"},
                ).status_code
                == 200
            )
            assert (
                doc_client.post(
                    f"/api/doctor-portal/queue/tokens/{pid}/action",
                    headers={"X-CSRF-Token": doc_csrf},
                    json={"action": "complete"},
                ).status_code
                == 200
            )
    finally:
        _cleanup(ids)


def test_priority_override_call_in_clinic_and_doctor_portals(monkeypatch):
    """Explicit Priority Call In with a clinical reason lets Clinic/Doctor Portal bypass strict order and logs audit metadata, while ordinary out-of-sequence start_consultation stays 409."""
    _isolate_notifications(monkeypatch)
    ids = _setup_clinic_and_doctor()
    try:
        clinic_client, clinic_csrf, doc_client, doc_csrf = _login_clients(ids)
        today_iso = ids["today"].isoformat()

        def _create_token(name: str, phone: str, *, arrived: bool = True) -> dict:
            res = clinic_client.post(
                "/api/clinic-portal/queue/tokens",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": today_iso,
                    "slotId": ids["slot_today"],
                    "bookingSource": "walk_in",
                    "patientName": name,
                    "patientPhone": phone,
                    "markArrived": arrived,
                },
            )
            assert res.status_code == 201, res.text
            return res.json()["token"]

        t1 = _create_token("Routine One", "9876542001", arrived=True)
        t2 = _create_token("Urgent Two", "9876542002", arrived=True)
        t3 = _create_token("Urgent Three", "9876542003", arrived=True)
        t4 = _create_token("Not Arrived Four", "9876542004", arrived=False)

        # Start queue session
        assert (
            clinic_client.post(
                "/api/clinic-portal/queue/session/status",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "doctorId": str(ids["doctor_id"]),
                    "bookingDate": today_iso,
                    "slotId": ids["slot_today"],
                    "action": "start",
                },
            ).status_code
            == 200
        )

        # 1. Ordinary out-of-sequence start_consultation (even with a reason) stays 409
        ordinary_skip = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"action": "start_consultation", "reason": "Acute chest pain"},
        )
        assert ordinary_skip.status_code == 409, ordinary_skip.text
        assert ordinary_skip.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"

        # 2. Priority override without a reason or with too-short reason returns 400
        for bad_reason in (None, "", "   ", "ok"):
            missing_reason = clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={
                    "action": "start_consultation",
                    "priorityOverride": True,
                    "reason": bad_reason,
                },
            )
            assert missing_reason.status_code == 400, (bad_reason, missing_reason.text)
            assert missing_reason.json()["code"] == "PRIORITY_REASON_REQUIRED"

        # 3. Priority override still requires the patient to be checked in (Arrived)
        not_arrived_override = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t4['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "action": "start_consultation",
                "priorityOverride": True,
                "reason": "Severe dizziness",
            },
        )
        assert not_arrived_override.status_code == 400, not_arrived_override.text
        assert not_arrived_override.json()["code"] == "CHECK_IN_REQUIRED"

        # 4. Clinic Portal priority call-in on t2 succeeds and records reason + actor
        clinic_override = clinic_client.post(
            f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "action": "start_consultation",
                "priorityOverride": True,
                "reason": "Acute chest discomfort",
            },
        )
        assert clinic_override.status_code == 200, clinic_override.text
        clinic_tok = clinic_override.json()["token"]
        assert clinic_tok["status"] == "in_consultation"
        assert clinic_tok["isPriorityOverride"] is True
        assert clinic_tok["priorityOverrideReason"] == "Acute chest discomfort"
        assert "Clinic Portal" in (clinic_tok["priorityOverrideBy"] or "")
        assert clinic_tok["priorityOverrideAt"] is not None

        # 5. While t2 is in_consultation, priority override on t3 still returns 409 CONSULTATION_ALREADY_IN_PROGRESS
        concurrent = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "action": "start_consultation",
                "priorityOverride": True,
                "reason": "Doctor urgent review",
            },
        )
        assert concurrent.status_code == 409, concurrent.text
        assert concurrent.json()["code"] == "CONSULTATION_ALREADY_IN_PROGRESS"

        # Complete t2 -> t1 remains nextUp, and t2 retains priority override metadata in queue history
        assert (
            clinic_client.post(
                f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
                headers={"X-CSRF-Token": clinic_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )

        slot_after_t2 = clinic_client.get(
            f"/api/clinic-portal/queue/slot?doctorId={ids['doctor_id']}&date={today_iso}&slotId={ids['slot_today']}"
        )
        assert slot_after_t2.status_code == 200, slot_after_t2.text
        payload_after_t2 = slot_after_t2.json()
        assert payload_after_t2["nextUp"]["id"] == t1["id"]
        t2_history = next(tok for tok in payload_after_t2["tokens"] if tok["id"] == t2["id"])
        assert t2_history["status"] == "completed"
        assert t2_history["isPriorityOverride"] is True
        assert t2_history["priorityOverrideReason"] == "Acute chest discomfort"
        assert "Clinic Portal" in (t2_history["priorityOverrideBy"] or "")

        # 6. Doctor Portal ordinary skip on t3 still returns 409, then priority override succeeds
        doc_ordinary = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "start_consultation"},
        )
        assert doc_ordinary.status_code == 409, doc_ordinary.text
        assert doc_ordinary.json()["code"] == "OUT_OF_SEQUENCE_TOKEN"

        doc_override = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={
                "action": "start_consultation",
                "priorityOverride": True,
                "reason": "Post-procedure bleeding check",
            },
        )
        assert doc_override.status_code == 200, doc_override.text
        doc_tok = doc_override.json()["token"]
        assert doc_tok["status"] == "in_consultation"
        assert doc_tok["isPriorityOverride"] is True
        assert doc_tok["priorityOverrideReason"] == "Post-procedure bleeding check"
        assert "Doctor Portal" in (doc_tok["priorityOverrideBy"] or "")
        assert doc_tok["priorityOverrideAt"] is not None

        # Complete t3 -> normal call-in on t1 does NOT set isPriorityOverride
        assert (
            doc_client.post(
                f"/api/doctor-portal/queue/tokens/{t3['id']}/action",
                headers={"X-CSRF-Token": doc_csrf},
                json={"action": "complete"},
            ).status_code
            == 200
        )
        normal_t1 = doc_client.post(
            f"/api/doctor-portal/queue/tokens/{t1['id']}/action",
            headers={"X-CSRF-Token": doc_csrf},
            json={"action": "start_consultation"},
        )
        assert normal_t1.status_code == 200, normal_t1.text
        assert normal_t1.json()["token"]["isPriorityOverride"] is False
        assert normal_t1.json()["token"]["priorityOverrideReason"] is None
        assert normal_t1.json()["token"]["priorityOverrideBy"] is None
    finally:
        _cleanup(ids)
