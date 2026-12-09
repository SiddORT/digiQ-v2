"""
End-to-end backend tests for Super Admin Reports & Analytics (/api/reports/*).

Covers:
1. Unauthenticated access rejected with 401
2. RBAC permission gating (reports_analytics:view and reports_analytics:download)
3. Clinic scope enforcement (custom-scoped admin only sees assigned clinics, 403 on out-of-scope clinicId)
4. Network & Clinic Growth report aggregations & CSV export
5. Platform Token & Queue Throughput report aggregations, channel mix, granularity & CSV export
6. Wait-Time & OPD Efficiency report (wait time, actual vs configured duration, late, overbooked, disrupted sessions) & CSV exports
7. Specialization & Capacity Demand report (slot utilization, peak days, busiest windows) & CSV exports
8. Date range validation
"""

import secrets
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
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
    AdminRole,
    AdminRoleClinic,
    AdminRolePermission,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    QueueBooking,
    QueueSession,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_PASSWORD = f"DigiQ#Reports!{secrets.token_hex(6)}A9"
TEST_SCOPED_EMAIL = "reports-scoped-admin@test-reports.digiq.in"
TEST_NOACCESS_EMAIL = "reports-noaccess-admin@test-reports.digiq.in"
TEST_PHONE_PREFIX = "+9199996"
TEST_ROLE_SCOPED = "Test Reports Scoped Viewer"
TEST_ROLE_NOACCESS = "Test Reports No Access"


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin_and_data():
    db = SessionLocal()
    try:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()
    _cleanup_test_data()
    seeded = _seed_test_data()

    yield seeded

    _cleanup_test_data()
    db = SessionLocal()
    try:
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin:
            if original_hash:
                admin.password_hash = original_hash
            admin.failed_login_count = 0
            admin.locked_until = None
            admin.status = "active"
        db.commit()
    finally:
        db.close()
    login_rate_limiter.reset()


def _cleanup_test_data() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(AdminUser).where(
                AdminUser.email.in_([TEST_SCOPED_EMAIL, TEST_NOACCESS_EMAIL])
            )
        )
        db.execute(
            delete(AdminRole).where(
                AdminRole.role_name.in_([TEST_ROLE_SCOPED, TEST_ROLE_NOACCESS])
            )
        )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


def _seed_test_data() -> dict:
    db = SessionLocal()
    try:
        today = today_ist()
        yesterday = today - timedelta(days=1)
        now_utc = datetime.now(timezone.utc)

        clinic_a = ClinicRegistration(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0001",
            email="reports-clinic-a@test-reports.digiq.in",
            clinic_name="Alpha Report Group Clinic",
            slug=f"test-rep-alpha-{secrets.token_hex(3)}",
            clinic_type="group",
            password_hash=hash_password("ClinicPass#123"),
            city="Mumbai",
            state="Maharashtra",
            pincode="400001",
            status="active",
            created_at=now_utc - timedelta(days=2),
        )
        clinic_b = ClinicRegistration(
            id=uuid.uuid4(),
            phone=f"{TEST_PHONE_PREFIX}0002",
            email="reports-clinic-b@test-reports.digiq.in",
            clinic_name="Beta Report Individual Clinic",
            slug=f"test-rep-beta-{secrets.token_hex(3)}",
            clinic_type="individual",
            password_hash=hash_password("ClinicPass#123"),
            city="Pune",
            state="Maharashtra",
            pincode="411001",
            status="pending",
            created_at=now_utc - timedelta(days=1),
        )
        db.add_all([clinic_a, clinic_b])
        db.flush()

        branch_a1 = ClinicBranch(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_name="Alpha Andheri Branch",
            pincode="400053",
            country="India",
            state="Maharashtra",
            city="Mumbai",
            address_line_1="101 Link Road",
            is_primary=True,
            status="active",
        )
        db.add(branch_a1)
        db.flush()

        doc_a1 = ClinicDoctor(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_id=branch_a1.id,
            full_name="Dr. Report Cardio",
            specialization="Cardiology",
            avg_consultation_minutes=15,
            status="active",
            portal_link_status="accepted",
        )
        doc_a2 = ClinicDoctor(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_id=branch_a1.id,
            full_name="Dr. Report Ortho",
            specialization="Orthopedics",
            avg_consultation_minutes=20,
            status="active",
            portal_link_status="invite_sent",
        )
        doc_b1 = ClinicDoctor(
            id=uuid.uuid4(),
            clinic_id=clinic_b.id,
            full_name="Dr. Report Derma",
            specialization="Dermatology",
            avg_consultation_minutes=15,
            status="active",
            portal_link_status="not_invited",
        )
        db.add_all([doc_a1, doc_a2, doc_b1])
        db.flush()

        today_day = VALID_DAYS[today.weekday()]
        yesterday_day = VALID_DAYS[yesterday.weekday()]

        slot_a1 = ClinicDoctorSlot(
            id=uuid.uuid4(),
            doctor_id=doc_a1.id,
            branch_id=branch_a1.id,
            day_of_week=today_day,
            start_time="09:00",
            end_time="11:00",  # 120m / 15m = 8 capacity per occurrence
            label="Morning OPD",
        )
        slot_b1 = ClinicDoctorSlot(
            id=uuid.uuid4(),
            doctor_id=doc_b1.id,
            day_of_week=yesterday_day,
            start_time="16:00",
            end_time="18:00",  # 120m / 15m = 8 capacity
            label="Evening OPD",
        )
        db.add_all([slot_a1, slot_b1])
        db.flush()

        # Bookings for clinic A (today):
        # 1) Completed booking: 10 min wait, 20 min actual consult (vs 15 min configured), qr_guest
        t_checkin = now_utc - timedelta(minutes=40)
        t_start = t_checkin + timedelta(minutes=10)
        t_done = t_start + timedelta(minutes=20)
        b1 = QueueBooking(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_id=branch_a1.id,
            doctor_id=doc_a1.id,
            slot_id=slot_a1.id,
            booking_date=today,
            slot_start_time="09:00",
            slot_end_time="11:00",
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="qr_guest",
            patient_name="Patient One",
            patient_phone="+919800000001",
            avg_consultation_minutes=15,
            tentative_time="09:00",
            recommended_arrival_time="08:50",
            status="completed",
            checked_in_at=t_checkin,
            consultation_started_at=t_start,
            completed_at=t_done,
            is_late=True,
            is_overbooked=False,
        )
        # 2) Cancelled booking, walk_in, overbooked
        b2 = QueueBooking(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_id=branch_a1.id,
            doctor_id=doc_a1.id,
            slot_id=slot_a1.id,
            booking_date=today,
            slot_start_time="09:00",
            slot_end_time="11:00",
            token_number=2,
            token_code="T-002",
            queue_position=2,
            booking_source="walk_in",
            patient_name="Patient Two",
            patient_phone="+919800000002",
            avg_consultation_minutes=15,
            tentative_time="09:15",
            recommended_arrival_time="09:05",
            status="cancelled",
            is_overbooked=True,
        )
        # 3) No-show booking for clinic B (yesterday), phone
        b3 = QueueBooking(
            id=uuid.uuid4(),
            clinic_id=clinic_b.id,
            doctor_id=doc_b1.id,
            slot_id=slot_b1.id,
            booking_date=yesterday,
            slot_start_time="16:00",
            slot_end_time="18:00",
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="phone",
            patient_name="Patient Three",
            patient_phone="+919800000003",
            avg_consultation_minutes=15,
            tentative_time="16:00",
            recommended_arrival_time="15:50",
            status="no_show",
        )
        db.add_all([b1, b2, b3])

        # Disrupted queue session for clinic A
        sess_a = QueueSession(
            id=uuid.uuid4(),
            clinic_id=clinic_a.id,
            branch_id=branch_a1.id,
            doctor_id=doc_a1.id,
            slot_id=slot_a1.id,
            queue_date=today,
            slot_start_time="09:00",
            slot_end_time="11:00",
            status="paused",
            status_reason="Emergency procedure",
            paused_at=now_utc - timedelta(minutes=15),
        )
        db.add(sess_a)

        # Create scoped role (reports_analytics:view only, NO download, scoped to clinic_a only)
        role_scoped = AdminRole(
            role_name=TEST_ROLE_SCOPED,
            description="Scoped view-only reports role",
            status="active",
            is_system=False,
            clinic_scope_type="custom",
        )
        role_noaccess = AdminRole(
            role_name=TEST_ROLE_NOACCESS,
            description="No reports permission",
            status="active",
            is_system=False,
            clinic_scope_type="all",
        )
        db.add_all([role_scoped, role_noaccess])
        db.flush()

        db.add(
            AdminRolePermission(
                role_id=role_scoped.id,
                module_key="reports_analytics",
                can_view=True,
                can_download=False,
            )
        )
        db.add(AdminRoleClinic(role_id=role_scoped.id, clinic_id=clinic_a.id))

        user_scoped = AdminUser(
            name="Scoped Viewer",
            email=TEST_SCOPED_EMAIL,
            password_hash=hash_password(TEST_PASSWORD),
            role_id=role_scoped.id,
            status="active",
        )
        user_noaccess = AdminUser(
            name="No Access Admin",
            email=TEST_NOACCESS_EMAIL,
            password_hash=hash_password(TEST_PASSWORD),
            role_id=role_noaccess.id,
            status="active",
        )
        db.add_all([user_scoped, user_noaccess])
        db.commit()

        return {
            "clinic_a_id": str(clinic_a.id),
            "clinic_b_id": str(clinic_b.id),
            "today": today.isoformat(),
            "yesterday": yesterday.isoformat(),
        }
    finally:
        db.close()


def _login_client(email: str) -> TestClient:
    client = TestClient(app)
    resp = client.post("/api/auth/login", json={"email": email, "password": TEST_PASSWORD})
    assert resp.status_code == 200, resp.text
    return client


def test_unauthenticated_rejected():
    client = TestClient(app)
    for path in (
        "/api/reports/filters",
        "/api/reports/growth",
        "/api/reports/throughput",
        "/api/reports/efficiency",
        "/api/reports/specialization",
        "/api/reports/growth/export",
    ):
        r = client.get(path)
        assert r.status_code == 401


def test_rbac_permissions_and_clinic_scope(setup_superadmin_and_data):
    seeded = setup_superadmin_and_data
    noaccess = _login_client(TEST_NOACCESS_EMAIL)
    assert noaccess.get("/api/reports/growth").status_code == 403
    assert noaccess.get("/api/reports/filters").status_code == 403

    scoped = _login_client(TEST_SCOPED_EMAIL)
    # Can view filters & reports
    r_filters = scoped.get("/api/reports/filters")
    assert r_filters.status_code == 200
    filter_ids = {c["id"] for c in r_filters.json()["clinics"]}
    assert filter_ids == {seeded["clinic_a_id"]}

    # Growth report scoped only to clinic_a
    r_growth = scoped.get(
        "/api/reports/growth",
        params={"startDate": seeded["yesterday"], "endDate": seeded["today"]},
    )
    assert r_growth.status_code == 200
    g_data = r_growth.json()
    assert g_data["summary"]["totalClinics"] == 1
    assert g_data["summary"]["groupClinics"] == 1
    assert g_data["summary"]["branchAdoptionRate"] == 100.0
    assert g_data["summary"]["totalDoctors"] == 2
    assert g_data["summary"]["acceptedDoctors"] == 1
    assert g_data["summary"]["invitedDoctors"] == 2
    assert g_data["summary"]["portalAcceptanceRate"] == 50.0

    # Requesting out-of-scope clinic_b returns 403
    r_oos = scoped.get(
        "/api/reports/throughput",
        params={
            "startDate": seeded["yesterday"],
            "endDate": seeded["today"],
            "clinicId": seeded["clinic_b_id"],
        },
    )
    assert r_oos.status_code == 403
    assert r_oos.json()["code"] == "CLINIC_OUT_OF_SCOPE"

    # View-only role cannot download CSV exports
    for path in (
        "/api/reports/growth/export",
        "/api/reports/throughput/export",
        "/api/reports/efficiency/export",
        "/api/reports/specialization/export",
    ):
        r_exp = scoped.get(path)
        assert r_exp.status_code == 403


def test_superadmin_reports_and_csv_exports(setup_superadmin_and_data):
    seeded = setup_superadmin_and_data
    sa = _login_client(SUPERADMIN_EMAIL)
    params = {
        "startDate": seeded["yesterday"],
        "endDate": seeded["today"],
        "clinicId": seeded["clinic_a_id"],
    }

    # 1. Throughput report for clinic A
    r_tp = sa.get("/api/reports/throughput", params={**params, "granularity": "daily"})
    assert r_tp.status_code == 200
    tp = r_tp.json()
    assert tp["summary"]["totalTokens"] == 2
    assert tp["summary"]["completedTokens"] == 1
    assert tp["summary"]["cancelledTokens"] == 1
    assert tp["summary"]["completionRate"] == 50.0
    assert tp["summary"]["cancellationRate"] == 50.0
    channel_map = {c["source"]: c["count"] for c in tp["channelMix"]}
    assert channel_map["qr_guest"] == 1
    assert channel_map["walk_in"] == 1

    # Filter by bookingSource=qr_guest
    r_tp_qr = sa.get("/api/reports/throughput", params={**params, "bookingSource": "qr_guest"})
    assert r_tp_qr.status_code == 200
    assert r_tp_qr.json()["summary"]["totalTokens"] == 1

    # 2. Efficiency report for clinic A
    r_eff = sa.get("/api/reports/efficiency", params=params)
    assert r_eff.status_code == 200
    eff = r_eff.json()
    assert eff["summary"]["avgWaitMinutes"] == 10.0
    assert eff["summary"]["avgActualConsultMinutes"] == 20.0
    assert eff["summary"]["avgConfiguredConsultMinutes"] == 15.0
    assert eff["summary"]["durationVarianceMinutes"] == 5.0
    assert eff["summary"]["lateArrivalsCount"] == 1
    assert eff["summary"]["overbookingsCount"] == 1
    assert eff["summary"]["pausedSessionsCount"] == 1
    assert len(eff["disruptedSessions"]) == 1

    # 3. Specialization report for clinic A
    r_spec = sa.get("/api/reports/specialization", params=params)
    assert r_spec.status_code == 200
    spec = r_spec.json()
    assert spec["summary"]["totalBookings"] == 2
    assert spec["summary"]["totalSlotCapacity"] == 8
    # 1 non-cancelled booking out of 8 capacity = 12.5%
    assert spec["summary"]["overallUtilizationRate"] == 12.5
    assert spec["summary"]["topSpecialization"] == "Cardiology"
    assert len(spec["peakDaysOfWeek"]) == 7
    assert len(spec["busiestSlotWindows"]) == 1

    # 4. CSV exports for all four reports
    for path, extra in (
        ("/api/reports/growth/export", {}),
        ("/api/reports/throughput/export", {}),
        ("/api/reports/efficiency/export", {"table": "clinics"}),
        ("/api/reports/efficiency/export", {"table": "sessions"}),
        ("/api/reports/specialization/export", {"table": "specializations"}),
        ("/api/reports/specialization/export", {"table": "slot_windows"}),
    ):
        r_csv = sa.get(path, params={**params, **extra})
        assert r_csv.status_code == 200
        assert r_csv.headers["content-type"].startswith("text/csv")
        assert "attachment; filename=" in r_csv.headers["content-disposition"]
        assert "Alpha Report Group Clinic" in r_csv.text or "Cardiology" in r_csv.text or "9:00 AM" in r_csv.text


def test_date_range_validation(setup_superadmin_and_data):
    seeded = setup_superadmin_and_data
    sa = _login_client(SUPERADMIN_EMAIL)
    r_bad = sa.get(
        "/api/reports/growth",
        params={"startDate": seeded["today"], "endDate": seeded["yesterday"]},
    )
    assert r_bad.status_code == 400
    assert r_bad.json()["code"] == "INVALID_DATE_RANGE"

    r_long = sa.get(
        "/api/reports/growth",
        params={"startDate": "2024-01-01", "endDate": "2026-01-01"},
    )
    assert r_long.status_code == 400
    assert r_long.json()["code"] == "DATE_RANGE_TOO_LONG"
