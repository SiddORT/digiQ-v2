"""End-to-end backend tests for OPD rooms, room conflict validation, clinic-doctor token codes,
and concurrent multi-OPD live queue switching.
"""

import uuid
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

from app.database import SessionLocal
from app.main import app
from app.models import ClinicBranch, ClinicDoctor, ClinicOpdRoom, ClinicRegistration, QueueBooking
from app.security import hash_password
from app.services import clinic_queue_service, notification_service
from app.services.patient_booking_service import VALID_DAYS, today_ist
from app.services.token_code_service import (
    backfill_missing_opd_room_codes,
    format_token_code_for_prefix,
    pick_unique_room_code,
)

TEST_SLUG_PREFIX = "test-opd-rooms-"


def _cleanup_test_clinics() -> None:
    with SessionLocal() as db:
        clinics = db.scalars(
            select(ClinicRegistration).where(ClinicRegistration.slug.like(f"{TEST_SLUG_PREFIX}%"))
        ).all()
        for c in clinics:
            db.delete(c)
        db.commit()


@pytest.fixture(autouse=True)
def isolate_and_cleanup(monkeypatch):
    # Isolate outbound messaging so tests never hit live SMTP/SMS gateways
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
    _cleanup_test_clinics()
    yield
    _cleanup_test_clinics()


def _create_logged_in_clinic(*, clinic_type: str = "individual", token_prefix: str | None = None):
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9195{uuid.uuid4().int % 100000000:08d}"
    email = f"opdrooms-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Sunrise Polyclinic {suffix}",
            slug=slug,
            token_prefix=token_prefix,
            clinic_type=clinic_type,
            password_hash=hash_password(password),
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560038",
            address_line_1="100 Feet Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        clinic_id = str(clinic.id)

    client = TestClient(app)
    login_res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    csrf = login_res.json()["csrfToken"]
    client.headers.update({"X-CSRF-Token": csrf})
    return client, {"id": clinic_id, "slug": slug, "phone": phone}


def test_opd_rooms_crud_and_slot_conflict_validation():
    client, _clinic = _create_logged_in_clinic(token_prefix="SUN")
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]

    # 1. Create two OPD rooms
    r1_res = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room 101", "roomCode": "RA", "floorOrWing": "Ground Floor"},
    )
    assert r1_res.status_code == 201, r1_res.text
    r1 = r1_res.json()["room"]
    assert r1["roomName"] == "Room 101"
    assert r1["roomCode"] == "RA"
    assert r1["status"] == "active"

    r2_res = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin B", "roomCode": "CB", "floorOrWing": "First Floor"},
    )
    assert r2_res.status_code == 201, r2_res.text
    r2 = r2_res.json()["room"]

    # Duplicate room name blocked (case-insensitive)
    dup_res = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "room 101"},
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "DUPLICATE_ROOM_NAME"

    # Update room
    upd_res = client.put(
        f"/api/clinic-portal/rooms/{r2['id']}",
        json={"roomName": "Cabin B1", "roomCode": "CC", "floorOrWing": "1st Floor", "status": "active"},
    )
    assert upd_res.status_code == 200, upd_res.text
    assert upd_res.json()["room"]["roomName"] == "Cabin B1"
    assert upd_res.json()["room"]["roomCode"] == "CC"

    # 2. Create Doctor 1 assigned to Room 101 today 09:00-13:00
    d1_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Ananya Sharma",
            "tokenPrefix": "AS",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "13:00",
                    "roomId": r1["id"],
                }
            ],
        },
    )
    assert d1_res.status_code == 201, d1_res.text
    d1 = d1_res.json()["doctor"]
    assert d1["slots"][0]["roomId"] == r1["id"]
    assert d1["slots"][0]["roomName"] == "Room 101"

    # 3. Doctor 2 attempting overlapping slot in SAME room (Room 101) -> 409 ROOM_SLOT_CONFLICT
    conflict_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "RM",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "10:00",
                    "endTime": "12:00",
                    "roomId": r1["id"],
                }
            ],
        },
    )
    assert conflict_res.status_code == 409, conflict_res.text
    assert conflict_res.json()["code"] == "ROOM_SLOT_CONFLICT"
    assert "Room 101" in conflict_res.json()["error"]
    assert "Dr. Ananya Sharma" in conflict_res.json()["error"]

    # 4. Doctor 2 with overlapping slot in DIFFERENT room (Cabin B1) -> ALLOWED!
    d2_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "RM",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "10:00",
                    "endTime": "12:00",
                    "roomId": r2["id"],
                }
            ],
        },
    )
    assert d2_res.status_code == 201, d2_res.text
    d2 = d2_res.json()["doctor"]
    assert d2["slots"][0]["roomId"] == r2["id"]
    assert d2["slots"][0]["roomName"] == "Cabin B1"

    # 5. Deactivate a room -> status changes to inactive
    deact_res = client.patch(
        f"/api/clinic-portal/rooms/{r2['id']}/status",
        json={"status": "inactive"},
    )
    assert deact_res.status_code == 200
    assert deact_res.json()["room"]["status"] == "inactive"


def test_clinic_doctor_token_codes_and_multi_opd_switching(monkeypatch):
    client, clinic_meta = _create_logged_in_clinic(token_prefix="SUN")
    today = today_ist()
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: today)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: "10:00")
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    r1 = client.post("/api/clinic-portal/rooms", json={"roomName": "Room 101", "roomCode": "RA"}).json()["room"]
    r2 = client.post("/api/clinic-portal/rooms", json={"roomName": "Room 102", "roomCode": "RB"}).json()["room"]

    # Create two doctors with same initials and no custom prefix -> must auto-derive distinct prefixes
    d1 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Amit Sharma",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": today_dow, "startTime": "09:00", "endTime": "13:00", "roomId": r1["id"]},
                {"dayOfWeek": today_dow, "startTime": "16:00", "endTime": "19:00", "roomId": r1["id"]},
                {"dayOfWeek": tomorrow_dow, "startTime": "09:00", "endTime": "12:00", "roomId": r1["id"]},
            ],
        },
    ).json()["doctor"]

    d2 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Ankit Sharma",
            "specialization": "Pediatrics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": today_dow, "startTime": "09:30", "endTime": "13:00", "roomId": r2["id"]},
            ],
        },
    ).json()["doctor"]

    assert d1["effectiveTokenPrefix"] != d2["effectiveTokenPrefix"]

    d1_today_am = next(s for s in d1["slots"] if s["dayOfWeek"] == today_dow and s["startTime"] == "09:00")
    d1_tomorrow_am = next(s for s in d1["slots"] if s["dayOfWeek"] == tomorrow_dow and s["startTime"] == "09:00")
    d2_today_am = next(s for s in d2["slots"] if s["dayOfWeek"] == today_dow and s["startTime"] == "09:30")

    # Issue walk-in tokens in both concurrent OPDs
    t1_res = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d1["id"],
            "bookingDate": today.isoformat(),
            "slotId": d1_today_am["id"],
            "bookingSource": "walk_in",
            "patientName": "Patient One",
            "patientPhone": "9876543210",
            "markArrived": True,
        },
    )
    assert t1_res.status_code == 201, t1_res.text
    t1 = t1_res.json()["token"]
    assert t1["tokenCode"] == "RA1"
    assert t1["roomName"] == "Room 101"

    t2_res = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d2["id"],
            "bookingDate": today.isoformat(),
            "slotId": d2_today_am["id"],
            "bookingSource": "walk_in",
            "patientName": "Patient Two",
            "patientPhone": "9876543211",
            "markArrived": True,
        },
    )
    assert t2_res.status_code == 201, t2_res.text
    t2 = t2_res.json()["token"]
    assert t2["tokenCode"] == "RB1"
    assert t2["tokenCode"] != t1["tokenCode"]
    assert t2["roomName"] == "Room 102"

    # Start Room 101 session and put Patient One IN consultation
    start_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": d1["id"],
            "bookingDate": today.isoformat(),
            "slotId": d1_today_am["id"],
            "action": "start",
        },
    )
    assert start_res.status_code == 200, start_res.text

    in_res = client.post(
        f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
        json={"action": "start_consultation"},
    )
    assert in_res.status_code == 200, in_res.text

    # Active OPDs endpoint must return ALL 3 today slots (2 for d1, 1 for d2) with room & live token data
    active_res = client.get(f"/api/clinic-portal/queue/active-opds?date={today.isoformat()}")
    assert active_res.status_code == 200, active_res.text
    opds = active_res.json()["opds"]
    assert len(opds) == 3
    opd_by_slot = {o["slotId"]: o for o in opds}
    assert opd_by_slot[d1_today_am["id"]]["roomName"] == "Room 101"
    assert opd_by_slot[d1_today_am["id"]]["currentToken"]["tokenCode"] == t1["tokenCode"]
    assert opd_by_slot[d2_today_am["id"]]["roomName"] == "Room 102"
    assert opd_by_slot[d2_today_am["id"]]["nextToken"]["tokenCode"] == t2["tokenCode"]

    # Clinic Dashboard liveQueues must also return ALL 3 today slots (not just 1 per doctor!)
    dash_res = client.get("/api/clinic-portal/dashboard")
    assert dash_res.status_code == 200, dash_res.text
    live_queues = dash_res.json()["liveQueues"]
    assert len(live_queues) == 3
    lq_by_slot = {q["slot"]["id"]: q for q in live_queues}
    assert lq_by_slot[d1_today_am["id"]]["room"]["roomName"] == "Room 101"
    assert lq_by_slot[d2_today_am["id"]]["room"]["roomName"] == "Room 102"

    # Reschedule t2 to tomorrow for d1? (Reschedule stays on same doctor -> let's test d1 second token)
    t3_res = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d1["id"],
            "bookingDate": today.isoformat(),
            "slotId": d1_today_am["id"],
            "bookingSource": "phone",
            "patientName": "Patient Three",
            "patientPhone": "9876543212",
            "markArrived": False,
        },
    )
    assert t3_res.status_code == 201
    t3 = t3_res.json()["token"]
    assert t3["tokenCode"] == "RA2"

    resched_res = client.post(
        f"/api/clinic-portal/queue/tokens/{t3['id']}/reschedule",
        json={
            "bookingDate": tomorrow.isoformat(),
            "slotId": d1_tomorrow_am["id"],
            "reason": "Patient requested tomorrow",
        },
    )
    assert resched_res.status_code == 200, resched_res.text
    moved = resched_res.json()["token"]
    assert moved["tokenCode"] == "RA1"
    assert moved["roomName"] == "Room 101"

    # Public availability API returns room info on slots
    pub_avail = client.get(
        f"/api/patient/public/{clinic_meta['slug']}/doctors/{d1['id']}/availability"
    )
    assert pub_avail.status_code == 200, pub_avail.text
    today_day = next(d for d in pub_avail.json()["days"] if d["date"] == today.isoformat())
    am_slot = next(s for s in today_day["slots"] if s["id"] == d1_today_am["id"])
    assert am_slot["roomId"] == r1["id"]
    assert am_slot["roomName"] == "Room 101"


def test_doctor_token_prefix_auto_generation_and_validation():
    client, _clinic = _create_logged_in_clinic(token_prefix="SUN")

    # 1. Omitted tokenPrefix -> strips honorific "Dr." and persists auto-generated code ("ASH")
    r1 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Ananya Sharma",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert r1.status_code == 201, r1.text
    d1 = r1.json()["doctor"]
    assert d1["tokenPrefix"] == "ASH"
    assert d1["effectiveTokenPrefix"] == "ASH"

    # Confirm persisted in DB (not NULL)
    with SessionLocal() as db:
        db_d1 = db.get(ClinicDoctor, uuid.UUID(d1["id"]))
        assert db_d1 is not None
        assert db_d1.token_prefix == "ASH"

    # 2. Blank whitespace tokenPrefix + same initials -> avoids collision with "ASH"
    r2 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Prof. Aarav Sharma",
            "tokenPrefix": "   ",
            "specialization": "Neurology",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert r2.status_code == 201, r2.text
    d2 = r2.json()["doctor"]
    assert d2["tokenPrefix"] is not None
    assert 2 <= len(d2["tokenPrefix"]) <= 6
    assert d2["tokenPrefix"] == "AS"
    assert d2["tokenPrefix"] != d1["tokenPrefix"]

    # 3. Custom edited tokenPrefix on create -> persisted as uppercase
    r3 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "rm99",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert r3.status_code == 201, r3.text
    d3 = r3.json()["doctor"]
    assert d3["tokenPrefix"] == "RM99"
    assert d3["effectiveTokenPrefix"] == "RM99"

    # 4. Invalid tokenPrefix -> 400 INVALID_TOKEN_PREFIX
    bad_short = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Rao",
            "tokenPrefix": "K",
            "specialization": "Dermatology",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert bad_short.status_code == 400, bad_short.text
    assert bad_short.json()["code"] == "INVALID_TOKEN_PREFIX"

    bad_long = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Rao",
            "tokenPrefix": "TOOLONG1",
            "specialization": "Dermatology",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert bad_long.status_code == 400, bad_long.text
    assert bad_long.json()["code"] == "INVALID_TOKEN_PREFIX"

    # 5. Duplicate custom tokenPrefix on create -> 409 DUPLICATE_DOCTOR_TOKEN_PREFIX
    dup_create = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Rao",
            "tokenPrefix": "ash",
            "specialization": "Dermatology",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert dup_create.status_code == 409, dup_create.text
    assert dup_create.json()["code"] == "DUPLICATE_DOCTOR_TOKEN_PREFIX"

    # 6. Duplicate custom tokenPrefix on update -> 409 DUPLICATE_DOCTOR_TOKEN_PREFIX
    dup_update = client.put(
        f"/api/clinic-portal/doctors/{d3['id']}",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "ASH",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert dup_update.status_code == 409, dup_update.text
    assert dup_update.json()["code"] == "DUPLICATE_DOCTOR_TOKEN_PREFIX"

    # 7. Custom edited tokenPrefix on update -> persisted
    upd_custom = client.put(
        f"/api/clinic-portal/doctors/{d3['id']}",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "ORTH1",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert upd_custom.status_code == 200, upd_custom.text
    assert upd_custom.json()["doctor"]["tokenPrefix"] == "ORTH1"

    # 8. Updating with blank tokenPrefix -> auto-generates and persists a unique code
    upd_blank = client.put(
        f"/api/clinic-portal/doctors/{d3['id']}",
        json={
            "fullName": "Dr. Rohan Mehta",
            "tokenPrefix": "",
            "specialization": "Orthopedics",
            "avgConsultationMinutes": 15,
            "status": "active",
        },
    )
    assert upd_blank.status_code == 200, upd_blank.text
    updated_d3 = upd_blank.json()["doctor"]
    assert updated_d3["tokenPrefix"] == "RME"
    assert updated_d3["effectiveTokenPrefix"] == "RME"

    with SessionLocal() as db:
        db_d3 = db.get(ClinicDoctor, uuid.UUID(d3["id"]))
        assert db_d3 is not None
        assert db_d3.token_prefix == "RME"


def test_opd_room_short_code_auto_generation_and_deduplication():
    client, _clinic = _create_logged_in_clinic(token_prefix="GEN")

    # 1. Auto-generated room codes assign sequential letters A, B, C, ... regardless of room name
    cases = [
        ("Room 1", None, "A"),
        ("Room 101", "", "B"),
        ("Cabin B", "   ", "C"),
        ("Pediatrics", None, "D"),
        ("ENT", None, "E"),
    ]
    created_by_name = {}
    for name, raw_code, expected_code in cases:
        payload = {"roomName": name}
        if raw_code is not None:
            payload["roomCode"] = raw_code
        res = client.post("/api/clinic-portal/rooms", json=payload)
        assert res.status_code == 201, f"{name}: {res.text}"
        room = res.json()["room"]
        assert room["roomCode"] == expected_code, f"{name}: got {room['roomCode']}, expected {expected_code}"
        created_by_name[name] = room

    # Sequential letter roll-over past Z -> AB, AC, AD (skipping AA)
    all_single_letters = {chr(ord("A") + i) for i in range(26)}
    assert pick_unique_room_code("Overflow 1", all_single_letters) == "AB"
    assert pick_unique_room_code("Overflow 2", all_single_letters | {"AB"}) == "AC"
    assert pick_unique_room_code("Overflow 3", all_single_letters | {"AB", "AC"}) == "AD"

    # 2. Custom alphabetical roomCode (1-2 letters) is preserved on create and update; blank on update picks next available letter
    custom_res = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room 5", "roomCode": "vp"},
    )
    assert custom_res.status_code == 201, custom_res.text
    custom_room = custom_res.json()["room"]
    assert custom_room["roomCode"] == "VP"

    upd_custom = client.put(
        f"/api/clinic-portal/rooms/{custom_room['id']}",
        json={"roomName": "VIP Room 5", "roomCode": "xy", "status": "active"},
    )
    assert upd_custom.status_code == 200, upd_custom.text
    assert upd_custom.json()["room"]["roomCode"] == "XY"

    upd_blank = client.put(
        f"/api/clinic-portal/rooms/{custom_room['id']}",
        json={"roomName": "VIP Room 5", "roomCode": "   ", "status": "active"},
    )
    assert upd_blank.status_code == 200, upd_blank.text
    assert upd_blank.json()["room"]["roomCode"] == "F"

    # Updating "Room 1" (which holds "A") with blank code keeps "A" (does not collide with itself)
    r1_room = created_by_name["Room 1"]
    upd_self = client.patch(
        f"/api/clinic-portal/rooms/{r1_room['id']}",
        json={"roomName": "Room 1", "roomCode": "", "status": "active"},
    )
    assert upd_self.status_code == 200, upd_self.text
    assert upd_self.json()["room"]["roomCode"] == "A"

    # 3. Invalid characters (digits, symbols, spaces, >2 letters) rejected on create and update -> 400 INVALID_ROOM_CODE
    for bad_code in ("R1", "R101", "1", "A-1", "A!", "A B", "ABC"):
        bad_create = client.post(
            "/api/clinic-portal/rooms",
            json={"roomName": f"Bad Room {bad_code}", "roomCode": bad_code},
        )
        assert bad_create.status_code == 400, f"create {bad_code}: {bad_create.text}"
        assert bad_create.json()["code"] == "INVALID_ROOM_CODE"

        bad_update = client.put(
            f"/api/clinic-portal/rooms/{custom_room['id']}",
            json={"roomName": "VIP Room 5", "roomCode": bad_code, "status": "active"},
        )
        assert bad_update.status_code == 400, f"update {bad_code}: {bad_update.text}"
        assert bad_update.json()["code"] == "INVALID_ROOM_CODE"

    # 4. Duplicate roomCode (case-insensitive) rejected on create and update -> 409 DUPLICATE_ROOM_CODE
    dup_create = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Duplicate Prefix Room", "roomCode": "a"},
    )
    assert dup_create.status_code == 409, dup_create.text
    assert dup_create.json()["code"] == "DUPLICATE_ROOM_CODE"

    dup_update = client.put(
        f"/api/clinic-portal/rooms/{custom_room['id']}",
        json={"roomName": "VIP Room 5", "roomCode": "b", "status": "active"},
    )
    assert dup_update.status_code == 409, dup_update.text
    assert dup_update.json()["code"] == "DUPLICATE_ROOM_CODE"


def test_opd_room_short_code_branch_scope_independence():
    client, clinic_meta = _create_logged_in_clinic(clinic_type="group", token_prefix="GRP")
    clinic_uuid = uuid.UUID(clinic_meta["id"])

    with SessionLocal() as db:
        b1 = ClinicBranch(
            clinic_id=clinic_uuid,
            branch_name="Indiranagar Branch",
            branch_code="IND",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560038",
            address_line_1="100 Feet Road",
            is_primary=True,
            status="active",
        )
        b2 = ClinicBranch(
            clinic_id=clinic_uuid,
            branch_name="Whitefield Branch",
            branch_code="WHT",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560066",
            address_line_1="ITPL Main Road",
            is_primary=False,
            status="active",
        )
        db.add_all([b1, b2])
        db.commit()
        b1_id = str(b1.id)
        b2_id = str(b2.id)

    # First room in two different branches -> both independently get "A"
    r_b1 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room 1", "branchId": b1_id},
    )
    assert r_b1.status_code == 201, r_b1.text
    assert r_b1.json()["room"]["roomCode"] == "A"

    r_b2 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room 1", "branchId": b2_id},
    )
    assert r_b2.status_code == 201, r_b2.text
    assert r_b2.json()["room"]["roomCode"] == "A"

    # Second room in Branch 1 gets "B" independently
    r_b1_second = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Reception 1", "branchId": b1_id},
    )
    assert r_b1_second.status_code == 201, r_b1_second.text
    assert r_b1_second.json()["room"]["roomCode"] == "B"

    # Duplicate prefix within Branch 1 is rejected, while same prefix in Branch 2 is allowed
    dup_b1 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room Duplicate", "roomCode": "B", "branchId": b1_id},
    )
    assert dup_b1.status_code == 409, dup_b1.text
    assert dup_b1.json()["code"] == "DUPLICATE_ROOM_CODE"

    ok_b2 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room 2", "roomCode": "B", "branchId": b2_id},
    )
    assert ok_b2.status_code == 201, ok_b2.text
    assert ok_b2.json()["room"]["roomCode"] == "B"


def test_backfill_missing_opd_room_codes_is_scoped_and_idempotent():
    _, indiv_meta = _create_logged_in_clinic(clinic_type="individual", token_prefix="IND")
    _, group_meta = _create_logged_in_clinic(clinic_type="group", token_prefix="GRP")
    indiv_id = uuid.UUID(indiv_meta["id"])
    group_id = uuid.UUID(group_meta["id"])

    from datetime import datetime, timezone

    t0 = datetime(2026, 1, 1, 9, 0, 0, tzinfo=timezone.utc)

    with SessionLocal() as db:
        b1 = ClinicBranch(
            clinic_id=group_id,
            branch_name="North Branch",
            branch_code="NTH",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560001",
            address_line_1="MG Road",
            is_primary=True,
            status="active",
        )
        b2 = ClinicBranch(
            clinic_id=group_id,
            branch_name="South Branch",
            branch_code="STH",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560002",
            address_line_1="Jayanagar",
            is_primary=False,
            status="active",
        )
        db.add_all([b1, b2])
        db.flush()

        # Individual clinic rooms: mix of existing non-blank, NULL, empty, whitespace, colliding, and edge names
        indiv_existing_custom = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="VIP Consultation",
            room_code="vip-1",
            created_at=t0,
        )
        indiv_existing_cb = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="Legacy Bay",
            room_code="cb",
            created_at=t0 + timedelta(seconds=1),
        )
        indiv_null_r1 = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="Room 1",
            room_code=None,
            created_at=t0 + timedelta(seconds=2),
        )
        indiv_empty_r1_dup = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="Reception 1",
            room_code="",
            created_at=t0 + timedelta(seconds=3),
        )
        indiv_spaces_cb_dup = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="Cabin B",
            room_code="   ",
            created_at=t0 + timedelta(seconds=4),
        )
        indiv_symbols = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="---",
            room_code=None,
            created_at=t0 + timedelta(seconds=5),
        )
        indiv_long = ClinicOpdRoom(
            clinic_id=indiv_id,
            branch_id=None,
            room_name="Super Specialty Cardiology Consultation Room 987654321",
            room_code=None,
            created_at=t0 + timedelta(seconds=6),
        )

        # Group clinic rooms across two branches (independent branch scopes)
        grp_b1_r1 = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=b1.id,
            room_name="Room 1",
            room_code=None,
            created_at=t0 + timedelta(seconds=7),
        )
        grp_b1_r1_dup = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=b1.id,
            room_name="Reception 1",
            room_code="",
            created_at=t0 + timedelta(seconds=8),
        )
        grp_b2_r1 = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=b2.id,
            room_name="Room 1",
            room_code="  ",
            created_at=t0 + timedelta(seconds=9),
        )
        grp_b2_existing = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=b2.id,
            room_name="Pediatrics",
            room_code="KEEP-PED",
            created_at=t0 + timedelta(seconds=10),
        )

        all_rooms = [
            indiv_existing_custom,
            indiv_existing_cb,
            indiv_null_r1,
            indiv_empty_r1_dup,
            indiv_spaces_cb_dup,
            indiv_symbols,
            indiv_long,
            grp_b1_r1,
            grp_b1_r1_dup,
            grp_b2_r1,
            grp_b2_existing,
        ]
        db.add_all(all_rooms)
        db.commit()

        room_ids = {
            "indiv_existing_custom": indiv_existing_custom.id,
            "indiv_existing_cb": indiv_existing_cb.id,
            "indiv_null_r1": indiv_null_r1.id,
            "indiv_empty_r1_dup": indiv_empty_r1_dup.id,
            "indiv_spaces_cb_dup": indiv_spaces_cb_dup.id,
            "indiv_symbols": indiv_symbols.id,
            "indiv_long": indiv_long.id,
            "grp_b1_r1": grp_b1_r1.id,
            "grp_b1_r1_dup": grp_b1_r1_dup.id,
            "grp_b2_r1": grp_b2_r1.id,
            "grp_b2_existing": grp_b2_existing.id,
        }

        # First backfill run populates all 8 missing/blank rooms
        updated_first = backfill_missing_opd_room_codes(db)
        db.commit()
        assert updated_first >= 8

    with SessionLocal() as db:
        by_key = {
            k: db.get(ClinicOpdRoom, rid).room_code for k, rid in room_ids.items()
        }

        # Existing non-blank codes are completely untouched
        assert by_key["indiv_existing_custom"] == "vip-1"
        assert by_key["indiv_existing_cb"] == "cb"
        assert by_key["grp_b2_existing"] == "KEEP-PED"

        # Missing / blank codes are filled sequentially (A, B, C, ...) within (clinic_id, branch_id) scope
        assert by_key["indiv_null_r1"] == "A"
        assert by_key["indiv_empty_r1_dup"] == "B"
        assert by_key["indiv_spaces_cb_dup"] == "C"
        assert by_key["indiv_symbols"] == "D"
        assert by_key["indiv_long"] == "E"

        # Group branches get independent sequential scopes
        assert by_key["grp_b1_r1"] == "A"
        assert by_key["grp_b1_r1_dup"] == "B"
        assert by_key["grp_b2_r1"] == "A"

        # Second backfill run is idempotent: 0 rows updated and all codes unchanged
        updated_second = backfill_missing_opd_room_codes(db)
        db.commit()
        assert updated_second == 0

        after_second = {
            k: db.get(ClinicOpdRoom, rid).room_code for k, rid in room_ids.items()
        }
        assert after_second == by_key


def test_room_specific_token_continuous_daily_counter_reset_custom_and_fallback():
    """Verify room-specific A1/B1 tokens:
    - Sequential default room codes (A, B) -> A1, A2, B1 (no leading zeros)
    - Continuous daily numbering across multiple slots and doctors sharing the same room
    - Automatic daily reset on the next day (A1 again)
    - Digit-ending custom room codes (R1 -> R1-1, R1-2)
    - Unassigned-room T fallback (T1, T2 across slots on same day, resets next day)
    - Database partial unique index enforces unique (room_id, booking_date, token_number)
    """
    from sqlalchemy.exc import IntegrityError

    # Unit checks for token code formatter
    assert format_token_code_for_prefix("A", 1) == "A1"
    assert format_token_code_for_prefix("A", 21) == "A21"
    assert format_token_code_for_prefix("R1", 1) == "R1-1"
    assert format_token_code_for_prefix("R101", 12) == "R101-12"
    assert format_token_code_for_prefix(None, 3) == "T3"
    assert format_token_code_for_prefix("  ", 4) == "T4"

    client, _clinic = _create_logged_in_clinic(token_prefix="TST")
    day1 = today_ist() + timedelta(days=1)
    day2 = today_ist() + timedelta(days=2)
    day1_dow = VALID_DAYS[day1.weekday()]
    day2_dow = VALID_DAYS[day2.weekday()]

    # Create rooms: Room A (auto -> A), Room B (auto -> B), Room Custom (PR)
    room_a = client.post("/api/clinic-portal/rooms", json={"roomName": "Consultation 1"}).json()["room"]
    room_b = client.post("/api/clinic-portal/rooms", json={"roomName": "Consultation 2"}).json()["room"]
    room_pr = client.post(
        "/api/clinic-portal/rooms", json={"roomName": "Procedure Room", "roomCode": "PR"}
    ).json()["room"]
    assert room_a["roomCode"] == "A"
    assert room_b["roomCode"] == "B"
    assert room_pr["roomCode"] == "PR"

    # Doctor 1: Morning & Afternoon slots in Room A on day1, Morning in Room A on day2,
    # plus an unassigned-room slot on day1 and day2
    d1 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Priya Nair",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": day1_dow, "startTime": "09:00", "endTime": "11:00", "roomId": room_a["id"]},
                {"dayOfWeek": day1_dow, "startTime": "14:00", "endTime": "16:00", "roomId": room_a["id"]},
                {"dayOfWeek": day2_dow, "startTime": "09:00", "endTime": "11:00", "roomId": room_a["id"]},
                {"dayOfWeek": day1_dow, "startTime": "11:00", "endTime": "12:00", "roomId": None},
                {"dayOfWeek": day2_dow, "startTime": "11:00", "endTime": "12:00", "roomId": None},
            ],
        },
    ).json()["doctor"]

    # Doctor 2: Evening slot in Room A on day1, Morning in Room B, Morning in Room R1, Afternoon unassigned
    d2 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Vikram Joshi",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": day1_dow, "startTime": "17:00", "endTime": "19:00", "roomId": room_a["id"]},
                {"dayOfWeek": day1_dow, "startTime": "09:00", "endTime": "11:00", "roomId": room_b["id"]},
                {"dayOfWeek": day1_dow, "startTime": "11:30", "endTime": "13:00", "roomId": room_pr["id"]},
                {"dayOfWeek": day1_dow, "startTime": "15:00", "endTime": "16:00", "roomId": None},
            ],
        },
    ).json()["doctor"]

    def _slot(doc, dow, start):
        return next(s for s in doc["slots"] if s["dayOfWeek"] == dow and s["startTime"] == start)

    def _issue(doc_id, target_date, slot_id, name, phone):
        res = client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doc_id,
                "bookingDate": target_date.isoformat(),
                "slotId": slot_id,
                "bookingSource": "walk_in",
                "patientName": name,
                "patientPhone": phone,
            },
        )
        assert res.status_code == 201, res.text
        return res.json()["token"]

    # Room A continuous numbering across morning slot, afternoon slot, and second doctor's evening slot on day1
    a1 = _issue(d1["id"], day1, _slot(d1, day1_dow, "09:00")["id"], "P1", "9800000001")
    a2 = _issue(d1["id"], day1, _slot(d1, day1_dow, "09:00")["id"], "P2", "9800000002")
    a3 = _issue(d1["id"], day1, _slot(d1, day1_dow, "14:00")["id"], "P3", "9800000003")
    a4 = _issue(d2["id"], day1, _slot(d2, day1_dow, "17:00")["id"], "P4", "9800000004")
    assert [a1["tokenCode"], a2["tokenCode"], a3["tokenCode"], a4["tokenCode"]] == ["A1", "A2", "A3", "A4"]
    assert [a1["tokenNumber"], a2["tokenNumber"], a3["tokenNumber"], a4["tokenNumber"]] == [1, 2, 3, 4]

    # Room A resets automatically on day2
    a1_next_day = _issue(d1["id"], day2, _slot(d1, day2_dow, "09:00")["id"], "P5", "9800000005")
    assert a1_next_day["tokenCode"] == "A1"
    assert a1_next_day["tokenNumber"] == 1

    # Room B has its own independent counter
    b1 = _issue(d2["id"], day1, _slot(d2, day1_dow, "09:00")["id"], "P6", "9800000006")
    b2 = _issue(d2["id"], day1, _slot(d2, day1_dow, "09:00")["id"], "P7", "9800000007")
    assert [b1["tokenCode"], b2["tokenCode"]] == ["B1", "B2"]

    # Custom 2-letter room code PR issues PR1, PR2
    pr_1 = _issue(d2["id"], day1, _slot(d2, day1_dow, "11:30")["id"], "P8", "9800000008")
    pr_2 = _issue(d2["id"], day1, _slot(d2, day1_dow, "11:30")["id"], "P9", "9800000009")
    assert [pr_1["tokenCode"], pr_2["tokenCode"]] == ["PR1", "PR2"]

    # Unassigned room fallback T1, T2 continuously across different doctors/slots on day1, resets to T1 on day2
    t1 = _issue(d1["id"], day1, _slot(d1, day1_dow, "11:00")["id"], "P10", "9800000010")
    t2 = _issue(d2["id"], day1, _slot(d2, day1_dow, "15:00")["id"], "P11", "9800000011")
    t1_day2 = _issue(d1["id"], day2, _slot(d1, day2_dow, "11:00")["id"], "P12", "9800000012")
    assert [t1["tokenCode"], t2["tokenCode"], t1_day2["tokenCode"]] == ["T1", "T2", "T1"]

    # Database uniqueness safeguard rejects duplicate (room_id, booking_date, token_number)
    with SessionLocal() as db:
        existing_a1 = db.get(QueueBooking, uuid.UUID(a1["id"]))
        assert existing_a1 is not None
        dup_row = QueueBooking(
            clinic_id=existing_a1.clinic_id,
            branch_id=None,
            doctor_id=uuid.UUID(d2["id"]),
            slot_id=uuid.UUID(_slot(d2, day1_dow, "17:00")["id"]),
            room_id=uuid.UUID(room_a["id"]),
            room_name=room_a["roomName"],
            booking_date=day1,
            slot_start_time="17:00",
            slot_end_time="19:00",
            token_number=1,
            token_code="A1",
            queue_position=99,
            booking_source="walk_in",
            patient_name="Dup Test",
            patient_phone="+919800000099",
            avg_consultation_minutes=15,
            tentative_time="17:00",
            recommended_arrival_time="16:50",
            status="booked",
        )
        db.add(dup_row)
        with pytest.raises(IntegrityError):
            db.flush()
        db.rollback()



