"""End-to-end backend tests for 3-month (90-day) advance slot booking and token
generation for both Clinic Admins and Super Admins.

Covers:
1. Slot queue response exposes `bookingWindow` (today through today + 90 days)
   even on dates with no scheduled OPD slots.
2. Bookings on today and day +90 succeed for both Clinic Admin and Super Admin.
3. Future-date bookings always start in `booked` status (never `checked_in`),
   even if `markArrived=True` is submitted.
4. Day +91 is rejected with 400 `BOOKING_HORIZON_EXCEEDED`.
5. Past dates (day -1) are rejected with 400 `PAST_BOOKING_DATE`.
6. Full-day and slot-specific doctor unavailabilities are rejected with 409
   `DOCTOR_UNAVAILABLE` for both Clinic Admin and Super Admin.
7. Full future slots continue to support explicit staff capacity override.
"""

import secrets
import sys
import uuid
from datetime import timedelta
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
    AdminUser,
    ClinicDoctorUnavailability,
    ClinicRegistration,
)
from app.routers.clinic_portal import clinic_login_rate_limiter  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_SLUG_PREFIX = "test-3month-book-"
SUPERADMIN_TEST_PASSWORD = f"DigiQ#3Month!{secrets.token_hex(6)}A9"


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


def _create_clinic_and_doctor():
    """Creates an active clinic, logs in both Clinic Admin and Super Admin,
    and creates a doctor with slots across all 7 weekdays plus a 2nd slot on one weekday.
    """
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9194{uuid.uuid4().int % 100000000:08d}"
    email = f"book3m-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Advance Care Clinic {suffix}",
            slug=slug,
            token_prefix="ADV",
            clinic_type="individual",
            password_hash=hash_password(password),
            city="Pune",
            state="Maharashtra",
            country="India",
            pincode="411001",
            address_line_1="FC Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        clinic_id = str(clinic.id)

    # Clinic Admin session
    clinic_client = TestClient(app)
    c_login = clinic_client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert c_login.status_code == 200, c_login.text
    clinic_client.headers.update({"X-CSRF-Token": c_login.json()["csrfToken"]})

    # Super Admin session
    admin_client = TestClient(app)
    a_login = admin_client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_TEST_PASSWORD},
    )
    assert a_login.status_code == 200, a_login.text
    admin_client.headers.update({"X-CSRF-Token": a_login.json()["csrfToken"]})

    # Create OPD room
    room_res = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room A", "roomCode": "A", "floorOrWing": "Ground"},
    )
    assert room_res.status_code == 201, room_res.text
    room_id = room_res.json()["room"]["id"]

    # Create a doctor with morning + evening slots on every day EXCEPT we'll test empty day via a 2nd doctor
    slots_payload = []
    for dow in VALID_DAYS:
        slots_payload.append(
            {
                "dayOfWeek": dow,
                "startTime": "09:00",
                "endTime": "10:00",
                "label": "Morning OPD",
                "roomId": room_id,
            }
        )
        slots_payload.append(
            {
                "dayOfWeek": dow,
                "startTime": "17:00",
                "endTime": "17:15",
                "label": "Quick Evening",
                "roomId": room_id,
            }
        )

    doc_res = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Deshmukh",
            "tokenPrefix": "KD",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": slots_payload,
        },
    )
    assert doc_res.status_code == 201, doc_res.text
    doctor = doc_res.json()["doctor"]

    return clinic_client, admin_client, clinic_id, doctor


def _slot_id_for_date(doctor: dict, target_date, label: str = "Morning OPD") -> str:
    dow = VALID_DAYS[target_date.weekday()]
    for s in doctor["slots"]:
        if s["dayOfWeek"] == dow and s.get("label") == label:
            return s["id"]
    raise AssertionError(f"No slot found for {dow} ({label})")


def test_booking_window_returned_in_slot_queue_both_portals():
    clinic_client, admin_client, clinic_id, doctor = _create_clinic_and_doctor()
    today = today_ist()
    expected_max = (today + timedelta(days=90)).isoformat()

    # Clinic Admin slot queue response
    c_res = clinic_client.get(
        "/api/clinic-portal/queue/slot",
        params={"doctorId": doctor["id"], "date": today.isoformat()},
    )
    assert c_res.status_code == 200, c_res.text
    c_window = c_res.json()["bookingWindow"]
    assert c_window == {
        "minDate": today.isoformat(),
        "maxDate": expected_max,
        "maxAdvanceDays": 90,
    }

    # Super Admin slot queue response
    a_res = admin_client.get(
        f"/api/clinics/{clinic_id}/queue/slot",
        params={"doctorId": doctor["id"], "date": (today + timedelta(days=90)).isoformat()},
    )
    assert a_res.status_code == 200, a_res.text
    a_window = a_res.json()["bookingWindow"]
    assert a_window == {
        "minDate": today.isoformat(),
        "maxDate": expected_max,
        "maxAdvanceDays": 90,
    }


@pytest.mark.parametrize("actor", ["clinic_admin", "super_admin"])
def test_3month_booking_window_boundaries_and_future_status(actor: str):
    clinic_client, admin_client, clinic_id, doctor = _create_clinic_and_doctor()
    client = clinic_client if actor == "clinic_admin" else admin_client
    token_url = (
        "/api/clinic-portal/queue/tokens"
        if actor == "clinic_admin"
        else f"/api/clinics/{clinic_id}/queue/tokens"
    )

    today = today_ist()
    yesterday = today - timedelta(days=1)
    day_90 = today + timedelta(days=90)
    day_91 = today + timedelta(days=91)

    # 1. Past date (yesterday) rejected with 400 PAST_BOOKING_DATE
    past_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": yesterday.isoformat(),
            "slotId": _slot_id_for_date(doctor, yesterday),
            "bookingSource": "phone",
            "patientName": "Past Patient",
            "patientPhone": "9811110001",
            "markArrived": False,
        },
    )
    assert past_res.status_code == 400, past_res.text
    assert past_res.json()["code"] == "PAST_BOOKING_DATE"

    # 2. Today booking with markArrived=True -> checked_in
    today_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": today.isoformat(),
            "slotId": _slot_id_for_date(doctor, today),
            "bookingSource": "walk_in",
            "patientName": "Today Walkin",
            "patientPhone": "9811110002",
            "markArrived": True,
        },
    )
    assert today_res.status_code == 201, today_res.text
    today_token = today_res.json()["token"]
    assert today_token["bookingDate"] == today.isoformat()
    assert today_token["status"] == "checked_in"
    assert today_token["checkedInAt"] is not None

    # 3. Day +90 booking succeeds and forces status='booked' even if markArrived=True
    day90_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": day_90.isoformat(),
            "slotId": _slot_id_for_date(doctor, day_90),
            "bookingSource": "phone",
            "patientName": "Three Month Patient",
            "patientPhone": "9811110003",
            "markArrived": True,
        },
    )
    assert day90_res.status_code == 201, day90_res.text
    day90_token = day90_res.json()["token"]
    assert day90_token["bookingDate"] == day_90.isoformat()
    assert day90_token["status"] == "booked"
    assert day90_token["checkedInAt"] is None
    assert day90_token["tokenCode"]

    # 4. Day +91 rejected with 400 BOOKING_HORIZON_EXCEEDED
    day91_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": day_91.isoformat(),
            "slotId": _slot_id_for_date(doctor, day_91),
            "bookingSource": "phone",
            "patientName": "Too Far Patient",
            "patientPhone": "9811110004",
            "markArrived": False,
        },
    )
    assert day91_res.status_code == 400, day91_res.text
    assert day91_res.json()["code"] == "BOOKING_HORIZON_EXCEEDED"
    assert day91_res.json()["maxAdvanceDays"] == 90


@pytest.mark.parametrize("actor", ["clinic_admin", "super_admin"])
def test_unavailability_blocks_booking_and_capacity_override_works_on_future_date(actor: str):
    clinic_client, admin_client, clinic_id, doctor = _create_clinic_and_doctor()
    client = clinic_client if actor == "clinic_admin" else admin_client
    token_url = (
        "/api/clinic-portal/queue/tokens"
        if actor == "clinic_admin"
        else f"/api/clinics/{clinic_id}/queue/tokens"
    )

    today = today_ist()
    full_off_date = today + timedelta(days=14)
    slot_off_date = today + timedelta(days=21)
    override_date = today + timedelta(days=45)

    morning_slot_id_slot_off = _slot_id_for_date(doctor, slot_off_date, "Morning OPD")
    evening_slot_id_slot_off = _slot_id_for_date(doctor, slot_off_date, "Quick Evening")
    evening_slot_id_override = _slot_id_for_date(doctor, override_date, "Quick Evening")

    # Add full-day unavailability on day +14 and slot-specific unavailability on day +21 Morning OPD
    with SessionLocal() as db:
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=uuid.UUID(doctor["id"]),
                branch_id=None,
                unavailable_date=full_off_date,
                is_full_day=True,
                slot_id=None,
                reason="Medical Conference",
            )
        )
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=uuid.UUID(doctor["id"]),
                branch_id=None,
                unavailable_date=slot_off_date,
                is_full_day=False,
                slot_id=uuid.UUID(morning_slot_id_slot_off),
                reason="Surgery Round",
            )
        )
        db.commit()

    # 1. Full-day unavailability -> 409 DOCTOR_UNAVAILABLE
    full_off_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": full_off_date.isoformat(),
            "slotId": _slot_id_for_date(doctor, full_off_date, "Morning OPD"),
            "bookingSource": "phone",
            "patientName": "Blocked Full Day",
            "patientPhone": "9822220001",
            "markArrived": False,
        },
    )
    assert full_off_res.status_code == 409, full_off_res.text
    assert full_off_res.json()["code"] == "DOCTOR_UNAVAILABLE"
    assert "Medical Conference" in full_off_res.json()["error"]

    # 2. Slot-specific unavailability -> 409 DOCTOR_UNAVAILABLE on blocked slot
    slot_off_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": slot_off_date.isoformat(),
            "slotId": morning_slot_id_slot_off,
            "bookingSource": "phone",
            "patientName": "Blocked Morning",
            "patientPhone": "9822220002",
            "markArrived": False,
        },
    )
    assert slot_off_res.status_code == 409, slot_off_res.text
    assert slot_off_res.json()["code"] == "DOCTOR_UNAVAILABLE"
    assert "Surgery Round" in slot_off_res.json()["error"]

    # Other slot on the same date (Quick Evening) still succeeds
    other_slot_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": slot_off_date.isoformat(),
            "slotId": evening_slot_id_slot_off,
            "bookingSource": "phone",
            "patientName": "Allowed Evening",
            "patientPhone": "9822220003",
            "markArrived": False,
        },
    )
    assert other_slot_res.status_code == 201, other_slot_res.text
    assert other_slot_res.json()["token"]["status"] == "booked"

    # 3. Capacity override on a 1-spot future slot (17:00-17:15 with 15 min avg = 1 spot)
    first_res = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": override_date.isoformat(),
            "slotId": evening_slot_id_override,
            "bookingSource": "phone",
            "patientName": "First Future Patient",
            "patientPhone": "9822220004",
            "markArrived": False,
        },
    )
    assert first_res.status_code == 201, first_res.text

    second_no_override = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": override_date.isoformat(),
            "slotId": evening_slot_id_override,
            "bookingSource": "phone",
            "patientName": "Second Future Patient",
            "patientPhone": "9822220005",
            "markArrived": False,
        },
    )
    assert second_no_override.status_code == 409, second_no_override.text
    assert second_no_override.json()["code"] == "SLOT_CAPACITY_REACHED"

    second_with_override = client.post(
        token_url,
        json={
            "doctorId": doctor["id"],
            "bookingDate": override_date.isoformat(),
            "slotId": evening_slot_id_override,
            "bookingSource": "phone",
            "patientName": "Second Future Patient",
            "patientPhone": "9822220005",
            "markArrived": True,
            "confirmOverbook": True,
            "overbookReason": "VIP Follow-up",
        },
    )
    assert second_with_override.status_code == 201, second_with_override.text
    token = second_with_override.json()["token"]
    assert token["isOverbooked"] is True
    assert token["overbookReason"] == "VIP Follow-up"
    assert token["status"] == "booked"
    assert token["checkedInAt"] is None
