"""
End-to-end backend tests for DigiQ Clinic Portal:
- Clinic sign-in (mobile or email), session cookie + CSRF enforcement, logout
- Doctor CRUD (add, list, search/filter, edit, delete, cross-clinic isolation)
- Group clinic multi-branch CRUD (add, edit, primary branch switching, delete, doctor assignment)
- Individual clinic guard on branch creation
- Branded QR metadata & public clinic landing endpoint (/public/{slug})
"""

import sys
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
    ClinicRegistration,
    ClinicSession,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.security import hash_password  # noqa: E402

TEST_PHONE_PREFIX = "+9199997"
STRONG_PW = "ClinicPortal#2026!"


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


def _seed_clinic(
    *,
    phone: str,
    email: str | None,
    clinic_name: str,
    slug: str,
    clinic_type: str = "individual",
) -> ClinicRegistration:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name=clinic_name,
            slug=slug,
            clinic_type=clinic_type,
            password_hash=hash_password(STRONG_PW),
            pincode="560001" if clinic_type == "individual" else None,
            country="India" if clinic_type == "individual" else None,
            state="Karnataka" if clinic_type == "individual" else None,
            city="Bengaluru" if clinic_type == "individual" else None,
            address_line_1="12 MG Road" if clinic_type == "individual" else None,
            status="active",
        )
        db.add(clinic)
        db.commit()
        db.refresh(clinic)
        return clinic
    finally:
        db.close()


def _login(client: TestClient, identifier: str) -> str:
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": identifier, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    csrf = res.json()["csrfToken"]
    assert csrf
    return csrf


def test_clinic_login_me_and_logout():
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00001",
        email="alpha@test-portal.digiq.in",
        clinic_name="Alpha Health Clinic",
        slug="alpha-health-clinic-test",
        clinic_type="individual",
    )
    client = TestClient(app)

    # Unauthenticated /me returns 401
    assert client.get("/api/clinic-portal/auth/me").status_code == 401

    # Wrong password returns 401
    bad = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": "alpha@test-portal.digiq.in", "password": "WrongPassword!1"},
    )
    assert bad.status_code == 401

    # Sign in with mobile number
    csrf = _login(client, f"{TEST_PHONE_PREFIX}00001")

    me = client.get("/api/clinic-portal/auth/me")
    assert me.status_code == 200
    data = me.json()
    assert data["clinic"]["slug"] == "alpha-health-clinic-test"
    assert data["shareUrl"].endswith("/c/alpha-health-clinic-test")
    assert data["stats"]["doctorCount"] == 0

    # Logout without CSRF fails with 403
    assert client.post("/api/clinic-portal/auth/logout").status_code == 403

    # Logout with CSRF succeeds
    out = client.post("/api/clinic-portal/auth/logout", headers={"X-CSRF-Token": csrf})
    assert out.status_code == 200
    assert client.get("/api/clinic-portal/auth/me").status_code == 401


def test_individual_clinic_doctor_crud_and_branch_guard():
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00002",
        email="solo@test-portal.digiq.in",
        clinic_name="Solo Care Clinic",
        slug="solo-care-clinic-test",
        clinic_type="individual",
    )
    client = TestClient(app)
    csrf = _login(client, "solo@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    # Individual clinic cannot create branches
    branch_res = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Main",
            "pincode": "560001",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "12 MG Road",
        },
    )
    assert branch_res.status_code == 403

    # Add doctor
    create_res = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Meera Nair",
            "specialization": "Cardiology",
            "qualification": "MBBS, MD, DM",
            "registrationNumber": "KMC-45120",
            "phone": "9876543210",
            "email": "meera@solocare.in",
            "experienceYears": 11,
            "consultationFee": 700,
            "avgConsultationMinutes": 20,
            "bio": "Senior interventional cardiologist.",
            "status": "active",
        },
    )
    assert create_res.status_code == 201, create_res.text
    doc = create_res.json()["doctor"]
    assert doc["fullName"] == "Dr. Meera Nair"
    assert doc["phone"] == "+919876543210"
    doc_id = doc["id"]

    # List & search doctors
    list_res = client.get("/api/clinic-portal/doctors?search=Cardiology")
    assert list_res.status_code == 200
    assert list_res.json()["totalCount"] == 1
    assert len(list_res.json()["doctors"]) == 1

    # Edit doctor
    edit_res = client.put(
        f"/api/clinic-portal/doctors/{doc_id}",
        headers=headers,
        json={
            "fullName": "Dr. Meera S. Nair",
            "specialization": "Interventional Cardiology",
            "qualification": "MBBS, MD, DM",
            "consultationFee": 850,
            "avgConsultationMinutes": 25,
            "status": "active",
        },
    )
    assert edit_res.status_code == 200, edit_res.text
    assert edit_res.json()["doctor"]["fullName"] == "Dr. Meera S. Nair"
    assert edit_res.json()["doctor"]["consultationFee"] == 850

    # QR metadata & public page
    qr_res = client.get("/api/clinic-portal/qr")
    assert qr_res.status_code == 200
    assert qr_res.json()["slug"] == "solo-care-clinic-test"
    assert qr_res.json()["activeDoctorCount"] == 1

    pub_res = client.get("/api/clinic-portal/public/solo-care-clinic-test")
    assert pub_res.status_code == 200
    assert pub_res.json()["clinic"]["clinicName"] == "Solo Care Clinic"
    assert len(pub_res.json()["doctors"]) == 1

    # Hard delete doctor is blocked to preserve historical schedules and bookings
    del_res = client.delete(f"/api/clinic-portal/doctors/{doc_id}", headers=headers)
    assert del_res.status_code == 405
    assert del_res.json()["code"] == "DOCTOR_DELETE_DISABLED"
    assert client.get("/api/clinic-portal/doctors").json()["totalCount"] == 1

    # Mark doctor inactive via dedicated status endpoint
    deactivate_res = client.patch(
        f"/api/clinic-portal/doctors/{doc_id}/status",
        headers=headers,
        json={"status": "inactive"},
    )
    assert deactivate_res.status_code == 200, deactivate_res.text
    assert deactivate_res.json()["doctor"]["status"] == "inactive"
    assert client.get("/api/clinic-portal/doctors").json()["totalCount"] == 1
    assert client.get("/api/clinic-portal/qr").json()["activeDoctorCount"] == 0
    assert len(client.get("/api/clinic-portal/public/solo-care-clinic-test").json()["doctors"]) == 0

    # Reactivate doctor
    reactivate_res = client.patch(
        f"/api/clinic-portal/doctors/{doc_id}/status",
        headers=headers,
        json={"status": "active"},
    )
    assert reactivate_res.status_code == 200, reactivate_res.text
    assert reactivate_res.json()["doctor"]["status"] == "active"
    assert client.get("/api/clinic-portal/qr").json()["activeDoctorCount"] == 1


def test_group_clinic_branches_doctors_and_isolation():
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00003",
        email="group@test-portal.digiq.in",
        clinic_name="Metro Diagnostics Group",
        slug="metro-diagnostics-group-test",
        clinic_type="group",
    )
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00004",
        email="other@test-portal.digiq.in",
        clinic_name="Other Clinic",
        slug="other-clinic-test",
        clinic_type="individual",
    )

    client_a = TestClient(app)
    csrf_a = _login(client_a, "group@test-portal.digiq.in")
    headers_a = {"X-CSRF-Token": csrf_a}

    # Add first branch (automatically primary)
    b1_res = client_a.post(
        "/api/clinic-portal/branches",
        headers=headers_a,
        json={
            "branchName": "Indiranagar Flagship",
            "branchCode": "BLR-IND",
            "phone": "9880011223",
            "pincode": "560038",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "100 Feet Road, Indiranagar",
            "isPrimary": False,
            "status": "active",
        },
    )
    assert b1_res.status_code == 201, b1_res.text
    b1 = b1_res.json()["branch"]
    assert b1["isPrimary"] is True

    # Add second branch as primary -> demotes first branch
    b2_res = client_a.post(
        "/api/clinic-portal/branches",
        headers=headers_a,
        json={
            "branchName": "Koramangala Wing",
            "branchCode": "BLR-KRM",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road, Koramangala",
            "isPrimary": True,
            "status": "active",
        },
    )
    assert b2_res.status_code == 201, b2_res.text
    b2 = b2_res.json()["branch"]
    assert b2["isPrimary"] is True

    # Assign a doctor to branch 2
    d_res = client_a.post(
        "/api/clinic-portal/doctors",
        headers=headers_a,
        json={
            "fullName": "Dr. Arjun Rao",
            "specialization": "Orthopedics",
            "branchId": b2["id"],
            "consultationFee": 600,
            "status": "active",
        },
    )
    assert d_res.status_code == 201, d_res.text
    doc = d_res.json()["doctor"]
    assert doc["branchId"] == b2["id"]
    assert doc["branchName"] == "Koramangala Wing"

    # Branch-specific QR URL
    qr_b2 = client_a.get(f"/api/clinic-portal/qr?branchId={b2['id']}")
    assert qr_b2.status_code == 200
    assert f"?branch={b2['id']}" in qr_b2.json()["shareUrl"]
    assert qr_b2.json()["activeDoctorCount"] == 1

    # Public page filtered by branch
    pub_b2 = client_a.get(f"/api/clinic-portal/public/metro-diagnostics-group-test?branch={b2['id']}")
    assert pub_b2.status_code == 200
    assert len(pub_b2.json()["branches"]) == 2
    assert len(pub_b2.json()["doctors"]) == 1

    # Cross-clinic isolation: Clinic B cannot edit Clinic A's doctor
    client_b = TestClient(app)
    csrf_b = _login(client_b, "other@test-portal.digiq.in")
    cross = client_b.put(
        f"/api/clinic-portal/doctors/{doc['id']}",
        headers={"X-CSRF-Token": csrf_b},
        json={"fullName": "Hacked", "specialization": "General"},
    )
    assert cross.status_code == 404

    # Delete primary branch b2 -> b1 becomes primary and doctor's branch_id becomes null
    del_b2 = client_a.delete(f"/api/clinic-portal/branches/{b2['id']}", headers=headers_a)
    assert del_b2.status_code == 200
    branches_after = client_a.get("/api/clinic-portal/branches").json()["branches"]
    assert len(branches_after) == 1
    assert branches_after[0]["id"] == b1["id"]
    assert branches_after[0]["isPrimary"] is True
