"""Backend tests for the public Waiting Room TV Display endpoint
(GET /api/clinic-portal/public/{slug}/display).
"""

import json
import uuid
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import SessionLocal
from app.main import app
from app.models import ClinicBranch, ClinicRegistration, QueueSession
from app.security import hash_password
from app.services import notification_service
from app.services.patient_booking_service import IST, VALID_DAYS, today_ist

TEST_SLUG_PREFIX = "test-waiting-tv-"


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
    monkeypatch.setattr(
        notification_service,
        "dispatch_template_notifications",
        lambda *args, **kwargs: None,
    )
    _cleanup_test_clinics()
    yield
    _cleanup_test_clinics()


def _create_logged_in_clinic(*, clinic_type: str = "individual", token_prefix: str = "TVH"):
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9194{uuid.uuid4().int % 100000000:08d}"
    email = f"tv-clinic-{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Beacon Health {suffix}",
            slug=slug,
            token_prefix=token_prefix,
            clinic_type=clinic_type,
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

    client = TestClient(app)
    login_res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": phone, "password": password, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})
    return client, {"id": clinic_id, "slug": slug, "phone": phone, "email": email}


def test_public_waiting_room_display_concurrent_opds_and_privacy():
    client, clinic = _create_logged_in_clinic(token_prefix="BCN")
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]

    # Create two OPD rooms
    r1 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room 101", "roomCode": "R101", "floorOrWing": "Ground Floor"},
    ).json()["room"]
    r2 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room 102", "roomCode": "R102", "floorOrWing": "First Floor"},
    ).json()["room"]

    # Create two active doctors running concurrent OPDs today (00:01 - 23:59 so always live)
    d1_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Meera Kulkarni",
            "tokenPrefix": "MK",
            "specialization": "Cardiology",
            "qualification": "MD, DM",
            "phone": "+919811112222",
            "email": "meera.private@example.com",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "00:01",
                    "endTime": "23:59",
                    "label": "Full Day OPD",
                    "roomId": r1["id"],
                }
            ],
        },
    )
    assert d1_res.status_code == 201, d1_res.text
    d1 = d1_res.json()["doctor"]
    d1_slot_id = d1["slots"][0]["id"]

    d2_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Rajesh Nair",
            "tokenPrefix": "RN",
            "specialization": "Pediatrics",
            "qualification": "MD",
            "phone": "+919833334444",
            "email": "rajesh.private@example.com",
            "avgConsultationMinutes": 10,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "00:01",
                    "endTime": "23:59",
                    "label": "Pediatric OPD",
                    "roomId": r2["id"],
                }
            ],
        },
    )
    assert d2_res.status_code == 201, d2_res.text
    d2 = d2_res.json()["doctor"]
    d2_slot_id = d2["slots"][0]["id"]

    # Issue 3 manual tokens for Dr. Meera and start consultation on token 1
    p1_name = "Aarav Deshmukh"
    p1_phone = "9876543210"
    p2_name = "Priya Joshi"
    p2_phone = "9876543211"
    p3_name = "Rohan Patil"
    p3_phone = "9876543212"

    t1 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d1["id"],
            "bookingDate": today_iso,
            "slotId": d1_slot_id,
            "bookingSource": "walk_in",
            "patientName": p1_name,
            "patientPhone": p1_phone,
            "notes": "Sensitive clinical note",
            "markArrived": True,
        },
    ).json()["token"]
    t2 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d1["id"],
            "bookingDate": today_iso,
            "slotId": d1_slot_id,
            "bookingSource": "walk_in",
            "patientName": p2_name,
            "patientPhone": p2_phone,
            "markArrived": True,
        },
    ).json()["token"]
    t3 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": d1["id"],
            "bookingDate": today_iso,
            "slotId": d1_slot_id,
            "bookingSource": "phone",
            "patientName": p3_name,
            "patientPhone": p3_phone,
            "markArrived": False,
        },
    ).json()["token"]

    start_session_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": d1["id"],
            "bookingDate": today_iso,
            "slotId": d1_slot_id,
            "action": "start",
        },
    )
    assert start_session_res.status_code == 200, start_session_res.text

    start_res = client.post(
        f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
        json={"action": "start_consultation"},
    )
    assert start_res.status_code == 200, start_res.text

    # Pause Dr. Rajesh's session
    pause_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": d2["id"],
            "bookingDate": today_iso,
            "slotId": d2_slot_id,
            "action": "pause",
            "reason": "Doctor attending urgent ward call",
        },
    )
    assert pause_res.status_code == 200, pause_res.text

    # Call public display endpoint using a completely unauthenticated client
    public_client = TestClient(app)
    res = public_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert res.status_code == 200, res.text
    assert "no-store" in res.headers.get("cache-control", "")

    data = res.json()
    assert data["clinic"]["slug"] == clinic["slug"]
    assert data["date"] == today_iso
    assert data["refreshIntervalSeconds"] == 5
    assert data["summary"]["totalOpds"] == 2
    assert data["summary"]["servingCount"] == 1
    assert data["summary"]["pausedCount"] == 1
    assert data["summary"]["totalWaiting"] == 2

    opds = data["opds"]
    assert len(opds) == 2

    # Serving OPD comes first
    first = opds[0]
    assert first["doctorName"] == "Dr. Meera Kulkarni"
    assert first["roomName"] == "OPD Room 101"
    assert first["floorOrWing"] == "Ground Floor"
    assert first["displayStatus"] == "serving"
    assert first["isStarted"] is True
    assert first["startedAt"] is not None
    assert first["startedAtDisplay"] is not None
    assert isinstance(first["lateStartMinutes"], int)
    assert first["lateStartMinutes"] >= 0
    assert first["nowServing"]["tokenCode"] == t1["tokenCode"]
    assert [n["tokenCode"] for n in first["nextUp"]] == [t2["tokenCode"], t3["tokenCode"]]
    assert first["nextUp"][0]["arrived"] is True
    assert first["nextUp"][1]["arrived"] is False
    assert first["waitingCount"] == 2
    assert first["arrivedCount"] == 1

    # Paused OPD comes second
    second = opds[1]
    assert second["doctorName"] == "Dr. Rajesh Nair"
    assert second["roomName"] == "OPD Room 102"
    assert second["displayStatus"] == "paused"
    assert second["statusReason"] == "Doctor attending urgent ward call"
    assert second["nowServing"] is None

    # Strict PII check: no patient names, phones, notes, or clinic/doctor contact info
    raw_json = json.dumps(data)
    for sensitive in (
        p1_name,
        p1_phone,
        p2_name,
        p2_phone,
        p3_name,
        p3_phone,
        "Sensitive clinical note",
        clinic["phone"],
        clinic["email"],
        "9811112222",
        "meera.private@example.com",
        "9833334444",
        "rajesh.private@example.com",
    ):
        assert sensitive not in raw_json, f"PII leaked into public TV display payload: {sensitive}"


def test_public_waiting_room_display_branch_filtering_and_404s():
    client, clinic = _create_logged_in_clinic(clinic_type="group", token_prefix="GRP")
    today_dow = VALID_DAYS[today_ist().weekday()]

    b1 = client.post(
        "/api/clinic-portal/branches",
        json={
            "branchName": "Kothrud Branch",
            "branchCode": "KTH",
            "pincode": "411038",
            "country": "India",
            "state": "Maharashtra",
            "city": "Pune",
            "addressLine1": "Paud Road",
            "isPrimary": True,
            "status": "active",
        },
    ).json()["branch"]
    b2 = client.post(
        "/api/clinic-portal/branches",
        json={
            "branchName": "Baner Branch",
            "branchCode": "BNR",
            "pincode": "411045",
            "country": "India",
            "state": "Maharashtra",
            "city": "Pune",
            "addressLine1": "Baner Road",
            "isPrimary": False,
            "status": "active",
        },
    ).json()["branch"]

    doc_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Sneha Gokhale",
            "specialization": "Dermatology",
            "status": "active",
            "confirmOverlaps": True,
            "branchMappings": [
                {
                    "branchId": b1["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": today_dow, "startTime": "00:01", "endTime": "23:59", "label": "Kothrud OPD"}
                    ],
                },
                {
                    "branchId": b2["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": today_dow, "startTime": "00:01", "endTime": "23:59", "label": "Baner OPD"}
                    ],
                },
            ],
        },
    )
    assert doc_res.status_code == 201, doc_res.text

    public_client = TestClient(app)

    # All branches
    all_res = public_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert all_res.status_code == 200
    all_data = all_res.json()
    assert len(all_data["opds"]) == 2
    assert len(all_data["branches"]) == 2
    assert all_data["selectedBranch"] is None

    # Filtered to Kothrud branch
    b1_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?branch={b1['id']}"
    )
    assert b1_res.status_code == 200
    b1_data = b1_res.json()
    assert b1_data["selectedBranch"]["id"] == b1["id"]
    assert len(b1_data["opds"]) == 1
    assert b1_data["opds"][0]["branchName"] == "Kothrud Branch"
    b1_slot_id = b1_data["opds"][0]["slotId"]

    # Matching branch + slot succeeds; mismatched branch + slot returns 404
    match_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?branch={b1['id']}&slot={b1_slot_id}"
    )
    assert match_res.status_code == 200
    assert match_res.json()["selectedSlot"]["slotId"] == b1_slot_id
    assert len(match_res.json()["opds"]) == 1

    mismatch_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?branch={b2['id']}&slot={b1_slot_id}"
    )
    assert mismatch_res.status_code == 404
    assert mismatch_res.json()["code"] == "SLOT_NOT_FOUND"

    # Unknown clinic returns 404
    not_found = public_client.get("/api/clinic-portal/public/nonexistent-clinic-xyz/display")
    assert not_found.status_code == 404
    assert not_found.json()["code"] == "CLINIC_NOT_FOUND"

    # Unknown branch returns 404
    bad_branch = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?branch={uuid.uuid4()}"
    )
    assert bad_branch.status_code == 404
    assert bad_branch.json()["code"] == "BRANCH_NOT_FOUND"


def test_public_waiting_room_display_started_status_and_late_start_minutes():
    client, clinic = _create_logged_in_clinic(token_prefix="LST")
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]

    d1 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Deshpande",
            "tokenPrefix": "KD",
            "specialization": "General Medicine",
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "23:59",
                    "label": "Morning OPD",
                }
            ],
        },
    ).json()["doctor"]
    d1_slot_id = d1["slots"][0]["id"]

    d2 = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Vikram Joshi",
            "tokenPrefix": "VJ",
            "specialization": "Orthopedics",
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "00:01",
                    "endTime": "23:59",
                    "label": "Ortho OPD",
                }
            ],
        },
    ).json()["doctor"]

    public_client = TestClient(app)

    # Before starting either queue, both OPDs report not_started and isStarted=False
    before_res = public_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert before_res.status_code == 200, before_res.text
    before_data = before_res.json()
    assert before_data["summary"]["notStartedCount"] == 2
    assert before_data["summary"]["liveOpds"] == 0
    for opd in before_data["opds"]:
        assert opd["displayStatus"] == "not_started"
        assert opd["isStarted"] is False
        assert opd["startedAt"] is None
        assert opd["startedAtDisplay"] is None
        assert opd["lateStartMinutes"] is None

    # Explicitly start Dr. Kavita's queue
    start_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": d1["id"],
            "bookingDate": today_iso,
            "slotId": d1_slot_id,
            "action": "start",
        },
    )
    assert start_res.status_code == 200, start_res.text

    # Set deterministic started_at = 09:22 IST (22 min late for 09:00 slot)
    with SessionLocal() as db:
        qs = db.scalar(
            select(QueueSession).where(
                QueueSession.doctor_id == uuid.UUID(d1["id"]),
                QueueSession.queue_date == today,
            )
        )
        assert qs is not None
        started_ist = datetime(today.year, today.month, today.day, 9, 22, tzinfo=IST)
        qs.started_at = started_ist.astimezone(timezone.utc)
        db.commit()

    after_res = public_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert after_res.status_code == 200, after_res.text
    after_data = after_res.json()
    assert after_data["summary"]["liveOpds"] == 1
    assert after_data["summary"]["notStartedCount"] == 1

    by_doc = {o["doctorId"]: o for o in after_data["opds"]}
    started_opd = by_doc[d1["id"]]
    unstarted_opd = by_doc[d2["id"]]

    assert started_opd["displayStatus"] == "active"
    assert started_opd["isStarted"] is True
    assert started_opd["startedAt"] is not None
    assert started_opd["startedAtDisplay"] == "9:22 AM"
    assert started_opd["lateStartMinutes"] == 22

    assert unstarted_opd["displayStatus"] == "not_started"
    assert unstarted_opd["isStarted"] is False
    assert unstarted_opd["startedAt"] is None
    assert unstarted_opd["lateStartMinutes"] is None


def test_public_waiting_room_display_slot_scoping_same_day_and_other_day():
    client, clinic = _create_logged_in_clinic(token_prefix="SLT")
    _, other_clinic = _create_logged_in_clinic(token_prefix="OTH")
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]
    other_dow = VALID_DAYS[(today.weekday() + 1) % 7]

    r1 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Morning Room 1", "roomCode": "M1"},
    ).json()["room"]
    r2 = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Evening Room 2", "roomCode": "E2"},
    ).json()["room"]

    doc_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Ananya Rao",
            "tokenPrefix": "AR",
            "specialization": "General Medicine",
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "12:00",
                    "label": "Morning OPD",
                    "roomId": r1["id"],
                },
                {
                    "dayOfWeek": today_dow,
                    "startTime": "17:00",
                    "endTime": "20:00",
                    "label": "Evening OPD",
                    "roomId": r2["id"],
                },
                {
                    "dayOfWeek": other_dow,
                    "startTime": "10:00",
                    "endTime": "13:00",
                    "label": "Next Day OPD",
                    "roomId": r1["id"],
                },
            ],
        },
    )
    assert doc_res.status_code == 201, doc_res.text
    doc = doc_res.json()["doctor"]
    slots_by_label = {s["label"]: s for s in doc["slots"]}
    morning_slot_id = slots_by_label["Morning OPD"]["id"]
    evening_slot_id = slots_by_label["Evening OPD"]["id"]
    other_day_slot_id = slots_by_label["Next Day OPD"]["id"]

    # Issue a token in the morning slot and two tokens in the evening slot
    m_tok = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": morning_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Morning Patient",
            "patientPhone": "9810000001",
            "markArrived": True,
        },
    ).json()["token"]
    e_tok1 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": evening_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Evening Patient 1",
            "patientPhone": "9810000002",
            "markArrived": True,
        },
    ).json()["token"]
    e_tok2 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": evening_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Evening Patient 2",
            "patientPhone": "9810000003",
            "markArrived": False,
        },
    ).json()["token"]
    assert client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": evening_slot_id,
            "action": "start",
        },
    ).status_code == 200
    assert client.post(
        f"/api/clinic-portal/queue/tokens/{e_tok1['id']}/action",
        json={"action": "start_consultation"},
    ).status_code == 200

    public_client = TestClient(app)

    # Clinic-wide display still returns both today slots
    wide_res = public_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert wide_res.status_code == 200, wide_res.text
    wide_data = wide_res.json()
    assert wide_data["selectedSlot"] is None
    assert len(wide_data["opds"]) == 2

    # Slot-scoped display for the evening slot returns ONLY the evening slot and recomputed summary
    ev_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?slot={evening_slot_id}"
    )
    assert ev_res.status_code == 200, ev_res.text
    ev_data = ev_res.json()
    assert ev_data["selectedSlot"] is not None
    assert ev_data["selectedSlot"]["slotId"] == evening_slot_id
    assert ev_data["selectedSlot"]["doctorName"] == "Dr. Ananya Rao"
    assert ev_data["selectedSlot"]["label"] == "Evening OPD"
    assert ev_data["selectedSlot"]["isScheduledToday"] is True
    assert len(ev_data["opds"]) == 1
    assert ev_data["opds"][0]["slotId"] == evening_slot_id
    assert ev_data["opds"][0]["roomName"] == "Evening Room 2"
    assert ev_data["opds"][0]["nowServing"]["tokenCode"] == e_tok1["tokenCode"]
    assert [n["tokenCode"] for n in ev_data["opds"][0]["nextUp"]] == [e_tok2["tokenCode"]]
    assert m_tok["tokenCode"] not in json.dumps(ev_data)
    assert ev_data["summary"]["totalOpds"] == 1
    assert ev_data["summary"]["servingCount"] == 1
    assert ev_data["summary"]["totalWaiting"] == 1

    # Slot scheduled on a different day of the week returns selectedSlot + empty opds
    other_day_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?slot={other_day_slot_id}"
    )
    assert other_day_res.status_code == 200, other_day_res.text
    other_day_data = other_day_res.json()
    assert other_day_data["selectedSlot"]["slotId"] == other_day_slot_id
    assert other_day_data["selectedSlot"]["dayOfWeek"] == other_dow
    assert other_day_data["selectedSlot"]["isScheduledToday"] is False
    assert other_day_data["opds"] == []
    assert other_day_data["summary"]["totalOpds"] == 0
    assert other_day_data["summary"]["totalWaiting"] == 0

    # Stop the evening session and verify slot-scoped display preserves stopped status + reason
    stop_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": evening_slot_id,
            "action": "stop",
            "reason": "Doctor called to emergency surgery",
        },
    )
    assert stop_res.status_code == 200, stop_res.text

    stopped_res = public_client.get(
        f"/api/clinic-portal/public/{clinic['slug']}/display?slot={evening_slot_id}"
    )
    assert stopped_res.status_code == 200, stopped_res.text
    stopped_data = stopped_res.json()
    assert len(stopped_data["opds"]) == 1
    assert stopped_data["opds"][0]["slotId"] == evening_slot_id
    assert stopped_data["opds"][0]["sessionStatus"] == "stopped"
    assert stopped_data["opds"][0]["displayStatus"] == "ended"
    assert stopped_data["opds"][0]["statusReason"] == "Doctor called to emergency surgery"

    # Unknown UUID, malformed slot ID, and cross-clinic slot ID all return 404 SLOT_NOT_FOUND
    for bad_url in (
        f"/api/clinic-portal/public/{clinic['slug']}/display?slot={uuid.uuid4()}",
        f"/api/clinic-portal/public/{clinic['slug']}/display?slot=not-a-uuid",
        f"/api/clinic-portal/public/{other_clinic['slug']}/display?slot={evening_slot_id}",
    ):
        bad_res = public_client.get(bad_url)
        assert bad_res.status_code == 404, bad_res.text
        assert bad_res.json()["code"] == "SLOT_NOT_FOUND"


