"""
End-to-end backend tests for Clinic Portal Patient Records:
- Listing paginated, searchable patients for individual clinics, group clinics, and branch logins
- Group clinic filtering by branch and doctor
- Strict branch-session isolation (branch logins only see patients who visited their branch)
- Strict cross-clinic isolation (cannot inspect another clinic's patient accounts)
- Patient detail endpoint returns profile summary & full appointment history without admin-only session metadata
- CSV export of filtered patient records without admin-only Last Login column
"""

import csv
import io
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
    ClinicRegistration,
    PatientAccount,
    PatientSession,
    QueueBooking,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services.patient_booking_service import today_ist  # noqa: E402

TEST_PHONE_PREFIX = "+9199987"
STRONG_PW = "ClinicPatients#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(PatientAccount).where(
                PatientAccount.phone.like(f"{TEST_PHONE_PREFIX}%")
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


def _seed_clinics_and_patients():
    today = today_ist()
    yesterday = today - timedelta(days=1)
    now = datetime.now(timezone.utc)

    db = SessionLocal()
    try:
        # 1. Group clinic with 2 branches and 2 doctors
        group_clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email="patients-group@test.digiq.in",
            clinic_name="Apex Care Group",
            slug="apex-care-patients-test",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(group_clinic)
        db.flush()

        b1 = ClinicBranch(
            clinic_id=group_clinic.id,
            branch_name="Koramangala Branch",
            branch_code="KRM",
            login_id="apex_krm_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560034",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="80 Feet Road",
            is_primary=True,
            status="active",
        )
        b2 = ClinicBranch(
            clinic_id=group_clinic.id,
            branch_name="Jayanagar Branch",
            branch_code="JYN",
            login_id="apex_jyn_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560041",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="4th Block Main Road",
            is_primary=False,
            status="active",
        )
        db.add_all([b1, b2])
        db.flush()

        doc1 = ClinicDoctor(
            clinic_id=group_clinic.id,
            branch_id=b1.id,
            full_name="Ananya Rao",
            specialization="Cardiology",
            status="active",
        )
        doc2 = ClinicDoctor(
            clinic_id=group_clinic.id,
            branch_id=b2.id,
            full_name="Vikram Mehta",
            specialization="Orthopedics",
            status="active",
        )
        db.add_all([doc1, doc2])
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(
                    doctor_id=doc1.id, branch_id=b1.id, status="active"
                ),
                ClinicDoctorBranchMapping(
                    doctor_id=doc2.id, branch_id=b2.id, status="active"
                ),
            ]
        )

        # 2. Second unrelated individual clinic
        other_clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email="patients-other@test.digiq.in",
            clinic_name="Solo Health Clinic",
            slug="solo-health-patients-test",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(other_clinic)
        db.flush()

        other_doc = ClinicDoctor(
            clinic_id=other_clinic.id,
            full_name="Neha Kapoor",
            specialization="General Medicine",
            status="active",
        )
        db.add(other_doc)
        db.flush()

        # 3. Patient accounts (one with active session metadata that must NOT leak)
        reg_patient = PatientAccount(
            phone=f"{TEST_PHONE_PREFIX}10001",
            full_name="Aarav Sharma",
            email="aarav@test.digiq.in",
            age=34,
            gender="male",
            status="active",
            last_login_at=now - timedelta(hours=2),
        )
        other_clinic_patient = PatientAccount(
            phone=f"{TEST_PHONE_PREFIX}10002",
            full_name="Meera Nair",
            email="meera@test.digiq.in",
            age=29,
            gender="female",
            status="active",
            last_login_at=now - timedelta(hours=1),
        )
        db.add_all([reg_patient, other_clinic_patient])
        db.flush()

        db.add(
            PatientSession(
                patient_id=reg_patient.id,
                token_hash="hash-test-patient-session-001",
                csrf_token="csrf-test-001",
                device_name="iPhone 15",
                browser="Safari",
                operating_system="iOS",
                ip_address="203.0.113.42",
                expires_at=now + timedelta(days=7),
            )
        )

        # Bookings at group clinic:
        # - Aarav (registered) visited Branch 1 (doc1) twice (1 completed, 1 booked)
        # - Priya (guest) visited Branch 2 (doc2) once (completed)
        # - Meera (registered) visited ONLY other_clinic (other_doc)
        guest_phone = f"{TEST_PHONE_PREFIX}20001"
        db.add_all(
            [
                QueueBooking(
                    clinic_id=group_clinic.id,
                    branch_id=b1.id,
                    doctor_id=doc1.id,
                    patient_id=reg_patient.id,
                    booking_date=yesterday,
                    slot_start_time="09:00",
                    slot_end_time="12:00",
                    slot_label="Morning OPD",
                    token_number=1,
                    token_code="KRM-AR-001",
                    queue_position=1,
                    tentative_time="09:00",
                    recommended_arrival_time="08:50",
                    patient_name="Aarav Sharma",
                    patient_phone=reg_patient.phone,
                    patient_age=34,
                    patient_gender="male",
                    booking_source="qr_patient",
                    status="completed",
                    created_at=now - timedelta(days=1),
                    completed_at=now - timedelta(days=1, minutes=-20),
                ),
                QueueBooking(
                    clinic_id=group_clinic.id,
                    branch_id=b1.id,
                    doctor_id=doc1.id,
                    patient_id=reg_patient.id,
                    booking_date=today,
                    slot_start_time="09:00",
                    slot_end_time="12:00",
                    slot_label="Morning OPD",
                    token_number=2,
                    token_code="KRM-AR-002",
                    queue_position=2,
                    tentative_time="09:15",
                    recommended_arrival_time="09:05",
                    patient_name="Aarav Sharma",
                    patient_phone=reg_patient.phone,
                    patient_age=34,
                    patient_gender="male",
                    booking_source="walk_in",
                    status="booked",
                    created_at=now - timedelta(hours=1),
                ),
                QueueBooking(
                    clinic_id=group_clinic.id,
                    branch_id=b2.id,
                    doctor_id=doc2.id,
                    patient_id=None,
                    booking_date=today,
                    slot_start_time="14:00",
                    slot_end_time="17:00",
                    slot_label="Afternoon OPD",
                    token_number=1,
                    token_code="JYN-VM-001",
                    queue_position=1,
                    tentative_time="14:00",
                    recommended_arrival_time="13:50",
                    patient_name="Priya Verma",
                    patient_phone=guest_phone,
                    patient_age=41,
                    patient_gender="female",
                    booking_source="qr_guest",
                    status="completed",
                    created_at=now - timedelta(minutes=30),
                    completed_at=now - timedelta(minutes=10),
                ),
                QueueBooking(
                    clinic_id=other_clinic.id,
                    branch_id=None,
                    doctor_id=other_doc.id,
                    patient_id=other_clinic_patient.id,
                    booking_date=today,
                    slot_start_time="10:00",
                    slot_end_time="13:00",
                    slot_label="Morning",
                    token_number=1,
                    token_code="SH-NK-001",
                    queue_position=1,
                    tentative_time="10:00",
                    recommended_arrival_time="09:50",
                    patient_name="Meera Nair",
                    patient_phone=other_clinic_patient.phone,
                    patient_age=29,
                    patient_gender="female",
                    booking_source="qr_patient",
                    status="booked",
                    created_at=now - timedelta(minutes=15),
                ),
            ]
        )
        db.commit()

        return {
            "group_email": group_clinic.email,
            "other_email": other_clinic.email,
            "b1_id": str(b1.id),
            "b2_id": str(b2.id),
            "b1_login": b1.login_id,
            "b2_login": b2.login_id,
            "doc1_id": str(doc1.id),
            "doc2_id": str(doc2.id),
            "reg_patient_id": str(reg_patient.id),
            "other_patient_id": str(other_clinic_patient.id),
            "guest_phone": guest_phone,
        }
    finally:
        db.close()


def test_group_clinic_list_search_filter_and_pagination():
    data = _seed_clinics_and_patients()
    client = TestClient(app)
    _login(client, data["group_email"])

    # List all patients across group clinic
    res = client.get("/api/clinic-portal/patients")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["total"] == 2
    assert len(body["items"]) == 2

    # Ensure admin-only lastLoginAt is NOT exposed to clinic portal
    for item in body["items"]:
        assert "lastLoginAt" not in item
        assert "recentSessions" not in item

    by_name = {item["fullName"]: item for item in body["items"]}
    assert set(by_name.keys()) == {"Aarav Sharma", "Priya Verma"}
    assert by_name["Aarav Sharma"]["hasAccount"] is True
    assert by_name["Aarav Sharma"]["totalBookings"] == 2
    assert by_name["Aarav Sharma"]["completedBookings"] == 1
    assert by_name["Aarav Sharma"]["activeBookings"] == 1
    assert by_name["Priya Verma"]["hasAccount"] is False
    assert by_name["Priya Verma"]["patientKey"].startswith("phone:")

    # Filter by branch
    res_b1 = client.get(f"/api/clinic-portal/patients?branchId={data['b1_id']}")
    assert res_b1.status_code == 200
    assert [i["fullName"] for i in res_b1.json()["items"]] == ["Aarav Sharma"]

    # Filter by doctor
    res_doc2 = client.get(f"/api/clinic-portal/patients?doctorId={data['doc2_id']}")
    assert res_doc2.status_code == 200
    assert [i["fullName"] for i in res_doc2.json()["items"]] == ["Priya Verma"]

    # Search by email / name / phone
    res_search = client.get("/api/clinic-portal/patients?search=aarav@test")
    assert res_search.status_code == 200
    assert [i["fullName"] for i in res_search.json()["items"]] == ["Aarav Sharma"]

    # Pagination
    res_page = client.get("/api/clinic-portal/patients?page=1&pageSize=1")
    assert res_page.status_code == 200
    assert res_page.json()["total"] == 2
    assert len(res_page.json()["items"]) == 1


def test_patient_detail_and_no_admin_session_metadata():
    data = _seed_clinics_and_patients()
    client = TestClient(app)
    _login(client, data["group_email"])

    res = client.get(f"/api/clinic-portal/patients/{data['reg_patient_id']}")
    assert res.status_code == 200, res.text
    detail = res.json()

    assert detail["patient"]["fullName"] == "Aarav Sharma"
    assert detail["patient"]["hasAccount"] is True
    # Session & IP metadata must never be returned to clinic portal
    assert "recentSessions" not in detail["patient"]
    assert "sessionCount" not in detail["patient"]
    assert "lastLoginAt" not in detail["patient"]
    assert "firstLoginAt" not in detail["patient"]
    assert "203.0.113.42" not in res.text

    assert detail["summary"]["totalBookings"] == 2
    assert detail["summary"]["completed"] == 1
    assert detail["summary"]["active"] == 1
    assert len(detail["appointments"]) == 2

    # Guest patient detail by phone key
    guest_key = f"phone:{data['guest_phone']}"
    res_guest = client.get(f"/api/clinic-portal/patients/{guest_key}")
    assert res_guest.status_code == 200, res_guest.text
    assert res_guest.json()["patient"]["fullName"] == "Priya Verma"
    assert res_guest.json()["patient"]["hasAccount"] is False
    assert len(res_guest.json()["appointments"]) == 1

    # Cross-clinic isolation: cannot view patient who only booked at other_clinic
    res_other = client.get(f"/api/clinic-portal/patients/{data['other_patient_id']}")
    assert res_other.status_code == 404


def test_branch_scoped_login_enforces_strict_branch_isolation():
    data = _seed_clinics_and_patients()
    client = TestClient(app)
    _login(client, data["b1_login"])

    # Branch 1 login only sees Branch 1 patients even if branchId=b2 is passed
    res = client.get(f"/api/clinic-portal/patients?branchId={data['b2_id']}")
    assert res.status_code == 200, res.text
    assert [i["fullName"] for i in res.json()["items"]] == ["Aarav Sharma"]

    # Branch 1 login can open Aarav (Branch 1 patient)
    res_ok = client.get(f"/api/clinic-portal/patients/{data['reg_patient_id']}")
    assert res_ok.status_code == 200

    # Branch 1 login CANNOT open Priya (Branch 2 patient) even with branchId=b2
    guest_key = f"phone:{data['guest_phone']}"
    res_blocked = client.get(
        f"/api/clinic-portal/patients/{guest_key}?branchId={data['b2_id']}"
    )
    assert res_blocked.status_code == 404


def test_individual_clinic_and_csv_export():
    data = _seed_clinics_and_patients()
    client = TestClient(app)
    _login(client, data["other_email"])

    res = client.get("/api/clinic-portal/patients")
    assert res.status_code == 200, res.text
    assert [i["fullName"] for i in res.json()["items"]] == ["Meera Nair"]

    # Export CSV
    csv_res = client.get("/api/clinic-portal/patients/export")
    assert csv_res.status_code == 200, csv_res.text
    assert "text/csv" in csv_res.headers["content-type"]
    assert "attachment; filename=" in csv_res.headers["content-disposition"]

    reader = list(csv.reader(io.StringIO(csv_res.text.lstrip("\ufeff"))))
    headers = reader[0]
    assert "Patient Name" in headers
    assert "Doctors Visited" in headers
    assert "Last Login (IST)" not in headers
    assert len(reader) == 2
    assert reader[1][0] == "Meera Nair"
