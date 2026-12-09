"""
End-to-end backend tests for Clinic Admin Reports & Analytics:
- OPD Token & Outcome Report (statuses, overbooked, booking source mix, cancellation reasons)
- Wait-Time & Consultation Pace (wait time, actual vs configured duration, peak hours, busiest days)
- Doctor Performance & Slot Utilization (capacity, leave impact, estimated fee value)
- Group Branch Comparison (group admin vs branch-scoped & individual restrictions)
- Patient Insights (new vs repeat patients, channel adoption, age/gender breakdown)
- CSV export endpoints for all 5 reports & strict branch-session isolation
"""

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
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
    ClinicDoctorUnavailability,
    ClinicOpdRoom,
    ClinicRegistration,
    QueueBooking,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_PHONE_PREFIX = "+9199986"
STRONG_PW = "ClinicReports#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state():
    portal_router.clinic_login_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    portal_router.clinic_login_rate_limiter.reset()


def _login(client: TestClient, identifier: str) -> None:
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": identifier, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text


def _seed_group_clinic_with_data():
    today = today_ist()
    yesterday = today - timedelta(days=1)
    prior_month = today - timedelta(days=45)
    today_dow = VALID_DAYS[today.weekday()]
    yest_dow = VALID_DAYS[yesterday.weekday()]

    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email="reports-group@test.digiq.in",
            clinic_name="Horizon Group Clinics",
            slug="horizon-group-reports-test",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(clinic)
        db.flush()

        b1 = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Indiranagar Branch",
            branch_code="IND",
            login_id="horizon_ind_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560038",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Feet Road",
            is_primary=True,
            status="active",
        )
        b2 = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Whitefield Branch",
            branch_code="WFD",
            login_id="horizon_wfd_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560066",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="ITPL Main Road",
            is_primary=False,
            status="active",
        )
        db.add_all([b1, b2])
        db.flush()

        d1 = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=b1.id,
            full_name="Dr. Meera Nair",
            specialization="Cardiology",
            consultation_fee=700,
            avg_consultation_minutes=15,
            status="active",
        )
        d2 = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=b2.id,
            full_name="Dr. Rohan Verma",
            specialization="Orthopedics",
            consultation_fee=500,
            avg_consultation_minutes=20,
            status="active",
        )
        db.add_all([d1, d2])
        db.flush()

        db.add_all([
            ClinicDoctorBranchMapping(doctor_id=d1.id, branch_id=b1.id, status="active"),
            ClinicDoctorBranchMapping(doctor_id=d2.id, branch_id=b2.id, status="active"),
        ])

        room_b1 = ClinicOpdRoom(
            clinic_id=clinic.id,
            branch_id=b1.id,
            room_name="Cardiology OPD 1",
            room_code="R-101",
            floor_or_wing="1st Floor",
            status="active",
        )
        room_b2 = ClinicOpdRoom(
            clinic_id=clinic.id,
            branch_id=b2.id,
            room_name="Ortho Cabin 2",
            room_code="R-202",
            floor_or_wing="2nd Floor",
            status="active",
        )
        db.add_all([room_b1, room_b2])
        db.flush()

        slot_d1_today = ClinicDoctorSlot(
            doctor_id=d1.id,
            branch_id=b1.id,
            room_id=room_b1.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="11:00",
            label="Morning OPD",
            display_order=0,
        )
        slot_d1_yest = ClinicDoctorSlot(
            doctor_id=d1.id,
            branch_id=b1.id,
            room_id=room_b1.id,
            day_of_week=yest_dow,
            start_time="09:00",
            end_time="11:00",
            label="Morning OPD",
            display_order=0,
        )
        slot_d2_today = ClinicDoctorSlot(
            doctor_id=d2.id,
            branch_id=b2.id,
            room_id=room_b2.id,
            day_of_week=today_dow,
            start_time="14:00",
            end_time="16:00",
            label="Afternoon OPD",
            display_order=0,
        )
        db.add_all([slot_d1_today, slot_d1_yest, slot_d2_today])
        db.flush()

        # Mark d1 unavailable on yesterday to test leave impact
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=d1.id,
                branch_id=b1.id,
                unavailable_date=yesterday,
                is_full_day=True,
                reason="Conference",
            )
        )

        base_ts = datetime(today.year, today.month, today.day, 4, 0, 0, tzinfo=timezone.utc)

        # Prior period visit for repeat-patient detection
        db.add(
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b1.id,
                doctor_id=d1.id,
                slot_id=slot_d1_today.id,
                booking_date=prior_month,
                slot_start_time="09:00",
                slot_end_time="11:00",
                slot_label="Morning OPD",
                token_number=1,
                token_code="T-001",
                queue_position=1,
                booking_source="qr_guest",
                patient_name="Asha Rao",
                patient_phone="+919800000001",
                patient_age=34,
                patient_gender="female",
                avg_consultation_minutes=15,
                tentative_time="09:00",
                recommended_arrival_time="08:50",
                status="completed",
            )
        )

        # Today bookings at b1 (d1):
        # 1) Completed repeat patient with wait = 10 min, consult = 18 min
        # 2) Completed new patient (overbooked, walk_in) with wait = 20 min, consult = 12 min
        # 3) Cancelled with reason
        # 4) No-show
        db.add_all([
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b1.id,
                doctor_id=d1.id,
                slot_id=slot_d1_today.id,
                room_id=room_b1.id,
                room_name=room_b1.room_name,
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="11:00",
                slot_label="Morning OPD",
                token_number=1,
                token_code="T-001",
                queue_position=1,
                booking_source="qr_patient",
                patient_name="Asha Rao",
                patient_phone="+919800000001",
                patient_age=34,
                patient_gender="female",
                avg_consultation_minutes=15,
                tentative_time="09:00",
                recommended_arrival_time="08:50",
                status="completed",
                checked_in_at=base_ts,
                consultation_started_at=base_ts + timedelta(minutes=10),
                completed_at=base_ts + timedelta(minutes=28),
            ),
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b1.id,
                doctor_id=d1.id,
                slot_id=slot_d1_today.id,
                room_id=room_b1.id,
                room_name=room_b1.room_name,
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="11:00",
                slot_label="Morning OPD",
                token_number=2,
                token_code="T-002",
                queue_position=2,
                booking_source="walk_in",
                patient_name="Vikram Singh",
                patient_phone="+919800000002",
                patient_age=52,
                patient_gender="male",
                avg_consultation_minutes=15,
                tentative_time="09:15",
                recommended_arrival_time="09:05",
                status="completed",
                is_overbooked=True,
                overbook_reason="Urgent follow-up",
                checked_in_at=base_ts + timedelta(minutes=15),
                consultation_started_at=base_ts + timedelta(minutes=35),
                completed_at=base_ts + timedelta(minutes=47),
            ),
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b1.id,
                doctor_id=d1.id,
                slot_id=slot_d1_today.id,
                room_id=room_b1.id,
                room_name=room_b1.room_name,
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="11:00",
                slot_label="Morning OPD",
                token_number=3,
                token_code="T-003",
                queue_position=3,
                booking_source="qr_guest",
                patient_name="Kiran Kumar",
                patient_phone="+919800000003",
                patient_age=25,
                patient_gender="male",
                avg_consultation_minutes=15,
                tentative_time="09:30",
                recommended_arrival_time="09:20",
                status="cancelled",
                cancel_reason="Patient rescheduled",
            ),
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b1.id,
                doctor_id=d1.id,
                slot_id=slot_d1_today.id,
                room_id=room_b1.id,
                room_name=room_b1.room_name,
                booking_date=today,
                slot_start_time="09:00",
                slot_end_time="11:00",
                slot_label="Morning OPD",
                token_number=4,
                token_code="T-004",
                queue_position=4,
                booking_source="phone",
                patient_name="Sonia Patel",
                patient_phone="+919800000004",
                avg_consultation_minutes=15,
                tentative_time="09:45",
                recommended_arrival_time="09:35",
                status="no_show",
            ),
            # Branch 2 booking (d2): completed
            QueueBooking(
                clinic_id=clinic.id,
                branch_id=b2.id,
                doctor_id=d2.id,
                slot_id=slot_d2_today.id,
                room_id=room_b2.id,
                room_name=room_b2.room_name,
                booking_date=today,
                slot_start_time="14:00",
                slot_end_time="16:00",
                slot_label="Afternoon OPD",
                token_number=1,
                token_code="T-001",
                queue_position=1,
                booking_source="qr_guest",
                patient_name="Deepak Joshi",
                patient_phone="+919800000005",
                patient_age=65,
                patient_gender="male",
                avg_consultation_minutes=20,
                tentative_time="14:00",
                recommended_arrival_time="13:50",
                status="completed",
                checked_in_at=base_ts + timedelta(hours=5),
                consultation_started_at=base_ts + timedelta(hours=5, minutes=5),
                completed_at=base_ts + timedelta(hours=5, minutes=25),
            ),
        ])

        db.commit()
        return {
            "clinic_id": str(clinic.id),
            "b1_id": str(b1.id),
            "b2_id": str(b2.id),
            "d1_id": str(d1.id),
            "d2_id": str(d2.id),
            "room_b1_id": str(room_b1.id),
            "room_b2_id": str(room_b2.id),
            "today": today.isoformat(),
            "yesterday": yesterday.isoformat(),
        }
    finally:
        db.close()


def test_group_admin_all_five_reports_and_csv_exports():
    seeded = _seed_group_clinic_with_data()
    client = TestClient(app)
    _login(client, "reports-group@test.digiq.in")

    # 1. OPD Outcomes (last_7_days)
    opd_res = client.get("/api/clinic-portal/reports/opd?preset=last_7_days")
    assert opd_res.status_code == 200, opd_res.text
    opd = opd_res.json()
    assert opd["summary"]["totalTokens"] == 5
    assert opd["summary"]["completed"] == 3
    assert opd["summary"]["cancelled"] == 1
    assert opd["summary"]["noShow"] == 1
    assert opd["summary"]["overbooked"] == 1
    assert opd["topCancellationReasons"][0]["reason"] == "Patient rescheduled"
    assert opd["topCancellationReasons"][0]["count"] == 1

    # OPD Room utilization breakdown
    rooms_by_id = {r["roomId"]: r for r in opd["roomUtilization"]}
    assert seeded["room_b1_id"] in rooms_by_id
    assert seeded["room_b2_id"] in rooms_by_id
    r1 = rooms_by_id[seeded["room_b1_id"]]
    assert r1["roomName"] == "Cardiology OPD 1"
    assert r1["roomCode"] == "R-101"
    assert r1["bookedTokens"] == 4
    assert r1["completedTokens"] == 2
    assert r1["cancelledTokens"] == 1
    assert r1["noShowTokens"] == 1
    assert r1["effectiveCapacity"] == 8  # yesterday unavailable (8), today available (8)
    assert r1["utilizationPct"] == 37.5  # 3 non-cancelled tokens / 8 effectiveCapacity
    assert r1["completionRatePct"] == 50.0
    assert r1["avgWaitMinutes"] == 15.0  # (10 + 20) / 2
    r2 = rooms_by_id[seeded["room_b2_id"]]
    assert r2["roomName"] == "Ortho Cabin 2"
    assert r2["bookedTokens"] == 1
    assert r2["completedTokens"] == 1
    assert r2["effectiveCapacity"] == 6  # 120min / 20min
    assert r2["utilizationPct"] == 16.7  # 1 / 6
    assert r2["avgWaitMinutes"] == 5.0

    # Filter by bookingSource=walk_in
    walkin_res = client.get("/api/clinic-portal/reports/opd?preset=last_7_days&bookingSource=walk_in")
    assert walkin_res.status_code == 200
    assert walkin_res.json()["summary"]["totalTokens"] == 1
    assert walkin_res.json()["summary"]["overbooked"] == 1

    # 2. Wait-Time & Consultation Pace
    wait_res = client.get("/api/clinic-portal/reports/wait-time?preset=last_7_days")
    assert wait_res.status_code == 200, wait_res.text
    wt = wait_res.json()
    # Waits: 10, 20, 5 -> avg = 11.7
    assert wt["summary"]["avgWaitMinutes"] == 11.7
    # Consults: 18, 12, 20 -> avg = 16.7
    assert wt["summary"]["avgActualConsultMinutes"] == 16.7
    assert wt["summary"]["peakHourLabel"] == "09 AM – 10 AM"
    assert len(wt["byDoctor"]) == 2
    assert len(wt["bySlot"]) == 2

    # 3. Doctor Performance & Slot Utilization
    doc_res = client.get("/api/clinic-portal/reports/doctors?preset=last_7_days")
    assert doc_res.status_code == 200, doc_res.text
    dr = doc_res.json()
    # d1: 2 completed * 700 = 1400; d2: 1 completed * 500 = 500; total = 1900
    assert dr["summary"]["totalEstimatedFeeValue"] == 1900
    assert dr["summary"]["totalLeaveDays"] == 1
    d1_row = next(r for r in dr["doctors"] if r["doctorId"] == seeded["d1_id"])
    assert d1_row["estimatedFeeValue"] == 1400
    assert d1_row["leaveDays"] == 1
    assert d1_row["unavailableCapacity"] == 8  # 120min / 15min
    assert d1_row["opdRooms"] == ["Cardiology OPD 1"]

    # 4. Branch Comparison (available for group admin)
    br_res = client.get("/api/clinic-portal/reports/branches?preset=last_7_days")
    assert br_res.status_code == 200, br_res.text
    br = br_res.json()
    assert br["available"] is True
    assert br["summary"]["branchCount"] == 2
    assert br["summary"]["topVolumeBranch"] == "Indiranagar Branch"
    assert br["summary"]["lowestWaitBranch"] == "Whitefield Branch"

    # 5. Patient Insights
    pat_res = client.get("/api/clinic-portal/reports/patients?preset=last_7_days")
    assert pat_res.status_code == 200, pat_res.text
    pat = pat_res.json()
    assert pat["summary"]["uniquePatients"] == 5
    # Asha Rao visited 45 days ago -> 1 repeat, 4 new
    assert pat["summary"]["repeatPatients"] == 1
    assert pat["summary"]["newPatients"] == 4
    assert pat["summary"]["ageCapturedCount"] == 4
    assert pat["summary"]["genderCapturedCount"] == 4

    # CSV exports for all reports (including rooms)
    for report_type in ("opd", "rooms", "wait-time", "doctors", "branches", "patients"):
        csv_res = client.get(f"/api/clinic-portal/reports/{report_type}/export.csv?preset=last_7_days")
        assert csv_res.status_code == 200, f"{report_type}: {csv_res.text}"
        assert "text/csv" in csv_res.headers["content-type"]
        assert f"digiq-clinic-{report_type}-" in csv_res.headers["content-disposition"]
        lines = csv_res.text.splitlines()
        assert len(lines) >= 2
        if report_type == "opd":
            assert "OPD Rooms" in lines[0]
            assert "Cardiology OPD 1" in csv_res.text
        elif report_type == "rooms":
            assert "OPD Room,Room Code" in lines[0]
            assert "Cardiology OPD 1" in csv_res.text
            assert "Ortho Cabin 2" in csv_res.text
        elif report_type == "doctors":
            assert "OPD Rooms" in lines[0]
            assert "Cardiology OPD 1" in csv_res.text


def test_branch_scoped_login_cannot_see_other_branch_or_branch_comparison():
    seeded = _seed_group_clinic_with_data()
    client = TestClient(app)
    # Sign in as Whitefield Branch (b2) only
    _login(client, "horizon_wfd_branch")

    # Even if trying to pass b1's branchId, response is strictly locked to b2
    opd_res = client.get(f"/api/clinic-portal/reports/opd?preset=last_7_days&branchId={seeded['b1_id']}")
    assert opd_res.status_code == 200, opd_res.text
    opd = opd_res.json()
    assert opd["filters"]["isBranchSession"] is True
    assert opd["filters"]["branchId"] == seeded["b2_id"]
    assert opd["summary"]["totalTokens"] == 1
    assert opd["summary"]["completed"] == 1
    assert len(opd["roomUtilization"]) == 1
    assert opd["roomUtilization"][0]["roomId"] == seeded["room_b2_id"]
    assert opd["roomUtilization"][0]["roomName"] == "Ortho Cabin 2"

    # Trying to filter by d1 (which belongs to b1) returns 404
    doc_leak = client.get(f"/api/clinic-portal/reports/doctors?preset=last_7_days&doctorId={seeded['d1_id']}")
    assert doc_leak.status_code == 404

    # Branch comparison is unavailable for branch-scoped logins
    br_res = client.get("/api/clinic-portal/reports/branches?preset=last_7_days")
    assert br_res.status_code == 200
    assert br_res.json()["available"] is False
    assert br_res.json()["branches"] == []

    # CSV export for branch comparison is forbidden for branch-scoped logins
    br_csv = client.get("/api/clinic-portal/reports/branches/export.csv?preset=last_7_days")
    assert br_csv.status_code == 403
