"""
Backend tests for Clinic Admin Dashboard patient capacity period filtering:
- Default week mode and explicit week mode
- Month mode (exact calendar-day weekday occurrences in current IST month)
- Custom date range mode (single day, multi-day partial week, 366-day max boundary)
- Clinic group per-clinic comparison and branch filter preserving active period
- Validation errors for invalid period, missing dates, bad format, end < start, and >366 days
"""

import calendar
import sys
from datetime import date, timedelta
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
    ClinicRegistration,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_PHONE_PREFIX = "+9199994"
STRONG_PW = "CapFilter#2026!"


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


def _login(client: TestClient, identifier: str) -> str:
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": identifier, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    return res.json()["csrfToken"]


def _seed_individual_clinic_with_slots() -> ClinicRegistration:
    """
    Doctor with avg_consultation_minutes = 15:
    - Mon 09:00-11:00 -> 120 / 15 = 8 spots
    - Wed 10:00-11:00 -> 60 / 15 = 4 spots
    - Fri 14:00-17:00 -> 180 / 15 = 12 spots
    Weekly total = 24 spots, 3 weekly slots.
    """
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email="cap-indiv@test-digiq.in",
            clinic_name="Capacity Test Clinic",
            slug="capacity-test-clinic",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="10 Residency Road",
            status="active",
        )
        db.add(clinic)
        db.flush()

        doc = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Dr. Meera Nair",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doc)
        db.flush()

        db.add_all(
            [
                ClinicDoctorSlot(
                    doctor_id=doc.id,
                    day_of_week="Mon",
                    start_time="09:00",
                    end_time="11:00",
                    label="Morning",
                ),
                ClinicDoctorSlot(
                    doctor_id=doc.id,
                    day_of_week="Wed",
                    start_time="10:00",
                    end_time="11:00",
                    label="Midday",
                ),
                ClinicDoctorSlot(
                    doctor_id=doc.id,
                    day_of_week="Fri",
                    start_time="14:00",
                    end_time="17:00",
                    label="Afternoon",
                ),
            ]
        )
        db.commit()
        db.refresh(clinic)
        return clinic
    finally:
        db.close()


def _seed_group_clinic_with_branches() -> tuple[ClinicRegistration, ClinicBranch, ClinicBranch]:
    """
    Group clinic with 2 branches:
    - Branch A (Primary): Mon 09:00-10:00 (avg 10m -> 6 spots), Tue 09:00-11:00 (avg 10m -> 12 spots). Weekly = 18.
    - Branch B: Mon 14:00-15:00 (avg 15m -> 4 spots), Thu 09:00-10:30 (avg 15m -> 6 spots). Weekly = 10.
    Combined weekly = 28.
    """
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email="cap-group@test-digiq.in",
            clinic_name="Capacity Test Group",
            slug="capacity-test-group",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(clinic)
        db.flush()

        br_a = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Indiranagar Branch",
            branch_code="IND",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560038",
            address_line_1="100ft Road",
            is_primary=True,
            status="active",
        )
        br_b = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Koramangala Branch",
            branch_code="KOR",
            city="Bengaluru",
            state="Karnataka",
            country="India",
            pincode="560034",
            address_line_1="80ft Road",
            is_primary=False,
            status="active",
        )
        db.add_all([br_a, br_b])
        db.flush()

        doc_a = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=br_a.id,
            full_name="Dr. Arjun Rao",
            specialization="Cardiology",
            avg_consultation_minutes=10,
            status="active",
        )
        doc_b = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=br_b.id,
            full_name="Dr. Kavya Iyer",
            specialization="Pediatrics",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add_all([doc_a, doc_b])
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(doctor_id=doc_a.id, branch_id=br_a.id),
                ClinicDoctorBranchMapping(doctor_id=doc_b.id, branch_id=br_b.id),
                ClinicDoctorSlot(
                    doctor_id=doc_a.id,
                    branch_id=br_a.id,
                    day_of_week="Mon",
                    start_time="09:00",
                    end_time="10:00",
                ),
                ClinicDoctorSlot(
                    doctor_id=doc_a.id,
                    branch_id=br_a.id,
                    day_of_week="Tue",
                    start_time="09:00",
                    end_time="11:00",
                ),
                ClinicDoctorSlot(
                    doctor_id=doc_b.id,
                    branch_id=br_b.id,
                    day_of_week="Mon",
                    start_time="14:00",
                    end_time="15:00",
                ),
                ClinicDoctorSlot(
                    doctor_id=doc_b.id,
                    branch_id=br_b.id,
                    day_of_week="Thu",
                    start_time="09:00",
                    end_time="10:30",
                ),
            ]
        )
        db.commit()
        db.refresh(clinic)
        db.refresh(br_a)
        db.refresh(br_b)
        return clinic, br_a, br_b
    finally:
        db.close()


def _count_weekdays(start: date, end: date) -> dict[str, int]:
    counts = {d: 0 for d in VALID_DAYS}
    cur = start
    while cur <= end:
        counts[VALID_DAYS[cur.weekday()]] += 1
        cur += timedelta(days=1)
    return counts


def test_dashboard_capacity_week_and_month():
    _seed_individual_clinic_with_slots()
    client = TestClient(app)
    _login(client, "cap-indiv@test-digiq.in")

    # Default (week)
    res_week = client.get("/api/clinic-portal/dashboard")
    assert res_week.status_code == 200, res_week.text
    data_week = res_week.json()
    assert data_week["scope"]["capacityPeriod"]["period"] == "week"
    assert data_week["scope"]["capacityPeriod"]["days"] == 7
    assert data_week["kpis"]["totalPatientsCapacity"] == 24
    assert data_week["kpis"]["weeklyPatientsCapacity"] == 24
    assert data_week["kpis"]["periodPatientsCapacity"] == 24
    assert data_week["kpis"]["totalWeeklySlots"] == 3
    by_day_week = {row["day"]: row for row in data_week["weeklyCapacity"]}
    assert by_day_week["Mon"]["capacity"] == 8
    assert by_day_week["Wed"]["capacity"] == 4
    assert by_day_week["Fri"]["capacity"] == 12
    assert all(row["occurrences"] == 1 for row in data_week["weeklyCapacity"])

    # Month mode: exact calendar-day occurrences for current IST month
    res_month = client.get("/api/clinic-portal/dashboard?capacityPeriod=month")
    assert res_month.status_code == 200, res_month.text
    data_month = res_month.json()

    today = today_ist()
    month_start = date(today.year, today.month, 1)
    month_end = date(today.year, today.month, calendar.monthrange(today.year, today.month)[1])
    expected_counts = _count_weekdays(month_start, month_end)
    expected_month_capacity = (
        8 * expected_counts["Mon"]
        + 4 * expected_counts["Wed"]
        + 12 * expected_counts["Fri"]
    )

    assert data_month["scope"]["capacityPeriod"]["period"] == "month"
    assert data_month["scope"]["capacityPeriod"]["startDate"] == month_start.isoformat()
    assert data_month["scope"]["capacityPeriod"]["endDate"] == month_end.isoformat()
    assert data_month["scope"]["capacityPeriod"]["days"] == (month_end - month_start).days + 1
    assert data_month["kpis"]["totalPatientsCapacity"] == expected_month_capacity
    assert data_month["kpis"]["periodPatientsCapacity"] == expected_month_capacity
    assert data_month["kpis"]["weeklyPatientsCapacity"] == 24
    # Today's capacity remains unchanged
    assert data_month["kpis"]["todayPatientsCapacity"] == data_week["kpis"]["todayPatientsCapacity"]

    by_day_month = {row["day"]: row for row in data_month["weeklyCapacity"]}
    assert by_day_month["Mon"]["capacity"] == 8 * expected_counts["Mon"]
    assert by_day_month["Wed"]["capacity"] == 4 * expected_counts["Wed"]
    assert by_day_month["Fri"]["capacity"] == 12 * expected_counts["Fri"]


def test_dashboard_capacity_custom_date_range():
    _seed_individual_clinic_with_slots()
    client = TestClient(app)
    _login(client, "cap-indiv@test-digiq.in")

    # Single Monday: 2026-12-07 is a Monday
    res_single = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-12-07&capacityEndDate=2026-12-07"
    )
    assert res_single.status_code == 200, res_single.text
    data_single = res_single.json()
    assert data_single["scope"]["capacityPeriod"]["period"] == "custom"
    assert data_single["scope"]["capacityPeriod"]["days"] == 1
    assert data_single["scope"]["capacityPeriod"]["unitLabel"] == "1 day"
    assert data_single["kpis"]["totalPatientsCapacity"] == 8
    by_day_single = {row["day"]: row for row in data_single["weeklyCapacity"]}
    assert by_day_single["Mon"]["capacity"] == 8
    assert by_day_single["Wed"]["capacity"] == 0
    assert by_day_single["Fri"]["capacity"] == 0

    # 10-day range: 2026-12-07 (Mon) to 2026-12-16 (Wed)
    # Mon x2 (16), Wed x2 (8), Fri x1 (12) -> total = 36
    res_ten = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-12-07&capacityEndDate=2026-12-16"
    )
    assert res_ten.status_code == 200, res_ten.text
    data_ten = res_ten.json()
    assert data_ten["scope"]["capacityPeriod"]["days"] == 10
    assert data_ten["kpis"]["totalPatientsCapacity"] == 36
    by_day_ten = {row["day"]: row for row in data_ten["weeklyCapacity"]}
    assert by_day_ten["Mon"]["capacity"] == 16
    assert by_day_ten["Wed"]["capacity"] == 8
    assert by_day_ten["Fri"]["capacity"] == 12

    # 366-day max boundary is accepted (2026-01-01 to 2027-01-01 = 366 days)
    res_max = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-01-01&capacityEndDate=2027-01-01"
    )
    assert res_max.status_code == 200, res_max.text
    assert res_max.json()["scope"]["capacityPeriod"]["days"] == 366


def test_dashboard_capacity_group_and_branch_filter():
    _, br_a, br_b = _seed_group_clinic_with_branches()
    client = TestClient(app)
    _login(client, "cap-group@test-digiq.in")

    # 2026-12-07 (Mon) to 2026-12-15 (Tue): 9 days
    # Mon x2, Tue x2, Wed..Sun x1
    # Branch A: Mon(6)*2 + Tue(12)*2 = 36 (weekly 18)
    # Branch B: Mon(4)*2 + Thu(6)*1 = 14 (weekly 10)
    # Combined = 50
    res_all = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-12-07&capacityEndDate=2026-12-15"
    )
    assert res_all.status_code == 200, res_all.text
    data_all = res_all.json()
    assert data_all["kpis"]["totalPatientsCapacity"] == 50
    rows_by_id = {row["branchId"]: row for row in data_all["groupClinics"]}
    assert rows_by_id[str(br_a.id)]["periodCapacity"] == 36
    assert rows_by_id[str(br_a.id)]["weeklyCapacity"] == 18
    assert rows_by_id[str(br_b.id)]["periodCapacity"] == 14
    assert rows_by_id[str(br_b.id)]["weeklyCapacity"] == 10

    # Filtering to Branch B preserves custom period and recalculates KPI + chart
    res_branch_b = client.get(
        f"/api/clinic-portal/dashboard?branchId={br_b.id}&capacityPeriod=custom&capacityStartDate=2026-12-07&capacityEndDate=2026-12-15"
    )
    assert res_branch_b.status_code == 200, res_branch_b.text
    data_b = res_branch_b.json()
    assert data_b["scope"]["selectedBranchId"] == str(br_b.id)
    assert data_b["scope"]["capacityPeriod"]["period"] == "custom"
    assert data_b["kpis"]["totalPatientsCapacity"] == 14
    assert data_b["kpis"]["weeklyPatientsCapacity"] == 10


def test_dashboard_capacity_invalid_ranges_return_400():
    _seed_individual_clinic_with_slots()
    client = TestClient(app)
    _login(client, "cap-indiv@test-digiq.in")

    # Invalid period value
    r1 = client.get("/api/clinic-portal/dashboard?capacityPeriod=quarter")
    assert r1.status_code == 400
    assert r1.json()["code"] == "INVALID_CAPACITY_PERIOD"

    # Custom missing dates
    r2 = client.get("/api/clinic-portal/dashboard?capacityPeriod=custom")
    assert r2.status_code == 400
    assert r2.json()["code"] == "CAPACITY_DATE_RANGE_REQUIRED"

    # Invalid date format
    r3 = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026/12/01&capacityEndDate=2026-12-10"
    )
    assert r3.status_code == 400
    assert r3.json()["code"] == "INVALID_CAPACITY_DATE"

    # End date before start date
    r4 = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-12-15&capacityEndDate=2026-12-10"
    )
    assert r4.status_code == 400
    assert r4.json()["code"] == "INVALID_CAPACITY_DATE_RANGE"

    # Range exceeding 366 days (367 days)
    r5 = client.get(
        "/api/clinic-portal/dashboard?capacityPeriod=custom&capacityStartDate=2026-01-01&capacityEndDate=2027-01-02"
    )
    assert r5.status_code == 400
    assert r5.json()["code"] == "CAPACITY_DATE_RANGE_TOO_LARGE"
