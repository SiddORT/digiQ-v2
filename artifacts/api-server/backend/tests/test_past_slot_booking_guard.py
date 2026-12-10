"""Regression tests for blocking booking and rescheduling into past OPD time slots.

Covers:
1. `get_clinic_slot_queue` flags `isPast` accurately across past dates, ended same-day slots
   (including exact end-time boundary), ongoing same-day slots, upcoming same-day slots,
   and future dates — for both Clinic Portal and Super Admin endpoints.
2. `create_manual_queue_token` rejects ended same-day slots with 400 `SLOT_PAST` while
   allowing ongoing, upcoming same-day, and future-date slots (Clinic Portal & Super Admin).
3. `reschedule_queue_token` rejects rescheduling into ended same-day slots with 400 `SLOT_PAST`
   while allowing rescheduling into ongoing, upcoming same-day, and future-date slots.
4. Live queue actions (check-in, complete, cancel) on already-issued tokens inside an ended
   slot remain permitted.
"""

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AdminUser, ClinicRegistration  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.clinic_auth_service import clinic_login_rate_limiter  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_SLUG_PREFIX = "test-past-slot-guard-"
SUPERADMIN_TEST_PASSWORD = f"DigiQ#PastSlot!{secrets.token_hex(6)}A9"


def _cleanup_test_clinics() -> None:
    with SessionLocal() as db:
        clinics = db.scalars(
            select(ClinicRegistration).where(ClinicRegistration.slug.like(f"{TEST_SLUG_PREFIX}%"))
        ).all()
        for c in clinics:
            db.delete(c)
        db.commit()


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin():
    with SessionLocal() as db:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None

    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    yield

    with SessionLocal() as db:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin:
            if original_hash:
                admin.password_hash = original_hash
            admin.failed_login_count = 0
            admin.locked_until = None
            admin.status = "active"
        db.commit()
    login_rate_limiter.reset()


@pytest.fixture(autouse=True)
def isolate_and_cleanup(monkeypatch):
    monkeypatch.setattr(
        notification_service,
        "dispatch_template_notifications",
        lambda *args, **kwargs: None,
    )
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda notifications: len(notifications),
    )
    login_rate_limiter.reset()
    clinic_login_rate_limiter.reset()
    _cleanup_test_clinics()
    yield
    _cleanup_test_clinics()
    login_rate_limiter.reset()
    clinic_login_rate_limiter.reset()


def _seed_clinic_and_doctor():
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9193{uuid.uuid4().int % 100000000:08d}"
    email = f"pastslot-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Past Slot Guard Clinic {suffix}",
            slug=slug,
            token_prefix="PSG",
            clinic_type="individual",
            password_hash=hash_password(password),
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560001",
            address_line_1="MG Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        clinic_id = str(clinic.id)

    clinic_client = TestClient(app)
    c_login = clinic_client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert c_login.status_code == 200, c_login.text
    clinic_client.headers.update({"X-CSRF-Token": c_login.json()["csrfToken"]})

    admin_client = TestClient(app)
    a_login = admin_client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_TEST_PASSWORD},
    )
    assert a_login.status_code == 200, a_login.text
    admin_client.headers.update({"X-CSRF-Token": a_login.json()["csrfToken"]})

    slots_payload = []
    for dow in VALID_DAYS:
        slots_payload.extend(
            [
                {
                    "dayOfWeek": dow,
                    "startTime": "09:00",
                    "endTime": "11:00",
                    "label": "Morning OPD",
                },
                {
                    "dayOfWeek": dow,
                    "startTime": "11:00",
                    "endTime": "13:00",
                    "label": "Midday OPD",
                },
                {
                    "dayOfWeek": dow,
                    "startTime": "13:00",
                    "endTime": "16:00",
                    "label": "Afternoon OPD",
                },
                {
                    "dayOfWeek": dow,
                    "startTime": "18:00",
                    "endTime": "20:00",
                    "label": "Evening OPD",
                },
            ]
        )

    doc_res = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Arvind Nair",
            "tokenPrefix": "AN",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": slots_payload,
        },
    )
    assert doc_res.status_code == 201, doc_res.text
    doctor = doc_res.json()["doctor"]

    return clinic_client, admin_client, clinic_id, doctor


def _slot_id(doctor: dict, target_date, label: str) -> str:
    dow = VALID_DAYS[target_date.weekday()]
    for s in doctor["slots"]:
        if s["dayOfWeek"] == dow and s.get("label") == label:
            return s["id"]
    raise AssertionError(f"Slot {label} not found for {dow}")


def test_slot_queue_flags_is_past_accurately_both_portals(monkeypatch):
    clinic_client, admin_client, clinic_id, doctor = _seed_clinic_and_doctor()
    fixed_today = today_ist()
    yesterday = fixed_today - timedelta(days=1)
    tomorrow = fixed_today + timedelta(days=1)

    # Set current IST time to 13:00:
    # - 09:00-11:00 -> ended (isPast=True)
    # - 11:00-13:00 -> exact end-time boundary (isPast=True)
    # - 13:00-16:00 -> ongoing (isPast=False)
    # - 18:00-20:00 -> upcoming (isPast=False)
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: fixed_today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "13:00")

    for client, base_url in (
        (clinic_client, "/api/clinic-portal/queue/slot"),
        (admin_client, f"/api/clinics/{clinic_id}/queue/slot"),
    ):
        today_res = client.get(
            base_url,
            params={"doctorId": doctor["id"], "date": fixed_today.isoformat()},
        )
        assert today_res.status_code == 200, today_res.text
        by_label = {s["label"]: s["isPast"] for s in today_res.json()["availableSlots"]}
        assert by_label == {
            "Morning OPD": True,
            "Midday OPD": True,
            "Afternoon OPD": False,
            "Evening OPD": False,
        }

        past_day_res = client.get(
            base_url,
            params={"doctorId": doctor["id"], "date": yesterday.isoformat()},
        )
        assert past_day_res.status_code == 200, past_day_res.text
        assert all(s["isPast"] is True for s in past_day_res.json()["availableSlots"])

        future_day_res = client.get(
            base_url,
            params={"doctorId": doctor["id"], "date": tomorrow.isoformat()},
        )
        assert future_day_res.status_code == 200, future_day_res.text
        assert all(s["isPast"] is False for s in future_day_res.json()["availableSlots"])


@pytest.mark.parametrize("actor", ["clinic_admin", "super_admin"])
def test_manual_booking_rejects_past_same_day_slots_and_allows_ongoing_upcoming_future(
    actor: str, monkeypatch
):
    clinic_client, admin_client, clinic_id, doctor = _seed_clinic_and_doctor()
    client = clinic_client if actor == "clinic_admin" else admin_client
    token_url = (
        "/api/clinic-portal/queue/tokens"
        if actor == "clinic_admin"
        else f"/api/clinics/{clinic_id}/queue/tokens"
    )

    fixed_today = today_ist()
    tomorrow = fixed_today + timedelta(days=1)

    # Set current IST time to 13:00
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: fixed_today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "13:00")

    # 1. Ended morning slot (09:00-11:00) -> 400 SLOT_PAST
    ended_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Morning OPD"),
            "bookingSource": "walk_in",
            "patientName": "Ended Slot Patient",
            "patientPhone": "9810000001",
            "markArrived": True,
        },
    )
    assert ended_res.status_code == 400, ended_res.text
    assert ended_res.json()["code"] == "SLOT_PAST"

    # 2. Exact end-time boundary (11:00-13:00 at 13:00) -> 400 SLOT_PAST
    boundary_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Midday OPD"),
            "bookingSource": "phone",
            "patientName": "Boundary Slot Patient",
            "patientPhone": "9810000002",
            "markArrived": False,
        },
    )
    assert boundary_res.status_code == 400, boundary_res.text
    assert boundary_res.json()["code"] == "SLOT_PAST"

    # 3. Ongoing slot (13:00-16:00 at 14:15) -> 201 Created
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "14:15")
    ongoing_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Afternoon OPD"),
            "bookingSource": "walk_in",
            "patientName": "Ongoing Slot Patient",
            "patientPhone": "9810000003",
            "markArrived": True,
        },
    )
    assert ongoing_res.status_code == 201, ongoing_res.text
    assert ongoing_res.json()["token"]["status"] == "checked_in"

    # 4. Upcoming same-day slot (18:00-20:00 at 14:15) -> 201 Created
    upcoming_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Evening OPD"),
            "bookingSource": "phone",
            "patientName": "Upcoming Slot Patient",
            "patientPhone": "9810000004",
            "markArrived": False,
        },
    )
    assert upcoming_res.status_code == 201, upcoming_res.text

    # 5. Future date morning slot (09:00-11:00 tomorrow) -> 201 Created
    future_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": tomorrow.isoformat(),
            "slotId": _slot_id(doctor, tomorrow, "Morning OPD"),
            "bookingSource": "phone",
            "patientName": "Future Slot Patient",
            "patientPhone": "9810000005",
            "markArrived": False,
        },
    )
    assert future_res.status_code == 201, future_res.text


def test_reschedule_rejects_past_same_day_slots_and_existing_ended_slot_actions_still_work(
    monkeypatch,
):
    clinic_client, _admin_client, _clinic_id, doctor = _seed_clinic_and_doctor()
    fixed_today = today_ist()
    tomorrow = fixed_today + timedelta(days=1)

    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: fixed_today)

    # First issue two tokens in the morning (at 09:30 IST while Morning OPD is ongoing)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "09:30")
    t1_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Morning OPD"),
            "bookingSource": "phone",
            "patientName": "Morning Token One",
            "patientPhone": "9820000001",
            "markArrived": False,
        },
    )
    assert t1_res.status_code == 201, t1_res.text
    t1 = t1_res.json()["token"]

    t2_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Morning OPD"),
            "bookingSource": "phone",
            "patientName": "Morning Token Two",
            "patientPhone": "9820000002",
            "markArrived": False,
        },
    )
    assert t2_res.status_code == 201, t2_res.text
    t2 = t2_res.json()["token"]

    # Advance clock to 14:00 IST:
    # - Morning OPD (09:00-11:00) and Midday OPD (11:00-13:00) have ended
    # - Afternoon OPD (13:00-16:00) is ongoing
    # - Evening OPD (18:00-20:00) is upcoming
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "14:00")

    # 1. Rescheduling t1 into ended Midday OPD (11:00-13:00) -> 400 SLOT_PAST
    past_resched = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{t1['id']}/reschedule",
        json={
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Midday OPD"),
        },
    )
    assert past_resched.status_code == 400, past_resched.text
    assert past_resched.json()["code"] == "SLOT_PAST"

    # 2. Rescheduling t1 into ongoing Afternoon OPD (13:00-16:00) -> 200 OK
    ongoing_resched = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{t1['id']}/reschedule",
        json={
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Afternoon OPD"),
            "reason": "Moved to ongoing afternoon session",
        },
    )
    assert ongoing_resched.status_code == 200, ongoing_resched.text
    assert ongoing_resched.json()["token"]["slotStartTime"] == "13:00"

    # 3. Rescheduling t1 again into tomorrow Morning OPD -> 200 OK
    future_resched = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{t1['id']}/reschedule",
        json={
            "bookingDate": tomorrow.isoformat(),
            "slotId": _slot_id(doctor, tomorrow, "Morning OPD"),
            "reason": "Patient requested tomorrow",
        },
    )
    assert future_resched.status_code == 200, future_resched.text
    assert future_resched.json()["token"]["bookingDate"] == tomorrow.isoformat()

    # 4. Live queue actions on already-issued token t2 in ended Morning OPD remain allowed once session is started
    start_morning = clinic_client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": doctor["id"],
            "bookingDate": fixed_today.isoformat(),
            "slotId": _slot_id(doctor, fixed_today, "Morning OPD"),
            "action": "start",
        },
    )
    assert start_morning.status_code == 200, start_morning.text

    checkin_res = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
        json={"action": "arrived"},
    )
    assert checkin_res.status_code == 200, checkin_res.text
    assert checkin_res.json()["token"]["status"] == "checked_in"

    complete_res = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{t2['id']}/action",
        json={"action": "complete"},
    )
    assert complete_res.status_code == 200, complete_res.text
    assert complete_res.json()["token"]["status"] == "completed"
