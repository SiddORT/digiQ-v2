"""End-to-end tests for switching OPD rooms during live sessions across Clinic Portal,
Doctor Portal, Waiting Room TV Display, Patient Portal tokens, and turn-milestone alerts.
"""

import uuid
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.database import SessionLocal
from app.main import app
from app.models import (
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    DoctorAccount,
    PatientAccount,
    QueueBooking,
    utcnow,
)
from app.security import hash_password
from app.services import clinic_queue_service, notification_service, patient_booking_service
from app.services.patient_booking_service import (
    IST,
    VALID_DAYS,
    create_slot_booking,
    list_patient_bookings,
    today_ist,
)

TEST_SLUG_PREFIX = "test-live-room-switch-"


def _cleanup_test_data() -> None:
    with SessionLocal() as db:
        clinics = db.scalars(
            select(ClinicRegistration).where(ClinicRegistration.slug.like(f"{TEST_SLUG_PREFIX}%"))
        ).all()
        for c in clinics:
            db.delete(c)
        doc_accounts = db.scalars(
            select(DoctorAccount).where(DoctorAccount.email.like(f"{TEST_SLUG_PREFIX}%"))
        ).all()
        for da in doc_accounts:
            db.delete(da)
        patients = db.scalars(
            select(PatientAccount).where(PatientAccount.email.like(f"{TEST_SLUG_PREFIX}%"))
        ).all()
        for p in patients:
            db.delete(p)
        db.commit()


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
        patient_booking_service,
        "dispatch_template_notifications",
        lambda *args, **kwargs: None,
    )
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda notifications: len(notifications),
    )
    _cleanup_test_data()
    yield
    _cleanup_test_data()


def _create_logged_in_clinic():
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9194{uuid.uuid4().int % 100000000:08d}"
    email = f"{TEST_SLUG_PREFIX}{suffix}@example.com"
    slug = f"{TEST_SLUG_PREFIX}{suffix}"
    password = "TestPassword@123"

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=f"Live Room Clinic {suffix}",
            slug=slug,
            token_prefix="LRC",
            clinic_type="individual",
            password_hash=hash_password(password),
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560038",
            address_line_1="12 MG Road",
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
    return client, {"id": clinic_id, "slug": slug, "phone": phone}


def _create_logged_in_doctor_client(clinic_doctor_id: str):
    suffix = uuid.uuid4().hex[:8]
    phone = f"+9193{uuid.uuid4().int % 100000000:08d}"
    email = f"{TEST_SLUG_PREFIX}doc-{suffix}@example.com"
    password = "DocPassword@123"

    with SessionLocal() as db:
        doc_account = DoctorAccount(
            phone=phone,
            full_name=f"Dr. Portal {suffix}",
            email=email,
            password_hash=hash_password(password),
            status="active",
            phone_verified_at=utcnow(),
            activated_at=utcnow(),
        )
        db.add(doc_account)
        db.flush()

        cd = db.get(ClinicDoctor, uuid.UUID(clinic_doctor_id))
        assert cd is not None
        cd.doctor_account_id = doc_account.id
        cd.portal_link_status = "accepted"
        cd.invite_responded_at = utcnow()
        db.commit()

    client = TestClient(app)
    login_res = client.post(
        "/api/doctor-auth/login",
        json={"phone": phone, "password": password, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})
    return client


def test_clinic_live_room_switch_propagation_preservation_and_ended_guard(monkeypatch):
    client, clinic = _create_logged_in_clinic()
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]

    # Create 2 active rooms + 1 inactive room
    room_a = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Alpha", "roomCode": "CA", "floorOrWing": "Ground Floor"},
    ).json()["room"]
    room_b = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Beta", "roomCode": "CB", "floorOrWing": "2nd Floor East"},
    ).json()["room"]
    room_inactive = client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Maintenance", "roomCode": "CM", "status": "inactive"},
    ).json()["room"]

    # Create Doctor 1 with weekly slot assigned to Cabin Alpha
    doc_res = client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Meera Nair",
            "tokenPrefix": "MN",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "13:00",
                    "label": "Morning OPD",
                    "roomId": room_a["id"],
                }
            ],
        },
    )
    assert doc_res.status_code == 201, doc_res.text
    doctor = doc_res.json()["doctor"]
    slot_id = doctor["slots"][0]["id"]

    # Verify slot queue returns availableRooms (active only) and effective session room from slot default
    q0 = client.get(
        f"/api/clinic-portal/queue/slot?doctorId={doctor['id']}&date={today_iso}&slotId={slot_id}"
    )
    assert q0.status_code == 200, q0.text
    q0_body = q0.json()
    avail_ids = {r["id"] for r in q0_body["availableRooms"]}
    assert room_a["id"] in avail_ids
    assert room_b["id"] in avail_ids
    assert room_inactive["id"] not in avail_ids
    assert q0_body["session"]["roomId"] == room_a["id"]
    assert q0_body["session"]["roomName"] == "Cabin Alpha"
    assert q0_body["session"]["roomCode"] == "CA"
    assert q0_body["session"]["floorOrWing"] == "Ground Floor"

    # Issue 2 manual tokens: complete token 1 (history), keep token 2 waiting
    t1 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "bookingSource": "walk_in",
            "patientName": "Patient One",
            "patientPhone": "+919811110001",
            "markArrived": True,
        },
    ).json()["token"]
    assert t1["roomId"] == room_a["id"]

    t2 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "bookingSource": "walk_in",
            "patientName": "Patient Two",
            "patientPhone": "+919811110002",
        },
    ).json()["token"]
    assert t2["roomId"] == room_a["id"]

    # Complete token 1
    assert (
        client.post(
            f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
            json={"action": "start_consultation"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            f"/api/clinic-portal/queue/tokens/{t1['id']}/action",
            json={"action": "complete"},
        ).status_code
        == 200
    )

    # Attempting to switch to inactive room is rejected
    inact_res = client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_inactive["id"],
        },
    )
    assert inact_res.status_code == 400
    assert inact_res.json()["code"] == "ROOM_INACTIVE"

    # Switch live session room to Cabin Beta
    sw_res = client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_b["id"],
        },
    )
    assert sw_res.status_code == 200, sw_res.text
    sw_body = sw_res.json()
    assert sw_body["session"]["roomId"] == room_b["id"]
    assert sw_body["session"]["roomName"] == "Cabin Beta"
    assert sw_body["session"]["roomCode"] == "CB"
    assert sw_body["session"]["floorOrWing"] == "2nd Floor East"
    assert sw_body["updatedBookingsCount"] == 1  # only waiting t2 updated, not completed t1

    # Weekly schedule slot must remain unchanged (Cabin Alpha)
    with SessionLocal() as db:
        db_slot = db.get(ClinicDoctorSlot, uuid.UUID(slot_id))
        assert db_slot is not None
        assert str(db_slot.room_id) == room_a["id"]
        db_t1 = db.get(QueueBooking, uuid.UUID(t1["id"]))
        db_t2 = db.get(QueueBooking, uuid.UUID(t2["id"]))
        assert db_t1 is not None and str(db_t1.room_id) == room_a["id"]
        assert db_t1.room_name == "Cabin Alpha"
        assert db_t2 is not None and str(db_t2.room_id) == room_b["id"]
        assert db_t2.room_name == "Cabin Beta"

    # New manual token inherits switched room (Cabin Beta)
    t3 = client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "bookingSource": "phone",
            "patientName": "Patient Three",
            "patientPhone": "+919811110003",
        },
    ).json()["token"]
    assert t3["roomId"] == room_b["id"]
    assert t3["roomName"] == "Cabin Beta"
    assert t3["roomCode"] == "CB"
    assert t3["floorOrWing"] == "2nd Floor East"

    # New patient portal booking also inherits switched room (Cabin Beta)
    with SessionLocal() as db:
        patient = PatientAccount(
            phone="+919811110004",
            full_name="Patient Four",
            email=f"{TEST_SLUG_PREFIX}p4@example.com",
            status="active",
        )
        db.add(patient)
        db.commit()
        db.refresh(patient)

        created_booking, *_rest = create_slot_booking(
            db,
            slug=clinic["slug"],
            doctor_id=doctor["id"],
            branch_id_raw=None,
            booking_date_raw=today_iso,
            slot_id_raw=slot_id,
            patient_name_raw="Patient Four",
            patient_phone_raw="+919811110004",
            patient_age=None,
            patient_gender=None,
            notes=None,
            guest_verification_token=None,
            signed_in_patient=patient,
        )
        assert created_booking["roomId"] == room_b["id"]
        assert created_booking["roomName"] == "Cabin Beta"
        assert created_booking["roomCode"] == "CB"
        assert created_booking["floorOrWing"] == "2nd Floor East"

        # Patient Portal list shows switched room on active token
        p_bookings = list_patient_bookings(db, patient=patient)
        assert len(p_bookings) == 1
        assert p_bookings[0]["roomName"] == "Cabin Beta"
        assert p_bookings[0]["roomCode"] == "CB"
        assert p_bookings[0]["floorOrWing"] == "2nd Floor East"

    # Waiting Room TV Display prefers switched live session room over weekly slot room
    tv_res = client.get(f"/api/clinic-portal/public/{clinic['slug']}/display")
    assert tv_res.status_code == 200, tv_res.text
    tv_opds = tv_res.json()["opds"]
    assert len(tv_opds) == 1
    assert tv_opds[0]["roomName"] == "Cabin Beta"
    assert tv_opds[0]["roomCode"] == "CB"
    assert tv_opds[0]["floorOrWing"] == "2nd Floor East"

    # Active OPDs switcher bar also shows Cabin Beta
    opds_res = client.get(f"/api/clinic-portal/queue/active-opds?date={today_iso}")
    assert opds_res.status_code == 200
    assert opds_res.json()["opds"][0]["roomName"] == "Cabin Beta"

    # Upcoming turn-milestone alerts use Cabin Beta
    captured_alerts: list[dict] = []
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda items: captured_alerts.extend(items) or len(items),
    )
    with SessionLocal() as db:
        clinic_row = db.get(ClinicRegistration, uuid.UUID(clinic["id"]))
        assert clinic_row is not None
        dispatched = clinic_queue_service.dispatch_turn_milestone_alerts(
            db,
            clinic=clinic_row,
            doctor_id=uuid.UUID(doctor["id"]),
            branch_id=None,
            booking_date=today,
            slot_start_time="09:00",
            slot_end_time="13:00",
            now_dt=datetime(today.year, today.month, today.day, 10, 0, tzinfo=IST),
        )
        assert len(dispatched) >= 1
        assert all(item["roomName"] == "Cabin Beta" for item in dispatched)
        assert all(n["variables"]["room_name"] == "Cabin Beta" for n in captured_alerts)

    # Pause / resume / stop preserve the switched room (do NOT revert to Cabin Alpha)
    for action, reason in [("pause", "Short break"), ("resume", None), ("stop", "Closing walk-ins")]:
        st_res = client.post(
            "/api/clinic-portal/queue/session/status",
            json={
                "doctorId": doctor["id"],
                "bookingDate": today_iso,
                "slotId": slot_id,
                "action": action,
                "reason": reason,
            },
        )
        assert st_res.status_code == 200, st_res.text
        assert st_res.json()["session"]["roomId"] == room_b["id"]
        assert st_res.json()["session"]["roomName"] == "Cabin Beta"

    # Clearing room sets roomId=None on session, TV display, and active bookings
    clear_res = client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": None,
        },
    )
    assert clear_res.status_code == 200, clear_res.text
    assert clear_res.json()["session"]["roomId"] is None
    assert clear_res.json()["session"]["roomName"] is None

    tv_after_clear = client.get(f"/api/clinic-portal/public/{clinic['slug']}/display").json()
    assert tv_after_clear["opds"][0]["roomName"] is None

    # End session, then verify room switch is blocked
    end_res = client.post(
        "/api/clinic-portal/queue/session/status",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "action": "end",
            "reason": "OPD finished",
        },
    )
    assert end_res.status_code == 200
    assert end_res.json()["session"]["roomId"] is None  # cleared room preserved on end

    after_end = client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doctor["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_a["id"],
        },
    )
    assert after_end.status_code == 409
    assert after_end.json()["code"] == "QUEUE_ALREADY_ENDED"


def test_live_room_conflict_detection_and_doctor_portal_switch():
    clinic_client, clinic = _create_logged_in_clinic()
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]

    room_1 = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room 1", "roomCode": "R1", "floorOrWing": "1st Floor"},
    ).json()["room"]
    room_2 = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room 2", "roomCode": "R2", "floorOrWing": "1st Floor"},
    ).json()["room"]
    room_3 = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "OPD Room 3", "roomCode": "R3", "floorOrWing": "2nd Floor"},
    ).json()["room"]

    doc1 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Kavita Rao",
            "specialization": "Pediatrics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "12:00",
                    "roomId": room_1["id"],
                }
            ],
        },
    ).json()["doctor"]
    doc1_slot_id = doc1["slots"][0]["id"]

    doc2 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Arjun Verma",
            "specialization": "Dermatology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "10:00",
                    "endTime": "13:00",
                    "roomId": room_2["id"],
                }
            ],
        },
    ).json()["doctor"]
    doc2_slot_id = doc2["slots"][0]["id"]

    # Log in Doctor 1 into Doctor Portal
    doc_client = _create_logged_in_doctor_client(doc1["id"])

    # Doctor 1 loads slot queue and sees availableRooms + current room
    dq = doc_client.get(
        f"/api/doctor-portal/queue/slot?clinicDoctorId={doc1['id']}&date={today_iso}&slotId={doc1_slot_id}"
    )
    assert dq.status_code == 200, dq.text
    assert dq.json()["session"]["roomId"] == room_1["id"]
    assert len(dq.json()["availableRooms"]) == 3

    # Doctor 1 tries to switch into OPD Room 2 (occupied by Dr. Arjun Verma 10:00-13:00) -> 409 conflict
    conflict = doc_client.post(
        "/api/doctor-portal/queue/session/room",
        json={
            "clinicDoctorId": doc1["id"],
            "bookingDate": today_iso,
            "slotId": doc1_slot_id,
            "roomId": room_2["id"],
        },
    )
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["code"] == "ROOM_SESSION_CONFLICT"
    assert "OPD Room 2" in conflict.json()["error"]
    assert "Dr. Arjun Verma" in conflict.json()["error"]

    # Doctor 1 switches into free OPD Room 3 -> allowed
    ok_sw = doc_client.post(
        "/api/doctor-portal/queue/session/room",
        json={
            "clinicDoctorId": doc1["id"],
            "bookingDate": today_iso,
            "slotId": doc1_slot_id,
            "roomId": room_3["id"],
        },
    )
    assert ok_sw.status_code == 200, ok_sw.text
    assert ok_sw.json()["session"]["roomId"] == room_3["id"]
    assert ok_sw.json()["session"]["roomName"] == "OPD Room 3"
    assert ok_sw.json()["session"]["roomCode"] == "R3"
    assert ok_sw.json()["session"]["floorOrWing"] == "2nd Floor"

    # Now Doctor 2 tries to switch into OPD Room 3 (live session occupied by Dr. Kavita Rao) -> 409 conflict
    live_conflict = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc2["id"],
            "bookingDate": today_iso,
            "slotId": doc2_slot_id,
            "roomId": room_3["id"],
        },
    )
    assert live_conflict.status_code == 409, live_conflict.text
    assert live_conflict.json()["code"] == "ROOM_SESSION_CONFLICT"
    assert "OPD Room 3" in live_conflict.json()["error"]
    assert "Dr. Kavita Rao" in live_conflict.json()["error"]

    # Doctor 2 switches into OPD Room 1 (freed because Dr. Kavita Rao switched to Room 3 today!) -> ALLOWED
    freed_ok = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc2["id"],
            "bookingDate": today_iso,
            "slotId": doc2_slot_id,
            "roomId": room_1["id"],
        },
    )
    assert freed_ok.status_code == 200, freed_ok.text
    assert freed_ok.json()["session"]["roomId"] == room_1["id"]

    # Waiting Room TV Display reflects both live room overrides
    tv = clinic_client.get(f"/api/clinic-portal/public/{clinic['slug']}/display").json()
    rooms_by_doc = {item["doctorId"]: item["roomName"] for item in tv["opds"]}
    assert rooms_by_doc[doc1["id"]] == "OPD Room 3"
    assert rooms_by_doc[doc2["id"]] == "OPD Room 1"
