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


def test_opt_in_waiting_patient_notifications_and_communication_logs(monkeypatch):
    """Opt-in notifyWaitingPatients notifies only waiting patients, creates in-app alerts,
    and records email/SMS deliveries in Communication Logs via the opd_room_changed template.
    """
    from app.models import (
        CommunicationChannelSetting,
        CommunicationLog,
        CommunicationTemplate,
        InAppNotification,
    )
    from app.services import messaging_service
    from app.services.messaging_service import DeliveryResult, ensure_default_templates

    clinic_client, _clinic = _create_logged_in_clinic()
    today = today_ist()
    today_iso = today.isoformat()
    today_dow = VALID_DAYS[today.weekday()]

    room_a = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Alpha", "roomCode": "CA", "floorOrWing": "1st Floor"},
    ).json()["room"]
    room_b = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Beta", "roomCode": "CB", "floorOrWing": "2nd Floor"},
    ).json()["room"]
    room_c = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Cabin Gamma", "roomCode": "CG", "floorOrWing": "3rd Floor"},
    ).json()["room"]

    doc = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Meera Iyer",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 10,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": today_dow,
                    "startTime": "09:00",
                    "endTime": "13:00",
                    "roomId": room_a["id"],
                }
            ],
        },
    ).json()["doctor"]
    slot_id = doc["slots"][0]["id"]
    doc_client = _create_logged_in_doctor_client(doc["id"])

    # Create a linked patient account + 4 bookings:
    # 1) completed, 2) in_consultation, 3) booked (linked patient), 4) checked_in (walk-in)
    linked_phone = f"+9195{uuid.uuid4().int % 100000000:08d}"
    linked_email = f"{TEST_SLUG_PREFIX}patient-{uuid.uuid4().hex[:6]}@example.com"
    walkin_phone = f"+9196{uuid.uuid4().int % 100000000:08d}"
    with SessionLocal() as db:
        patient_acc = PatientAccount(
            phone=linked_phone,
            full_name="Priya Linked",
            email=linked_email,
            status="active",
        )
        db.add(patient_acc)
        db.commit()
        patient_acc_id = patient_acc.id

    def _add_token(name: str, phone: str):
        r = clinic_client.post(
            "/api/clinic-portal/queue/tokens",
            json={
                "doctorId": doc["id"],
                "bookingDate": today_iso,
                "slotId": slot_id,
                "bookingSource": "walk_in",
                "patientName": name,
                "patientPhone": phone,
            },
        )
        assert r.status_code == 201, r.text
        return r.json()["token"]

    tok_completed = _add_token("Done Patient", f"+9197{uuid.uuid4().int % 100000000:08d}")
    tok_in_consult = _add_token("In Consult Patient", f"+9198{uuid.uuid4().int % 100000000:08d}")
    tok_waiting_linked = _add_token("Priya Linked", linked_phone)
    tok_waiting_walkin = _add_token("Ravi Walkin", walkin_phone)

    # Link Priya's booking to her PatientAccount and set statuses
    with SessionLocal() as db:
        b1 = db.get(QueueBooking, uuid.UUID(tok_completed["id"]))
        b2 = db.get(QueueBooking, uuid.UUID(tok_in_consult["id"]))
        b3 = db.get(QueueBooking, uuid.UUID(tok_waiting_linked["id"]))
        b4 = db.get(QueueBooking, uuid.UUID(tok_waiting_walkin["id"]))
        assert b1 and b2 and b3 and b4
        b1.status = "completed"
        b2.status = "in_consultation"
        b3.patient_id = patient_acc_id
        b4.status = "checked_in"
        db.commit()

    # 1) Default switch (notifyWaitingPatients omitted / False) -> 0 notifications
    captured_batches: list[list[dict]] = []
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda batch: (captured_batches.append(list(batch)), True)[1],
    )
    res_silent = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_b["id"],
        },
    )
    assert res_silent.status_code == 200, res_silent.text
    assert res_silent.json()["notifiedPatientsCount"] == 0
    assert res_silent.json()["notificationsQueued"] is False
    assert captured_batches == []

    # 2) Opt-in switch via Clinic Portal (Cabin Beta -> Cabin Gamma) -> notifies ONLY the 2 waiting patients
    res_notify = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_c["id"],
            "notifyWaitingPatients": True,
        },
    )
    assert res_notify.status_code == 200, res_notify.text
    body_notify = res_notify.json()
    assert body_notify["notifiedPatientsCount"] == 2
    assert body_notify["notificationsQueued"] is True
    assert "Notifying 2 waiting patients" in body_notify["message"]
    assert len(captured_batches) == 1
    batch = captured_batches[0]
    assert len(batch) == 2
    assert all(item["template_key"] == "opd_room_changed" for item in batch)
    by_token = {item["variables"]["token_code"]: item for item in batch}
    assert set(by_token.keys()) == {tok_waiting_linked["tokenCode"], tok_waiting_walkin["tokenCode"]}
    linked_item = by_token[tok_waiting_linked["tokenCode"]]
    assert linked_item["to_email"] == linked_email
    assert linked_item["to_phone"] == linked_phone
    assert linked_item["variables"]["room_name"] == "Cabin Gamma"
    assert linked_item["variables"]["previous_room_name"] == "Cabin Beta"
    assert linked_item["variables"]["doctor_name"] == "Dr. Meera Iyer"

    # Linked patient also received an in-app notification
    with SessionLocal() as db:
        in_app_rows = db.scalars(
            select(InAppNotification).where(
                InAppNotification.patient_id == patient_acc_id,
                InAppNotification.event_type == "opd_room_changed",
            )
        ).all()
        assert len(in_app_rows) == 1
        assert "Cabin Gamma" in in_app_rows[0].title
        assert "Cabin Beta" in in_app_rows[0].message

    # 3) Switching to the same room or clearing the room with notifyWaitingPatients=True -> 0 notifications
    captured_batches.clear()
    res_same = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_c["id"],
            "notifyWaitingPatients": True,
        },
    )
    assert res_same.status_code == 200
    assert res_same.json()["notifiedPatientsCount"] == 0
    assert captured_batches == []

    res_clear = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": None,
            "notifyWaitingPatients": True,
        },
    )
    assert res_clear.status_code == 200
    assert res_clear.json()["notifiedPatientsCount"] == 0
    assert captured_batches == []

    # 4) Opt-in switch via Doctor Portal (Unassigned -> Cabin Alpha) -> notifies waiting patients
    res_doc = doc_client.post(
        "/api/doctor-portal/queue/session/room",
        json={
            "clinicDoctorId": doc["id"],
            "bookingDate": today_iso,
            "slotId": slot_id,
            "roomId": room_a["id"],
            "notifyWaitingPatients": True,
        },
    )
    assert res_doc.status_code == 200, res_doc.text
    assert res_doc.json()["notifiedPatientsCount"] == 2
    assert len(captured_batches) == 1
    assert captured_batches[0][0]["variables"]["room_name"] == "Cabin Alpha"
    assert captured_batches[0][0]["variables"]["previous_room_name"] == "Unassigned"

    # 5) Verify real dispatch_template_notifications records Communication Logs for opd_room_changed
    # Isolate only outbound transports (keep active-template checks and DB logging real).
    real_dispatch = notification_service.__dict__.get("dispatch_template_notifications")
    assert real_dispatch is not None
    monkeypatch.undo()
    monkeypatch.setattr(
        notification_service,
        "send_template_email",
        lambda db, **kw: DeliveryResult(attempted=True, sent=True, reason=None),
    )
    monkeypatch.setattr(
        notification_service,
        "send_template_sms",
        lambda db, **kw: DeliveryResult(attempted=True, sent=True, reason=None),
    )

    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        orig_smtp_enabled = smtp_row.enabled if smtp_row else None
        orig_sms_enabled = sms_row.enabled if sms_row else None
        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}")
            db.add(smtp_row)
        else:
            smtp_row.enabled = True
        if sms_row is None:
            sms_row = CommunicationChannelSetting(channel="sms", enabled=True, config_json="{}")
            db.add(sms_row)
        else:
            sms_row.enabled = True

        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "opd_room_changed",
            )
        )
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "opd_room_changed",
            )
        )
        assert email_tpl is not None and email_tpl.is_active is True
        assert sms_tpl is not None and sms_tpl.is_active is True
        db.commit()

        try:
            summary = notification_service.dispatch_template_notifications(
                db,
                template_key="opd_room_changed",
                owner_type="patient",
                owner_name="Priya Linked",
                to_email=linked_email,
                to_phone=linked_phone,
                variables=linked_item["variables"],
            )
            assert summary["email"]["sent"] is True
            assert summary["sms"]["sent"] is True

            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == "opd_room_changed",
                    CommunicationLog.recipient.in_([linked_email, linked_phone]),
                )
            ).all()
            channels_logged = {log.channel: log for log in logs}
            assert set(channels_logged.keys()) == {"email", "sms"}
            assert channels_logged["email"].status == "sent"
            assert "Cabin Gamma" in (channels_logged["email"].subject or "")
            assert channels_logged["sms"].status == "sent"
            assert "Cabin Gamma" in (channels_logged["sms"].message_preview or "")
        finally:
            for log in db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == "opd_room_changed",
                    CommunicationLog.recipient.in_([linked_email, linked_phone]),
                )
            ).all():
                db.delete(log)
            if orig_smtp_enabled is not None and smtp_row is not None:
                smtp_row.enabled = orig_smtp_enabled
            if orig_sms_enabled is not None and sms_row is not None:
                sms_row.enabled = orig_sms_enabled
            db.commit()


def test_live_room_switch_preserves_existing_tokens_even_with_prior_room_bookings():
    """Switching a live OPD session mid-session keeps existing issued token codes unchanged
    (even when the destination room already had earlier bookings with overlapping token_numbers),
    while newly issued tokens after the switch use the new room's code and daily sequence.
    """
    from datetime import timedelta

    clinic_client, _clinic = _create_logged_in_clinic()
    target_day = today_ist() + timedelta(days=1)
    target_iso = target_day.isoformat()
    target_dow = VALID_DAYS[target_day.weekday()]

    room_a = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room Alpha"},
    ).json()["room"]
    room_b = clinic_client.post(
        "/api/clinic-portal/rooms",
        json={"roomName": "Room Beta"},
    ).json()["room"]
    assert room_a["roomCode"] == "A"
    assert room_b["roomCode"] == "B"

    # Doctor 2 has an early slot in Room B (08:00-09:00)
    doc2 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Early Beta",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": target_dow,
                    "startTime": "08:00",
                    "endTime": "09:00",
                    "roomId": room_b["id"],
                }
            ],
        },
    ).json()["doctor"]
    doc2_slot_id = doc2["slots"][0]["id"]

    # Doctor 1 has a later slot in Room A (10:00-13:00)
    doc1 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Late Alpha",
            "specialization": "Cardiology",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": target_dow,
                    "startTime": "10:00",
                    "endTime": "13:00",
                    "roomId": room_a["id"],
                }
            ],
        },
    ).json()["doctor"]
    doc1_slot_id = doc1["slots"][0]["id"]

    # Issue B1 and B2 in Room B's early slot
    b1 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Beta One",
            "patientPhone": "+919822220001",
        },
    ).json()["token"]
    b2 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Beta Two",
            "patientPhone": "+919822220002",
        },
    ).json()["token"]
    assert [b1["tokenCode"], b2["tokenCode"]] == ["B1", "B2"]

    # Issue A1 (completed) and A2 (waiting) in Room A's slot
    a1 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Alpha One",
            "patientPhone": "+919822220003",
            "markArrived": True,
        },
    ).json()["token"]
    a2 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Alpha Two",
            "patientPhone": "+919822220004",
        },
    ).json()["token"]
    assert [a1["tokenCode"], a2["tokenCode"]] == ["A1", "A2"]

    # Complete A1
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{a1['id']}/action",
        json={"action": "start_consultation"},
    ).status_code == 200
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{a1['id']}/action",
        json={"action": "complete"},
    ).status_code == 200

    # Switch Doctor 1's live session from Room A to Room B (which already has B1 and B2!)
    sw_res = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "roomId": room_b["id"],
        },
    )
    assert sw_res.status_code == 200, sw_res.text
    assert sw_res.json()["updatedBookingsCount"] == 1

    # Verify both A1 and A2 kept their exact issued tokenCode ("A1", "A2") AND tokenNumber unchanged!
    with SessionLocal() as db:
        db_a1 = db.get(QueueBooking, uuid.UUID(a1["id"]))
        db_a2 = db.get(QueueBooking, uuid.UUID(a2["id"]))
        assert db_a1 is not None
        assert db_a2 is not None
        assert db_a1.token_code == "A1"
        assert db_a1.token_number == 1
        assert str(db_a1.room_id) == room_a["id"]
        assert db_a2.token_code == "A2"
        assert db_a2.token_number == 2
        assert str(db_a2.room_id) == room_b["id"]

    # New token issued after the room switch gets Room B's exact next sequence B3 (no skipped numbers!)
    new_tok = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "After Switch",
            "patientPhone": "+919822220005",
        },
    )
    assert new_tok.status_code == 201, new_tok.text
    assert new_tok.json()["token"]["tokenCode"] == "B3"
    assert new_tok.json()["token"]["tokenNumber"] == 3


def test_live_room_switch_to_empty_room_and_waiting_a1_with_completed_a2():
    """Regression coverage for two critical live room-switch scenarios:
    (a) Completing A1 in Room A, switching to an empty Room B, and issuing B1 in the same slot.
    (b) Room B already has B1 while Room A has waiting A1 (1) and completed A2 (2); switching to
        Room B keeps A1's token_code and token_number unchanged, does not collide with A2, and
        the next Room B booking allocates B2 (not skipping to B3).
    """
    from datetime import timedelta

    clinic_client, _clinic = _create_logged_in_clinic()
    target_day = today_ist() + timedelta(days=2)
    target_iso = target_day.isoformat()
    target_dow = VALID_DAYS[target_day.weekday()]

    room_a = clinic_client.post("/api/clinic-portal/rooms", json={"roomName": "Room A"}).json()["room"]
    room_b = clinic_client.post("/api/clinic-portal/rooms", json={"roomName": "Room B"}).json()["room"]
    room_c = clinic_client.post("/api/clinic-portal/rooms", json={"roomName": "Room C"}).json()["room"]
    assert [room_a["roomCode"], room_b["roomCode"], room_c["roomCode"]] == ["A", "B", "C"]

    doc1 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Switch One",
            "specialization": "General Medicine",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": target_dow, "startTime": "09:00", "endTime": "11:00", "roomId": room_a["id"]},
            ],
        },
    ).json()["doctor"]
    doc1_slot_id = doc1["slots"][0]["id"]

    doc2 = clinic_client.post(
        "/api/clinic-portal/doctors",
        json={
            "fullName": "Dr. Switch Two",
            "specialization": "Pediatrics",
            "avgConsultationMinutes": 15,
            "status": "active",
            "slots": [
                {"dayOfWeek": target_dow, "startTime": "14:00", "endTime": "16:00", "roomId": room_c["id"]},
            ],
        },
    ).json()["doctor"]
    doc2_slot_id = doc2["slots"][0]["id"]

    # Scenario (a): Complete A1 in Room A -> switch to empty Room B -> issue B1 in the SAME slot
    a1 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Completed A1",
            "patientPhone": "+919833330001",
            "markArrived": True,
        },
    ).json()["token"]
    assert a1["tokenCode"] == "A1"
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{a1['id']}/action",
        json={"action": "start_consultation"},
    ).status_code == 200
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{a1['id']}/action",
        json={"action": "complete"},
    ).status_code == 200

    sw_empty = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "roomId": room_b["id"],
        },
    )
    assert sw_empty.status_code == 200, sw_empty.text

    b1_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc1["id"],
            "bookingDate": target_iso,
            "slotId": doc1_slot_id,
            "bookingSource": "walk_in",
            "patientName": "First In Empty Room B",
            "patientPhone": "+919833330002",
        },
    )
    assert b1_res.status_code == 201, b1_res.text
    b1 = b1_res.json()["token"]
    assert b1["tokenCode"] == "B1"
    assert b1["tokenNumber"] == 1

    # Scenario (b): Room B now has B1 (token_number=1).
    # In doc2's afternoon slot in Room C, create waiting C1 (1) and completed C2 (2),
    # then switch doc2's live session to Room B.
    c1 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Waiting C1",
            "patientPhone": "+919833330003",
        },
    ).json()["token"]
    c2 = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Completed C2",
            "patientPhone": "+919833330004",
            "markArrived": True,
        },
    ).json()["token"]
    assert [c1["tokenCode"], c2["tokenCode"]] == ["C1", "C2"]

    # Complete C2 while C1 stays waiting
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{c2['id']}/action",
        json={"action": "start_consultation"},
    ).status_code == 200
    assert clinic_client.post(
        f"/api/clinic-portal/queue/tokens/{c2['id']}/action",
        json={"action": "complete"},
    ).status_code == 200

    sw_b = clinic_client.post(
        "/api/clinic-portal/queue/session/room",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "roomId": room_b["id"],
        },
    )
    assert sw_b.status_code == 200, sw_b.text
    assert sw_b.json()["updatedBookingsCount"] == 1

    with SessionLocal() as db:
        db_c1 = db.get(QueueBooking, uuid.UUID(c1["id"]))
        db_c2 = db.get(QueueBooking, uuid.UUID(c2["id"]))
        assert db_c1 is not None and db_c2 is not None
        assert db_c1.token_code == "C1"
        assert db_c1.token_number == 1
        assert str(db_c1.room_id) == room_b["id"]
        assert db_c2.token_code == "C2"
        assert db_c2.token_number == 2
        assert str(db_c2.room_id) == room_c["id"]

    # Next booking in doc2's switched session (Room B) must get B2 (not skipping to B3!)
    b2_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        json={
            "doctorId": doc2["id"],
            "bookingDate": target_iso,
            "slotId": doc2_slot_id,
            "bookingSource": "walk_in",
            "patientName": "Next Room B Token",
            "patientPhone": "+919833330005",
        },
    )
    assert b2_res.status_code == 201, b2_res.text
    assert b2_res.json()["token"]["tokenCode"] == "B2"
    assert b2_res.json()["token"]["tokenNumber"] == 2


