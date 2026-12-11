"""Backend tests for the 90-day doctor availability calendar endpoint across
Clinic Portal, Front Desk Portal, and Super Admin Clinic Details.

Covers:
1. Weekly OPD schedule mapping (91-day window: today through +90 days) with `available` vs `no_opd` days.
2. Full-day and slot-specific doctor unavailabilities/leave exclusions.
3. Slot capacity states (`available` vs `full`, and cancelled bookings freeing capacity).
4. Closed queue sessions (`stopped`/`ended`) and today's past slots (`past`).
5. Group clinic branch scoping (distinct schedules and leaves per branch).
6. Access parity across Clinic Portal, Super Admin, and Front Desk (including 403 for unassigned doctor).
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
from app.models import (  # noqa: E402
    AdminUser,
    ClinicBranch,
    ClinicDoctorUnavailability,
    ClinicRegistration,
    QueueSession,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import clinic_queue_service, notification_service  # noqa: E402
from app.services.clinic_auth_service import clinic_login_rate_limiter  # noqa: E402
from app.services.frontdesk_auth_service import front_desk_login_rate_limiter  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_SLUG_PREFIX = "test-avail-cal-"
SUPERADMIN_TEST_PASSWORD = f"DigiQ#AvailCal!{secrets.token_hex(6)}A9"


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
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "08:00")
    login_rate_limiter.reset()
    clinic_login_rate_limiter.reset()
    front_desk_login_rate_limiter.reset()
    _cleanup_test_clinics()
    yield
    _cleanup_test_clinics()
    login_rate_limiter.reset()
    clinic_login_rate_limiter.reset()
    front_desk_login_rate_limiter.reset()


def _next_date_for_weekday(start_date, target_dow: str, min_offset: int = 1):
    for offset in range(min_offset, 91):
        candidate = start_date + timedelta(days=offset)
        if VALID_DAYS[candidate.weekday()] == target_dow:
            return candidate
    raise AssertionError(f"No {target_dow} found within 90 days")


def _create_individual_clinic_setup():
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9195{uuid.uuid4().int % 100000000:08d}"
    email = f"avail-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Availability Clinic {suffix}",
            slug=slug,
            token_prefix="AVL",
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

    # Doctor 1: Mon (2 slots: 09:00-09:30 [2 spots], 17:00-17:15 [1 spot]),
    # Wed (1 slot: 10:00-10:15 [1 spot]), Fri (1 slot: 11:00-11:30 [2 spots])
    doc1_res = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "salutation": "Dr.",
            "fullName": "Meera Nair",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "09:30", "label": "Morning"},
                {"dayOfWeek": "Mon", "startTime": "17:00", "endTime": "17:15", "label": "Evening"},
                {"dayOfWeek": "Wed", "startTime": "10:00", "endTime": "10:15", "label": "Midweek"},
                {"dayOfWeek": "Fri", "startTime": "11:00", "endTime": "11:30", "label": "Friday OPD"},
            ],
        },
    )
    assert doc1_res.status_code == 201, doc1_res.text
    doc1 = doc1_res.json()["doctor"]

    # Doctor 2: Unassigned to front desk user
    doc2_res = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "salutation": "Dr.",
            "fullName": "Rohan Kulkarni",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": "Tue", "startTime": "09:00", "endTime": "10:00", "label": "Morning"},
            ],
        },
    )
    assert doc2_res.status_code == 201, doc2_res.text
    doc2 = doc2_res.json()["doctor"]

    # Create Front Desk user assigned ONLY to doc1
    fd_username = f"fd_{suffix}"
    fd_password = "FrontDesk@123"
    fd_create = clinic_client.post(
        "/api/clinic-portal/front-desk",
        json={
            "displayName": "Reception Desk",
            "username": fd_username,
            "password": fd_password,
            "doctorIds": [doc1["id"]],
            "status": "active",
        },
    )
    assert fd_create.status_code == 201, fd_create.text

    fd_client = TestClient(app)
    fd_login = fd_client.post(
        "/api/frontdesk-auth/login",
        json={"username": fd_username, "password": fd_password, "rememberMe": False},
    )
    assert fd_login.status_code == 200, fd_login.text
    fd_client.headers.update({"X-CSRF-Token": fd_login.json()["csrfToken"]})

    return clinic_id, doc1, doc2, clinic_client, admin_client, fd_client


def test_90day_availability_schedule_leaves_capacity_closed_and_portals(monkeypatch):
    clinic_id, doc1, doc2, clinic_client, admin_client, fd_client = _create_individual_clinic_setup()
    today = today_ist()

    mon_slots = [s for s in doc1["slots"] if s["dayOfWeek"] == "Mon"]
    wed_slot = next(s for s in doc1["slots"] if s["dayOfWeek"] == "Wed")

    # Pick specific future dates
    next_fri = _next_date_for_weekday(today, "Fri", min_offset=1)
    next_mon = _next_date_for_weekday(today, "Mon", min_offset=1)
    next_wed = _next_date_for_weekday(today, "Wed", min_offset=1)
    second_wed = next_wed + timedelta(days=7)
    next_sun = _next_date_for_weekday(today, "Sun", min_offset=1)

    # 1) Full-day leave on next_fri
    # 2) Partial (slot-specific) leave on next_mon (Morning slot only; Evening stays open)
    # 3) Closed session (stopped) on second_wed
    with SessionLocal() as db:
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=uuid.UUID(doc1["id"]),
                branch_id=None,
                unavailable_date=next_fri,
                is_full_day=True,
                reason="Medical conference",
            )
        )
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=uuid.UUID(doc1["id"]),
                branch_id=None,
                unavailable_date=next_mon,
                is_full_day=False,
                slot_id=uuid.UUID(mon_slots[0]["id"]),
                reason="Morning rounds",
            )
        )
        db.add(
            QueueSession(
                clinic_id=uuid.UUID(clinic_id),
                doctor_id=uuid.UUID(doc1["id"]),
                branch_id=None,
                queue_date=second_wed,
                slot_start_time=wed_slot["startTime"],
                slot_end_time=wed_slot["endTime"],
                status="stopped",
                status_reason="Closed early",
            )
        )
        db.commit()

    # 4) Fill next_wed's single 1-spot slot so it becomes "full"
    book_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": next_wed.isoformat(),
            "slotId": wed_slot["id"],
            "bookingSource": "phone",
            "patientName": "Asha Verma",
            "patientPhone": "+919876543210",
        },
    )
    assert book_res.status_code == 201, book_res.text
    booking_id = book_res.json()["token"]["id"]

    # Fetch availability from Clinic Portal
    res = clinic_client.get(
        "/api/clinic-portal/queue/availability",
        params={"doctorId": doc1["id"]},
    )
    assert res.status_code == 200, res.text
    data = res.json()

    assert data["bookingWindow"]["minDate"] == today.isoformat()
    assert data["bookingWindow"]["maxDate"] == (today + timedelta(days=90)).isoformat()
    assert data["bookingWindow"]["maxAdvanceDays"] == 90
    assert data["workingDays"] == ["Mon", "Wed", "Fri"]
    assert len(data["days"]) == 91
    assert data["summary"]["totalDays"] == 91

    by_date = {d["date"]: d for d in data["days"]}

    # Sunday -> no_opd
    assert by_date[next_sun.isoformat()]["status"] == "no_opd"
    assert by_date[next_sun.isoformat()]["totalSlots"] == 0

    # next_fri -> full-day leave
    fri_day = by_date[next_fri.isoformat()]
    assert fri_day["status"] == "leave"
    assert fri_day["bookableSlots"] == 0
    assert fri_day["unavailableSlots"] == 1
    assert fri_day["unavailabilityReason"] == "Medical conference"

    # next_mon -> partial leave (1 unavailable, 1 open with 1 spot)
    mon_day = by_date[next_mon.isoformat()]
    assert mon_day["status"] == "available"
    assert mon_day["totalSlots"] == 2
    assert mon_day["unavailableSlots"] == 1
    assert mon_day["openSlots"] == 1
    assert mon_day["remainingSpots"] == 1

    # next_wed -> full (1/1 booked)
    wed_day = by_date[next_wed.isoformat()]
    assert wed_day["status"] == "full"
    assert wed_day["fullSlots"] == 1
    assert wed_day["openSlots"] == 0
    assert wed_day["bookableSlots"] == 1
    assert wed_day["totalSpots"] == 1
    assert wed_day["bookedCount"] == 1
    assert wed_day["remainingSpots"] == 0

    # second_wed -> closed session
    wed2_day = by_date[second_wed.isoformat()]
    assert wed2_day["status"] == "closed"
    assert wed2_day["closedSlots"] == 1
    assert wed2_day["bookableSlots"] == 0

    # Parity across Super Admin and Front Desk portals
    admin_res = admin_client.get(
        f"/api/clinics/{clinic_id}/queue/availability",
        params={"doctorId": doc1["id"]},
    )
    assert admin_res.status_code == 200, admin_res.text
    assert admin_res.json()["summary"] == data["summary"]

    fd_res = fd_client.get(
        "/api/frontdesk-portal/queue/availability",
        params={"doctorId": doc1["id"]},
    )
    assert fd_res.status_code == 200, fd_res.text
    assert fd_res.json()["summary"] == data["summary"]

    # Front Desk cannot view unassigned doctor's availability
    fd_unassigned = fd_client.get(
        "/api/frontdesk-portal/queue/availability",
        params={"doctorId": doc2["id"]},
    )
    assert fd_unassigned.status_code == 403
    assert fd_unassigned.json()["code"] == "DOCTOR_NOT_ASSIGNED"

    # Cancelling the booking on next_wed frees capacity and flips status back to "available"
    cancel_res = clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{booking_id}/action",
        json={"action": "cancel", "reason": "Patient rescheduled"},
    )
    assert cancel_res.status_code == 200, cancel_res.text

    res_after_cancel = clinic_client.get(
        "/api/clinic-portal/queue/availability",
        params={"doctorId": doc1["id"]},
    )
    assert res_after_cancel.status_code == 200
    wed_after = {d["date"]: d for d in res_after_cancel.json()["days"]}[next_wed.isoformat()]
    assert wed_after["status"] == "available"
    assert wed_after["remainingSpots"] == 1

    # Today's slots become "past" after their end time
    today_dow = VALID_DAYS[today.weekday()]
    if today_dow in ("Mon", "Wed", "Fri"):
        monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "23:55")
        late_res = clinic_client.get(
            "/api/clinic-portal/queue/availability",
            params={"doctorId": doc1["id"]},
        )
        assert late_res.status_code == 200
        assert late_res.json()["days"][0]["status"] == "past"


def test_group_clinic_branch_scoped_availability():
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9196{uuid.uuid4().int % 100000000:08d}"
    email = f"avail-grp-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}grp-{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Group Health {suffix}",
            slug=slug,
            token_prefix="GRP",
            clinic_type="group",
            password_hash=hash_password(password),
            city="Mumbai",
            state="Maharashtra",
            country="India",
            pincode="400001",
            address_line_1="Nariman Point",
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch_a = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Andheri Wing",
            branch_code="AND",
            city="Mumbai",
            state="Maharashtra",
            country="India",
            pincode="400053",
            address_line_1="Link Road",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Bandra Wing",
            branch_code="BAN",
            city="Mumbai",
            state="Maharashtra",
            country="India",
            pincode="400050",
            address_line_1="Hill Road",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.commit()
        branch_a_id = str(branch_a.id)
        branch_b_id = str(branch_b.id)

    client = TestClient(app)
    login = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert login.status_code == 200, login.text
    client.headers.update({"X-CSRF-Token": login.json()["csrfToken"]})

    # Doctor visits Branch A on Mon only, Branch B on Fri only
    doc_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "salutation": "Dr.",
            "fullName": "Siddharth Joshi",
            "specialization": "Dermatology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "branchMappings": [
                {
                    "branchId": branch_a_id,
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "10:00", "label": "Branch A Mon"},
                    ],
                },
                {
                    "branchId": branch_b_id,
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Fri", "startTime": "14:00", "endTime": "15:00", "label": "Branch B Fri"},
                    ],
                },
            ],
        },
    )
    assert doc_res.status_code == 201, doc_res.text
    doctor_id = doc_res.json()["doctor"]["id"]

    res_a = client.get(
        "/api/clinic-portal/queue/availability",
        params={"doctorId": doctor_id, "branchId": branch_a_id},
    )
    assert res_a.status_code == 200, res_a.text
    data_a = res_a.json()
    assert data_a["branch"]["id"] == branch_a_id
    assert data_a["workingDays"] == ["Mon"]

    res_b = client.get(
        "/api/clinic-portal/queue/availability",
        params={"doctorId": doctor_id, "branchId": branch_b_id},
    )
    assert res_b.status_code == 200, res_b.text
    data_b = res_b.json()
    assert data_b["branch"]["id"] == branch_b_id
    assert data_b["workingDays"] == ["Fri"]

    # Confirm Monday is available at Branch A and no_opd at Branch B, and vice versa for Friday
    today = today_ist()
    next_mon = _next_date_for_weekday(today, "Mon", min_offset=1).isoformat()
    next_fri = _next_date_for_weekday(today, "Fri", min_offset=1).isoformat()

    by_a = {d["date"]: d["status"] for d in data_a["days"]}
    by_b = {d["date"]: d["status"] for d in data_b["days"]}
    assert by_a[next_mon] == "available"
    assert by_a[next_fri] == "no_opd"
    assert by_b[next_mon] == "no_opd"
    assert by_b[next_fri] == "available"
