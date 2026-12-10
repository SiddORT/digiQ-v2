"""End-to-end backend tests for clinic-scoped patient lookup by mobile number
in both the Clinic Portal and Super Admin live queue endpoints.

Covers:
1. Exact phone normalization (10-digit, leading 0, 91 prefix, +91 with spaces/dashes)
   and rejection of partial/invalid numbers with 400 INVALID_PHONE.
2. Most recent booking details take priority; missing fields are filled from
   earlier bookings at the same clinic, and remaining gaps are enriched from a
   matching PatientAccount by exact normalized phone.
3. Accurate visitCount and lastVisitDate returned for returning patients.
4. Strict clinic scoping: another clinic's bookings and PatientAccounts with no
   prior booking in this clinic are never exposed (found=False).
5. Strict branch scoping: branch-scoped clinic logins only match prior bookings
   at their own branch, while clinic-wide HQ logins and Super Admins match
   across all branches of the clinic.
6. Unauthenticated requests are rejected with 401.
"""

import secrets
import sys
from datetime import datetime, timedelta, timezone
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
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    PatientAccount,
    QueueBooking,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services.patient_booking_service import today_ist  # noqa: E402

TEST_PHONE_PREFIX = "+9199974"
STRONG_PW = "PatientLookup#2026!"
SUPERADMIN_TEST_PASSWORD = f"DigiQ#Lookup!{secrets.token_hex(6)}A9"


def _cleanup() -> None:
    with SessionLocal() as db:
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


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin():
    with SessionLocal() as db:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None

    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()
    yield
    if original_hash is not None:
        with SessionLocal() as db:
            admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
            if admin is not None:
                admin.password_hash = original_hash
                db.commit()
    login_rate_limiter.reset()


@pytest.fixture(autouse=True)
def clean_state():
    portal_router.clinic_login_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    portal_router.clinic_login_rate_limiter.reset()


def _clinic_login(client: TestClient, identifier: str) -> None:
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": identifier, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text


def _admin_login(client: TestClient) -> None:
    res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": SUPERADMIN_TEST_PASSWORD},
    )
    assert res.status_code == 200, res.text


def _seed_fixture():
    today = today_ist()
    earlier = today - timedelta(days=5)
    oldest = today - timedelta(days=12)
    now = datetime.now(timezone.utc)

    with SessionLocal() as db:
        # Group clinic with 2 branches
        group_clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email="lookup-group@test.digiq.in",
            clinic_name="Lookup Group Clinic",
            slug="lookup-group-clinic-test",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(group_clinic)
        db.flush()

        branch_a = ClinicBranch(
            clinic_id=group_clinic.id,
            branch_name="North Branch",
            branch_code="NRTH",
            login_id="lookup_north_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="North Ave",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            clinic_id=group_clinic.id,
            branch_name="South Branch",
            branch_code="STH",
            login_id="lookup_south_branch",
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
            pincode="560002",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="South Ave",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.flush()

        doc_group = ClinicDoctor(
            clinic_id=group_clinic.id,
            full_name="Dr. Meera Nair",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doc_group)
        db.flush()

        # Second isolated clinic
        other_clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email="lookup-other@test.digiq.in",
            clinic_name="Other Isolated Clinic",
            slug="lookup-other-clinic-test",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(other_clinic)
        db.flush()

        doc_other = ClinicDoctor(
            clinic_id=other_clinic.id,
            full_name="Dr. Vikram Rao",
            specialization="Dermatology",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doc_other)
        db.flush()

        # Patient 1: Visited Branch A twice (older has gender & old name, newer has updated name & age,
        # email comes from PatientAccount enrichment).
        p1_phone = f"{TEST_PHONE_PREFIX}10001"
        p1_account = PatientAccount(
            phone=p1_phone,
            full_name="Account Fallback Name",
            email="ramesh.account@example.com",
            age=39,
            gender="Male",
            status="active",
        )
        db.add(p1_account)
        db.flush()

        b1_old = QueueBooking(
            clinic_id=group_clinic.id,
            branch_id=branch_a.id,
            doctor_id=doc_group.id,
            patient_id=p1_account.id,
            booking_date=oldest,
            slot_start_time="09:00",
            slot_end_time="11:00",
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="walk_in",
            patient_name="Ramesh Old",
            patient_phone=p1_phone,
            patient_email=None,
            patient_age=41,
            patient_gender="Male",
            tentative_time="09:00",
            recommended_arrival_time="08:50",
            status="completed",
            created_at=now - timedelta(days=12),
        )
        b1_new = QueueBooking(
            clinic_id=group_clinic.id,
            branch_id=branch_a.id,
            doctor_id=doc_group.id,
            patient_id=None,
            booking_date=earlier,
            slot_start_time="10:00",
            slot_end_time="12:00",
            token_number=2,
            token_code="T-002",
            queue_position=1,
            booking_source="phone",
            patient_name="Ramesh Kulkarni",
            patient_phone=p1_phone,
            patient_email=None,
            patient_age=42,
            patient_gender=None,
            tentative_time="10:00",
            recommended_arrival_time="09:50",
            status="completed",
            created_at=now - timedelta(days=5),
        )

        # Patient 2: Visited ONLY Branch B (no PatientAccount)
        p2_phone = f"{TEST_PHONE_PREFIX}10002"
        b2 = QueueBooking(
            clinic_id=group_clinic.id,
            branch_id=branch_b.id,
            doctor_id=doc_group.id,
            booking_date=today,
            slot_start_time="14:00",
            slot_end_time="16:00",
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="walk_in",
            patient_name="Priya Menon",
            patient_phone=p2_phone,
            patient_email="priya.menon@example.com",
            patient_age=29,
            patient_gender="Female",
            tentative_time="14:00",
            recommended_arrival_time="13:50",
            status="booked",
            created_at=now - timedelta(hours=1),
        )

        # Patient 3: Has a PatientAccount ONLY (no booking at group_clinic),
        # and a booking at other_clinic. Must NOT leak to group_clinic!
        p3_phone = f"{TEST_PHONE_PREFIX}10003"
        p3_account = PatientAccount(
            phone=p3_phone,
            full_name="Other Clinic Patient",
            email="other.clinic@example.com",
            age=55,
            gender="Other",
            status="active",
        )
        db.add(p3_account)
        db.flush()

        b3_other = QueueBooking(
            clinic_id=other_clinic.id,
            branch_id=None,
            doctor_id=doc_other.id,
            patient_id=p3_account.id,
            booking_date=earlier,
            slot_start_time="09:00",
            slot_end_time="11:00",
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="walk_in",
            patient_name="Other Clinic Patient",
            patient_phone=p3_phone,
            patient_email="other.clinic@example.com",
            patient_age=55,
            patient_gender="Other",
            tentative_time="09:00",
            recommended_arrival_time="08:50",
            status="completed",
            created_at=now - timedelta(days=5),
        )

        db.add_all([b1_old, b1_new, b2, b3_other])
        db.commit()

        return {
            "group_clinic_id": str(group_clinic.id),
            "group_clinic_email": group_clinic.email,
            "other_clinic_id": str(other_clinic.id),
            "other_clinic_email": other_clinic.email,
            "branch_a_login": branch_a.login_id,
            "branch_b_login": branch_b.login_id,
            "p1_phone": p1_phone,
            "p2_phone": p2_phone,
            "p3_phone": p3_phone,
            "unmatched_phone": f"{TEST_PHONE_PREFIX}19999",
            "p1_last_visit": earlier.isoformat(),
            "p2_last_visit": today.isoformat(),
        }


def test_patient_lookup_normalization_enrichment_and_scoping():
    seeded = _seed_fixture()

    # 1. Unauthenticated requests are rejected
    anon = TestClient(app)
    r_unauth_clinic = anon.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["p1_phone"]},
    )
    assert r_unauth_clinic.status_code == 401

    r_unauth_admin = anon.get(
        f"/api/clinics/{seeded['group_clinic_id']}/queue/patient-lookup",
        params={"phone": seeded["p1_phone"]},
    )
    assert r_unauth_admin.status_code == 401

    # 2. Clinic HQ login: normalization variants + enrichment + visit count
    hq_client = TestClient(app)
    _clinic_login(hq_client, seeded["group_clinic_email"])

    local_10 = seeded["p1_phone"][-10:]
    variants = [
        local_10,
        f"0{local_10}",
        f"91{local_10}",
        f"+91 {local_10[:5]}-{local_10[5:]}",
    ]
    for phone_variant in variants:
        res = hq_client.get(
            "/api/clinic-portal/queue/patient-lookup",
            params={"phone": phone_variant},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["found"] is True
        assert body["phone"] == seeded["p1_phone"]
        patient = body["patient"]
        assert patient["fullName"] == "Ramesh Kulkarni"  # newest booking wins
        assert patient["age"] == 42  # newest booking wins
        assert patient["gender"] == "Male"  # filled from earlier booking
        assert patient["email"] == "ramesh.account@example.com"  # enriched from PatientAccount
        assert patient["visitCount"] == 2
        assert patient["lastVisitDate"] == seeded["p1_last_visit"]

    # Partial / invalid mobile numbers return 400 INVALID_PHONE
    for bad_phone in ["99974", "1234567890", "abcdefghij"]:
        bad_res = hq_client.get(
            "/api/clinic-portal/queue/patient-lookup",
            params={"phone": bad_phone},
        )
        assert bad_res.status_code == 400, bad_res.text
        assert bad_res.json()["code"] == "INVALID_PHONE"

    # HQ login sees Branch B patient too
    res_p2 = hq_client.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["p2_phone"]},
    )
    assert res_p2.status_code == 200
    assert res_p2.json()["found"] is True
    assert res_p2.json()["patient"]["fullName"] == "Priya Menon"
    assert res_p2.json()["patient"]["visitCount"] == 1
    assert res_p2.json()["patient"]["lastVisitDate"] == seeded["p2_last_visit"]

    # Clinic isolation: patient who only visited other_clinic (even with PatientAccount) is NOT returned
    res_p3 = hq_client.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["p3_phone"]},
    )
    assert res_p3.status_code == 200
    assert res_p3.json() == {
        "found": False,
        "phone": seeded["p3_phone"],
        "patient": None,
    }

    # Unmatched valid number returns found=False
    res_unmatched = hq_client.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["unmatched_phone"]},
    )
    assert res_unmatched.status_code == 200
    assert res_unmatched.json() == {
        "found": False,
        "phone": seeded["unmatched_phone"],
        "patient": None,
    }

    # 3. Branch-scoped login: Branch A sees p1, CANNOT see p2 (Branch B only)
    branch_a_client = TestClient(app)
    _clinic_login(branch_a_client, seeded["branch_a_login"])

    res_ba_p1 = branch_a_client.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["p1_phone"]},
    )
    assert res_ba_p1.status_code == 200
    assert res_ba_p1.json()["found"] is True
    assert res_ba_p1.json()["patient"]["fullName"] == "Ramesh Kulkarni"

    res_ba_p2 = branch_a_client.get(
        "/api/clinic-portal/queue/patient-lookup",
        params={"phone": seeded["p2_phone"]},
    )
    assert res_ba_p2.status_code == 200
    assert res_ba_p2.json()["found"] is False
    assert res_ba_p2.json()["patient"] is None

    # 4. Super Admin endpoint matches Clinic HQ behavior and enforces clinic scoping
    admin_client = TestClient(app)
    _admin_login(admin_client)

    res_admin_p1 = admin_client.get(
        f"/api/clinics/{seeded['group_clinic_id']}/queue/patient-lookup",
        params={"phone": seeded["p1_phone"][-10:]},
    )
    assert res_admin_p1.status_code == 200, res_admin_p1.text
    admin_body = res_admin_p1.json()
    assert admin_body["found"] is True
    assert admin_body["patient"]["fullName"] == "Ramesh Kulkarni"
    assert admin_body["patient"]["email"] == "ramesh.account@example.com"
    assert admin_body["patient"]["visitCount"] == 2

    res_admin_p3_in_group = admin_client.get(
        f"/api/clinics/{seeded['group_clinic_id']}/queue/patient-lookup",
        params={"phone": seeded["p3_phone"]},
    )
    assert res_admin_p3_in_group.status_code == 200
    assert res_admin_p3_in_group.json()["found"] is False

    res_admin_p3_in_other = admin_client.get(
        f"/api/clinics/{seeded['other_clinic_id']}/queue/patient-lookup",
        params={"phone": seeded["p3_phone"]},
    )
    assert res_admin_p3_in_other.status_code == 200
    assert res_admin_p3_in_other.json()["found"] is True
    assert res_admin_p3_in_other.json()["patient"]["fullName"] == "Other Clinic Patient"
