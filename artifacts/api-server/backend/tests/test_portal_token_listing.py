"""
Tests for Clinic, Group Clinic (including branch-scoped logins), and Doctor Portal
Tokens & Bookings listing endpoints:
- GET /api/clinic-portal/queue/tokens
- GET /api/doctor-portal/queue/tokens

Verifies:
- Summary counter cards calculation (Total Generated, Active/Waiting, Served,
  Missed/No-Show, Cancelled) independent of active status filter
- Filters: date range, branch, doctor/clinic, OPD slot, time range, status
  (individual and counter groups), booking source, search (name/phone/token)
- Pagination and full booking details metadata (timestamps, room, audit notes)
- Strict scoping for branch-scoped logins and Doctor Portal accepted clinics
"""

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import delete

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicOpdRoom,
    ClinicRegistration,
    DoctorAccount,
    QueueBooking,
    utcnow,
)
from app.security import hash_password  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402


def test_clinic_group_branch_and_doctor_token_listing():
    unique = secrets.token_hex(4)
    today = today_ist()
    yesterday = today - timedelta(days=1)
    today_dow = VALID_DAYS[today.weekday()]
    yesterday_dow = VALID_DAYS[yesterday.weekday()]

    password = "TestPassword!123"
    pw_hash = hash_password(password)

    # IDs
    group_clinic_id = uuid.uuid4()
    other_clinic_id = uuid.uuid4()
    branch_a_id = uuid.uuid4()
    branch_b_id = uuid.uuid4()
    room_a_id = uuid.uuid4()
    doc_a_id = uuid.uuid4()
    doc_b_id = uuid.uuid4()
    doc_other_accepted_id = uuid.uuid4()
    doc_other_pending_id = uuid.uuid4()
    doctor_account_id = uuid.uuid4()

    slot_a_morning_id = uuid.uuid4()
    slot_b_evening_id = uuid.uuid4()
    slot_other_id = uuid.uuid4()

    group_email = f"grp-tok-{unique}@example.com"
    group_phone = f"+9198{secrets.randbelow(90000000) + 10000000}"
    branch_a_login = f"branch-a-{unique}"
    other_email = f"oth-tok-{unique}@example.com"
    other_phone = f"+9197{secrets.randbelow(90000000) + 10000000}"
    doctor_phone = f"+9196{secrets.randbelow(90000000) + 10000000}"

    now = utcnow()
    booking_ids: list[uuid.UUID] = []

    with SessionLocal() as db:
        group_clinic = ClinicRegistration(
            id=group_clinic_id,
            clinic_name=f"Apex Group Clinic {unique}",
            slug=f"apex-grp-{unique}",
            clinic_type="group",
            phone=group_phone,
            email=group_email,
            password_hash=pw_hash,
            status="active",
            pincode="400001",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="100 Main Road",
        )
        other_clinic = ClinicRegistration(
            id=other_clinic_id,
            clinic_name=f"Solo Care Clinic {unique}",
            slug=f"solo-care-{unique}",
            clinic_type="individual",
            phone=other_phone,
            email=other_email,
            password_hash=pw_hash,
            status="active",
            pincode="400002",
            country="India",
            state="Maharashtra",
            city="Pune",
            address_line_1="200 Park Lane",
        )
        db.add_all([group_clinic, other_clinic])
        db.flush()

        branch_a = ClinicBranch(
            id=branch_a_id,
            clinic_id=group_clinic_id,
            branch_name="Andheri West",
            branch_code="AND",
            login_id=branch_a_login,
            password_hash=pw_hash,
            login_enabled=True,
            pincode="400053",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="Andheri Road",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            id=branch_b_id,
            clinic_id=group_clinic_id,
            branch_name="Bandra East",
            branch_code="BAN",
            pincode="400051",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="Bandra Kurla Complex",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.flush()

        room_a = ClinicOpdRoom(
            id=room_a_id,
            clinic_id=group_clinic_id,
            branch_id=branch_a_id,
            room_name="OPD Cabin 1",
            room_code="C1",
            floor_or_wing="2nd Floor",
            status="active",
        )
        db.add(room_a)
        db.flush()

        doctor_account = DoctorAccount(
            id=doctor_account_id,
            phone=doctor_phone,
            salutation="Dr.",
            full_name="Aarav Mehta",
            email=f"dr-aarav-{unique}@example.com",
            password_hash=pw_hash,
            status="active",
            phone_verified_at=now,
            activated_at=now,
        )
        db.add(doctor_account)
        db.flush()

        doc_a = ClinicDoctor(
            id=doc_a_id,
            clinic_id=group_clinic_id,
            branch_id=branch_a_id,
            salutation="Dr.",
            full_name="Aarav Mehta",
            specialization="Cardiology",
            phone=doctor_phone,
            avg_consultation_minutes=15,
            status="active",
            doctor_account_id=doctor_account_id,
            portal_link_status="accepted",
        )
        doc_b = ClinicDoctor(
            id=doc_b_id,
            clinic_id=group_clinic_id,
            branch_id=branch_b_id,
            salutation="Dr.",
            full_name="Neha Kapoor",
            specialization="Dermatology",
            avg_consultation_minutes=10,
            status="active",
        )
        doc_other_accepted = ClinicDoctor(
            id=doc_other_accepted_id,
            clinic_id=other_clinic_id,
            salutation="Dr.",
            full_name="Aarav Mehta",
            specialization="Cardiology",
            phone=doctor_phone,
            avg_consultation_minutes=15,
            status="active",
            doctor_account_id=doctor_account_id,
            portal_link_status="accepted",
        )
        doc_other_pending = ClinicDoctor(
            id=doc_other_pending_id,
            clinic_id=other_clinic_id,
            salutation="Dr.",
            full_name="Aarav Mehta",
            specialization="Cardiology",
            phone=doctor_phone,
            avg_consultation_minutes=15,
            status="active",
            doctor_account_id=doctor_account_id,
            portal_link_status="pending_acceptance",
        )
        db.add_all([doc_a, doc_b, doc_other_accepted, doc_other_pending])
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(doctor_id=doc_a_id, branch_id=branch_a_id, status="active"),
                ClinicDoctorBranchMapping(doctor_id=doc_b_id, branch_id=branch_b_id, status="active"),
            ]
        )

        slot_a_morning = ClinicDoctorSlot(
            id=slot_a_morning_id,
            doctor_id=doc_a_id,
            branch_id=branch_a_id,
            room_id=room_a_id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="12:00",
            label="Morning OPD",
            display_order=0,
        )
        slot_b_evening = ClinicDoctorSlot(
            id=slot_b_evening_id,
            doctor_id=doc_b_id,
            branch_id=branch_b_id,
            day_of_week=yesterday_dow,
            start_time="17:00",
            end_time="20:00",
            label="Evening OPD",
            display_order=0,
        )
        slot_other = ClinicDoctorSlot(
            id=slot_other_id,
            doctor_id=doc_other_accepted_id,
            day_of_week=today_dow,
            start_time="10:00",
            end_time="13:00",
            label="Midday OPD",
            display_order=0,
        )
        db.add_all([slot_a_morning, slot_b_evening, slot_other])
        db.flush()

        # Seed diverse tokens across statuses, dates, branches, doctors, and sources
        seeded_bookings = [
            # 1. Group Clinic, Branch A, Doc A, Today, booked, qr_guest
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=group_clinic_id,
                branch_id=branch_a_id,
                doctor_id=doc_a_id,
                slot_id=slot_a_morning_id,
                room_id=room_a_id,
                room_name="OPD Cabin 1",
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="12:00",
                slot_label="Morning OPD",
                token_number=1,
                token_code=f"AND-C1-01-{unique[:2].upper()}",
                queue_position=1,
                booking_source="qr_guest",
                patient_name="Rohan Sharma",
                patient_phone="+919811111111",
                patient_email="rohan@example.com",
                patient_age=34,
                patient_gender="male",
                notes="First visit for BP check",
                avg_consultation_minutes=15,
                tentative_time="09:15",
                recommended_arrival_time="09:05",
                status="booked",
                created_at=now - timedelta(minutes=50),
            ),
            # 2. Group Clinic, Branch A, Doc A, Today, checked_in, walk_in, priority override + overbooked
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=group_clinic_id,
                branch_id=branch_a_id,
                doctor_id=doc_a_id,
                slot_id=slot_a_morning_id,
                room_id=room_a_id,
                room_name="OPD Cabin 1",
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="12:00",
                slot_label="Morning OPD",
                token_number=2,
                token_code=f"AND-C1-02-{unique[:2].upper()}",
                queue_position=2,
                booking_source="walk_in",
                patient_name="Priya Nair",
                patient_phone="+919822222222",
                patient_age=68,
                patient_gender="female",
                avg_consultation_minutes=15,
                tentative_time="09:30",
                recommended_arrival_time="09:20",
                status="checked_in",
                checked_in_at=now - timedelta(minutes=30),
                is_overbooked=True,
                overbook_reason="Senior citizen urgent check",
                is_priority_override=True,
                priority_override_reason="Chest discomfort",
                priority_override_by="Dr. Aarav Mehta (Doctor Portal)",
                priority_override_at=now - timedelta(minutes=25),
                created_at=now - timedelta(minutes=45),
            ),
            # 3. Group Clinic, Branch A, Doc A, Today, completed (Served), phone, full lifecycle timestamps
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=group_clinic_id,
                branch_id=branch_a_id,
                doctor_id=doc_a_id,
                slot_id=slot_a_morning_id,
                room_id=room_a_id,
                room_name="OPD Cabin 1",
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="12:00",
                slot_label="Morning OPD",
                token_number=3,
                token_code=f"AND-C1-03-{unique[:2].upper()}",
                queue_position=3,
                booking_source="phone",
                patient_name="Vikram Joshi",
                patient_phone="+919833333333",
                avg_consultation_minutes=15,
                tentative_time="09:45",
                recommended_arrival_time="09:35",
                status="completed",
                checked_in_at=now - timedelta(minutes=40),
                called_at=now - timedelta(minutes=35),
                consultation_started_at=now - timedelta(minutes=34),
                completed_at=now - timedelta(minutes=20),
                created_at=now - timedelta(minutes=60),
            ),
            # 4. Group Clinic, Branch B, Doc B, Yesterday, missed, qr_patient
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=group_clinic_id,
                branch_id=branch_b_id,
                doctor_id=doc_b_id,
                slot_id=slot_b_evening_id,
                booking_date=yesterday,
                slot_start_time="17:00",
                slot_end_time="20:00",
                slot_label="Evening OPD",
                token_number=1,
                token_code=f"BAN-01-{unique[:2].upper()}",
                queue_position=1,
                booking_source="qr_patient",
                patient_name="Meera Deshmukh",
                patient_phone="+919844444444",
                avg_consultation_minutes=10,
                tentative_time="17:30",
                recommended_arrival_time="17:20",
                status="missed",
                miss_count=1,
                last_missed_at=now - timedelta(hours=12),
                is_late=True,
                late_inserted_at=now - timedelta(hours=11),
                created_at=now - timedelta(days=1),
            ),
            # 5. Group Clinic, Branch B, Doc B, Yesterday, cancelled, portal_guest
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=group_clinic_id,
                branch_id=branch_b_id,
                doctor_id=doc_b_id,
                slot_id=slot_b_evening_id,
                booking_date=yesterday,
                slot_start_time="17:00",
                slot_end_time="20:00",
                slot_label="Evening OPD",
                token_number=2,
                token_code=f"BAN-02-{unique[:2].upper()}",
                queue_position=2,
                booking_source="portal_guest",
                patient_name="Karan Malhotra",
                patient_phone="+919855555555",
                avg_consultation_minutes=10,
                tentative_time="18:00",
                recommended_arrival_time="17:50",
                status="cancelled",
                cancelled_at=now - timedelta(hours=14),
                cancel_reason="Patient travelled out of town",
                rescheduled_at=now - timedelta(hours=16),
                reschedule_count=1,
                previous_schedule_summary="Morning OPD (09:00–12:00)",
                reschedule_reason="Work conflict",
                created_at=now - timedelta(days=1, minutes=10),
            ),
            # 6. Other Clinic (accepted for Dr. Aarav), Today, no_show
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=other_clinic_id,
                doctor_id=doc_other_accepted_id,
                slot_id=slot_other_id,
                booking_date=today,
                slot_start_time="10:00",
                slot_end_time="13:00",
                slot_label="Midday OPD",
                token_number=1,
                token_code=f"SOL-01-{unique[:2].upper()}",
                queue_position=1,
                booking_source="qr_guest",
                patient_name="Ananya Rao",
                patient_phone="+919866666666",
                avg_consultation_minutes=15,
                tentative_time="10:30",
                recommended_arrival_time="10:20",
                status="no_show",
                created_at=now - timedelta(minutes=15),
            ),
            # 7. Other Clinic (pending_acceptance — must NOT appear in Doctor Portal!)
            QueueBooking(
                id=uuid.uuid4(),
                clinic_id=other_clinic_id,
                doctor_id=doc_other_pending_id,
                booking_date=today,
                slot_start_time="11:00",
                slot_end_time="12:00",
                token_number=9,
                token_code=f"PEN-09-{unique[:2].upper()}",
                queue_position=1,
                booking_source="walk_in",
                patient_name="Hidden Pending Patient",
                patient_phone="+919877777777",
                avg_consultation_minutes=15,
                tentative_time="11:15",
                recommended_arrival_time="11:05",
                status="booked",
                created_at=now - timedelta(minutes=5),
            ),
        ]
        booking_ids = [b.id for b in seeded_bookings]
        db.add_all(seeded_bookings)
        db.commit()

    try:
        # 1. Group Clinic Admin Login
        with TestClient(app) as clinic_client:
            login_res = clinic_client.post(
                "/api/clinic-portal/auth/login",
                json={"identifier": group_email, "password": password, "rememberMe": False},
            )
            assert login_res.status_code == 200, login_res.text

            # List all tokens
            res = clinic_client.get("/api/clinic-portal/queue/tokens")
            assert res.status_code == 200, res.text
            data = res.json()
            assert data["total"] == 5
            assert len(data["items"]) == 5
            assert data["summary"] == {
                "totalGenerated": 5,
                "activeWaiting": 2,
                "booked": 1,
                "checkedIn": 1,
                "inConsultation": 0,
                "served": 1,
                "missedNoShow": 1,
                "missed": 1,
                "noShow": 0,
                "cancelled": 1,
            }
            assert len(data["availableSlots"]) >= 2

            # Verify full booking details metadata on served & priority tokens
            by_name = {item["patientName"]: item for item in data["items"]}
            vikram = by_name["Vikram Joshi"]
            assert vikram["roomName"] == "OPD Cabin 1"
            assert vikram["roomCode"] == "C1"
            assert vikram["floorOrWing"] == "2nd Floor"
            assert vikram["branchName"] == "Andheri West"
            assert vikram["doctorName"] == "Dr. Aarav Mehta"
            assert vikram["checkedInAt"] is not None
            assert vikram["calledAt"] is not None
            assert vikram["consultationStartedAt"] is not None
            assert vikram["completedAt"] is not None

            priya = by_name["Priya Nair"]
            assert priya["isOverbooked"] is True
            assert priya["overbookReason"] == "Senior citizen urgent check"
            assert priya["isPriorityOverride"] is True
            assert priya["priorityOverrideReason"] == "Chest discomfort"
            assert priya["priorityOverrideBy"] == "Dr. Aarav Mehta (Doctor Portal)"

            karan = by_name["Karan Malhotra"]
            assert karan["cancelReason"] == "Patient travelled out of town"
            assert karan["isRescheduled"] is True
            assert karan["previousScheduleSummary"] == "Morning OPD (09:00–12:00)"
            assert karan["rescheduleReason"] == "Work conflict"

            # Filter by status group "active" — summary counters stay intact!
            res_active = clinic_client.get("/api/clinic-portal/queue/tokens?status=active")
            assert res_active.status_code == 200
            active_data = res_active.json()
            assert active_data["total"] == 2
            assert {i["status"] for i in active_data["items"]} == {"booked", "checked_in"}
            assert active_data["summary"]["totalGenerated"] == 5
            assert active_data["summary"]["served"] == 1
            assert active_data["summary"]["cancelled"] == 1

            # Filter by branch
            res_branch_b = clinic_client.get(f"/api/clinic-portal/queue/tokens?branchId={branch_b_id}")
            assert res_branch_b.status_code == 200
            b_data = res_branch_b.json()
            assert b_data["total"] == 2
            assert b_data["summary"]["totalGenerated"] == 2
            assert b_data["summary"]["missedNoShow"] == 1
            assert b_data["summary"]["cancelled"] == 1

            # Filter by doctor + bookingSource
            res_doc_src = clinic_client.get(
                f"/api/clinic-portal/queue/tokens?doctorId={doc_a_id}&bookingSource=walk_in"
            )
            assert res_doc_src.status_code == 200
            assert res_doc_src.json()["total"] == 1
            assert res_doc_src.json()["items"][0]["patientName"] == "Priya Nair"

            # Filter by date range (today only)
            res_today = clinic_client.get(
                f"/api/clinic-portal/queue/tokens?startDate={today.isoformat()}&endDate={today.isoformat()}"
            )
            assert res_today.status_code == 200
            assert res_today.json()["total"] == 3

            # Filter by time range (09:20 to 09:50)
            res_time = clinic_client.get("/api/clinic-portal/queue/tokens?timeFrom=09:20&timeTo=09:50")
            assert res_time.status_code == 200
            assert {i["patientName"] for i in res_time.json()["items"]} == {
                "Priya Nair",
                "Vikram Joshi",
            }

            # Filter by slotId
            res_slot = clinic_client.get(f"/api/clinic-portal/queue/tokens?slotId={slot_b_evening_id}")
            assert res_slot.status_code == 200
            assert res_slot.json()["total"] == 2

            # Search by token code / phone / name
            res_search = clinic_client.get("/api/clinic-portal/queue/tokens?search=983333")
            assert res_search.status_code == 200
            assert res_search.json()["total"] == 1
            assert res_search.json()["items"][0]["patientName"] == "Vikram Joshi"

            # Pagination
            res_p1 = clinic_client.get("/api/clinic-portal/queue/tokens?page=1&pageSize=2")
            res_p2 = clinic_client.get("/api/clinic-portal/queue/tokens?page=2&pageSize=2")
            assert res_p1.status_code == 200 and res_p2.status_code == 200
            assert len(res_p1.json()["items"]) == 2
            assert len(res_p2.json()["items"]) == 2
            p1_ids = {i["id"] for i in res_p1.json()["items"]}
            p2_ids = {i["id"] for i in res_p2.json()["items"]}
            assert p1_ids.isdisjoint(p2_ids)

            # Invalid filter validations
            assert (
                clinic_client.get(
                    f"/api/clinic-portal/queue/tokens?startDate={today.isoformat()}&endDate={yesterday.isoformat()}"
                ).status_code
                == 400
            )
            assert (
                clinic_client.get("/api/clinic-portal/queue/tokens?timeFrom=14:00&timeTo=10:00").status_code
                == 400
            )
            assert (
                clinic_client.get("/api/clinic-portal/queue/tokens?status=not_a_status").status_code
                == 400
            )

        # 2. Branch-Scoped Clinic Login (locked to Branch A)
        with TestClient(app) as branch_client:
            b_login = branch_client.post(
                "/api/clinic-portal/auth/login",
                json={"identifier": branch_a_login, "password": password, "rememberMe": False},
            )
            assert b_login.status_code == 200, b_login.text

            # Even if caller passes branch_b_id, branch session locks to Branch A
            b_res = branch_client.get(f"/api/clinic-portal/queue/tokens?branchId={branch_b_id}")
            assert b_res.status_code == 200, b_res.text
            b_json = b_res.json()
            assert b_json["total"] == 3
            assert all(i["branchId"] == str(branch_a_id) for i in b_json["items"])

        # 3. Doctor Portal Login (cross-clinic accepted associations only)
        with TestClient(app) as doctor_client:
            d_login = doctor_client.post(
                "/api/doctor-auth/login",
                json={"phone": doctor_phone, "password": password, "rememberMe": False},
            )
            assert d_login.status_code == 200, d_login.text

            d_res = doctor_client.get("/api/doctor-portal/queue/tokens")
            assert d_res.status_code == 200, d_res.text
            d_data = d_res.json()
            # 3 from Group Clinic (doc_a) + 1 from Other Clinic (doc_other_accepted) = 4
            # Must exclude doc_b (different doctor) and doc_other_pending (not accepted)
            assert d_data["total"] == 4
            names = {i["patientName"] for i in d_data["items"]}
            assert names == {"Rohan Sharma", "Priya Nair", "Vikram Joshi", "Ananya Rao"}
            assert "Hidden Pending Patient" not in names
            assert d_data["summary"]["totalGenerated"] == 4
            assert d_data["summary"]["activeWaiting"] == 2
            assert d_data["summary"]["served"] == 1
            assert d_data["summary"]["missedNoShow"] == 1
            assert d_data["summary"]["noShow"] == 1
            assert d_data["summary"]["cancelled"] == 0

            # Filter Doctor Portal by clinicDoctorId
            d_other = doctor_client.get(
                f"/api/doctor-portal/queue/tokens?clinicDoctorId={doc_other_accepted_id}"
            )
            assert d_other.status_code == 200
            assert d_other.json()["total"] == 1
            assert d_other.json()["items"][0]["patientName"] == "Ananya Rao"

            # Filter Doctor Portal by status=missed_no_show
            d_missed = doctor_client.get("/api/doctor-portal/queue/tokens?status=missed_no_show")
            assert d_missed.status_code == 200
            assert d_missed.json()["total"] == 1
            assert d_missed.json()["items"][0]["status"] == "no_show"
            assert d_missed.json()["summary"]["totalGenerated"] == 4

            # Trying to filter by pending clinicDoctorId returns 404
            d_forbidden = doctor_client.get(
                f"/api/doctor-portal/queue/tokens?clinicDoctorId={doc_other_pending_id}"
            )
            assert d_forbidden.status_code == 404
    finally:
        with SessionLocal() as db:
            if booking_ids:
                db.execute(delete(QueueBooking).where(QueueBooking.id.in_(booking_ids)))
            db.execute(
                delete(ClinicDoctorSlot).where(
                    ClinicDoctorSlot.id.in_([slot_a_morning_id, slot_b_evening_id, slot_other_id])
                )
            )
            db.execute(
                delete(ClinicDoctorBranchMapping).where(
                    ClinicDoctorBranchMapping.doctor_id.in_([doc_a_id, doc_b_id])
                )
            )
            db.execute(
                delete(ClinicDoctor).where(
                    ClinicDoctor.id.in_(
                        [doc_a_id, doc_b_id, doc_other_accepted_id, doc_other_pending_id]
                    )
                )
            )
            db.execute(delete(ClinicOpdRoom).where(ClinicOpdRoom.id == room_a_id))
            db.execute(
                delete(ClinicBranch).where(ClinicBranch.id.in_([branch_a_id, branch_b_id]))
            )
            db.execute(
                delete(ClinicRegistration).where(
                    ClinicRegistration.id.in_([group_clinic_id, other_clinic_id])
                )
            )
            db.execute(delete(DoctorAccount).where(DoctorAccount.id == doctor_account_id))
            db.commit()
