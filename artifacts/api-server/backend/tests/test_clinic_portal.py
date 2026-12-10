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
from app.security import clinic_login_rate_limiter as security_clinic_login_rate_limiter, hash_password  # noqa: E402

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
    security_clinic_login_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    portal_router.clinic_login_rate_limiter.reset()
    security_clinic_login_rate_limiter.reset()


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
    assert doc["salutation"] == "Dr."
    assert doc["fullName"] == "Meera Nair"
    assert doc["displayName"] == "Dr. Meera Nair"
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
    assert edit_res.json()["doctor"]["salutation"] == "Dr."
    assert edit_res.json()["doctor"]["fullName"] == "Meera S. Nair"
    assert edit_res.json()["doctor"]["displayName"] == "Dr. Meera S. Nair"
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


def test_doctor_unavailability_bulk_delete_by_ids_and_public_qr_update():
    from datetime import timedelta

    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00020",
        email="unavail-bulk@test-portal.digiq.in",
        clinic_name="Bulk Unavail Clinic",
        slug="bulk-unavail-clinic-test",
        clinic_type="individual",
    )
    client = TestClient(app)
    csrf = _login(client, "unavail-bulk@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    # Create a doctor with daily slots so public QR shows upcoming days
    d_res = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Meera Nair",
            "specialization": "Dermatology",
            "status": "active",
            "clinicDays": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
            "slots": [
                {"dayOfWeek": d, "startTime": "09:00", "endTime": "12:00", "label": "Morning"}
                for d in ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
            ],
        },
    )
    assert d_res.status_code == 201, d_res.text
    doctor_id = d_res.json()["doctor"]["id"]

    today = portal_router._today_local()
    range_start = today + timedelta(days=1)
    range_end = today + timedelta(days=4)
    extra_day = today + timedelta(days=7)

    # Mark a 4-day consecutive full-day leave + 1 separate day
    r1 = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities",
        headers=headers,
        json={
            "date": range_start.isoformat(),
            "endDate": range_end.isoformat(),
            "isFullDay": True,
            "reason": "Annual conference",
        },
    )
    assert r1.status_code == 201, r1.text
    created_range = r1.json()["created"]
    assert len(created_range) == 4
    range_ids = [e["id"] for e in created_range]

    r2 = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities",
        headers=headers,
        json={
            "date": extra_day.isoformat(),
            "isFullDay": True,
            "reason": "Hospital rounds",
        },
    )
    assert r2.status_code == 201, r2.text
    extra_id = r2.json()["created"][0]["id"]

    # Public QR page reflects all 4 range days as full-day unavailable
    pub_before = client.get(
        f"/api/clinic-portal/public/bulk-unavail-clinic-test/doctors/{doctor_id}"
    )
    assert pub_before.status_code == 200, pub_before.text
    days_before = {d["date"]: d for d in pub_before.json()["upcomingDays"]}
    for offset in range(1, 5):
        iso = (today + timedelta(days=offset)).isoformat()
        assert days_before[iso]["isFullDayUnavailable"] is True
        assert all(s["isUnavailable"] for s in days_before[iso]["slots"])

    # Empty bulk-delete payload returns 400
    bad_empty = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities/bulk-delete",
        headers=headers,
        json={},
    )
    assert bad_empty.status_code == 400

    # Bulk-delete the 4-day range by IDs in one request
    bulk_res = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities/bulk-delete",
        headers=headers,
        json={"ids": range_ids},
    )
    assert bulk_res.status_code == 200, bulk_res.text
    bulk_body = bulk_res.json()
    assert bulk_body["deleted"] is True
    assert bulk_body["deletedCount"] == 4
    assert set(bulk_body["deletedIds"]) == set(range_ids)

    # Extra single day outside the range remains intact
    remaining = bulk_body["doctor"]["upcomingUnavailabilities"]
    assert len(remaining) == 1
    assert remaining[0]["id"] == extra_id

    # Public QR page immediately reflects restored availability for the 4 cleared days
    pub_after = client.get(
        f"/api/clinic-portal/public/bulk-unavail-clinic-test/doctors/{doctor_id}"
    )
    assert pub_after.status_code == 200, pub_after.text
    days_after = {d["date"]: d for d in pub_after.json()["upcomingDays"]}
    for offset in range(1, 5):
        iso = (today + timedelta(days=offset)).isoformat()
        assert days_after[iso]["isFullDayUnavailable"] is False
        assert all(not s["isUnavailable"] for s in days_after[iso]["slots"])
    assert days_after[extra_day.isoformat()]["isFullDayUnavailable"] is True


def test_doctor_unavailability_bulk_delete_by_date_range_and_branch_isolation():
    from datetime import timedelta

    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00021",
        email="group-unavail@test-portal.digiq.in",
        clinic_name="Group Unavail Clinic",
        slug="group-unavail-clinic-test",
        clinic_type="group",
    )
    client = TestClient(app)
    csrf = _login(client, "group-unavail@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    # Create 2 branches
    b1 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "North Branch",
            "pincode": "560001",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "1 North St",
            "isPrimary": True,
            "status": "active",
        },
    ).json()["branch"]
    b2 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "South Branch",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "2 South St",
            "isPrimary": False,
            "status": "active",
        },
    ).json()["branch"]

    # Map one doctor to both branches
    d_res = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Vikram Patel",
            "specialization": "Cardiology",
            "status": "active",
            "branchMappings": [
                {
                    "branchId": b1["id"],
                    "status": "active",
                    "slots": [{"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00"}],
                },
                {
                    "branchId": b2["id"],
                    "status": "active",
                    "slots": [{"dayOfWeek": "Mon", "startTime": "14:00", "endTime": "17:00"}],
                },
            ],
        },
    )
    assert d_res.status_code == 201, d_res.text
    doctor_id = d_res.json()["doctor"]["id"]

    today = portal_router._today_local()
    start_iso = (today + timedelta(days=2)).isoformat()
    end_iso = (today + timedelta(days=4)).isoformat()

    # Mark same 3-day range unavailable at both branches
    for branch in (b1, b2):
        res = client.post(
            f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities",
            headers=headers,
            json={
                "date": start_iso,
                "endDate": end_iso,
                "isFullDay": True,
                "branchId": branch["id"],
                "reason": "Leave",
            },
        )
        assert res.status_code == 201, res.text

    # Invalid date range (endDate < startDate) returns 400
    bad_range = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities/bulk-delete",
        headers=headers,
        json={"startDate": end_iso, "endDate": start_iso, "branchId": b1["id"]},
    )
    assert bad_range.status_code == 400

    # Bulk-delete by date range for b1 only
    del_b1 = client.post(
        f"/api/clinic-portal/doctors/{doctor_id}/unavailabilities/bulk-delete",
        headers=headers,
        json={"startDate": start_iso, "endDate": end_iso, "branchId": b1["id"]},
    )
    assert del_b1.status_code == 200, del_b1.text
    assert del_b1.json()["deletedCount"] == 3

    # Verify b1 has 0 unavailabilities, while b2 still has all 3
    mappings = {m["branchId"]: m for m in del_b1.json()["doctor"]["branchMappings"]}
    assert len(mappings[b1["id"]]["upcomingUnavailabilities"]) == 0
    assert len(mappings[b2["id"]]["upcomingUnavailabilities"]) == 3


def test_branch_code_and_token_prefix_autogeneration_collisions_and_validation():
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00022",
        email="branch-codes@test-portal.digiq.in",
        clinic_name="Apex Group Clinics",
        slug="apex-group-clinics-test",
        clinic_type="group",
    )
    client = TestClient(app)
    csrf = _login(client, "branch-codes@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    # 1. Auto-generate both branchCode and tokenPrefix when omitted/blank
    b1_res = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Indiranagar Branch",
            "branchCode": "",
            "tokenPrefix": "   ",
            "pincode": "560038",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "100 Feet Road",
            "isPrimary": True,
            "status": "active",
        },
    )
    assert b1_res.status_code == 201, b1_res.text
    b1 = b1_res.json()["branch"]
    assert b1["branchCode"] == "BEN-IND"
    assert b1["tokenPrefix"] == "IND"
    assert b1["effectiveTokenPrefix"] == "IND"

    # 2. Collision avoidance within the same clinic group
    b2_res = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Indiranagar Clinic",
            "pincode": "560038",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "12th Main Road",
            "isPrimary": False,
            "status": "active",
        },
    )
    assert b2_res.status_code == 201, b2_res.text
    b2 = b2_res.json()["branch"]
    assert b2["branchCode"] == "BEN-IND-2"
    assert b2["tokenPrefix"] == "IND2"
    assert b2["effectiveTokenPrefix"] == "IND2"

    # 3. Custom edited overrides on create are normalized and persisted
    b3_res = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Koramangala Wing",
            "branchCode": "blr_krm_01",
            "tokenPrefix": "krm1",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
            "isPrimary": False,
            "status": "active",
        },
    )
    assert b3_res.status_code == 201, b3_res.text
    b3 = b3_res.json()["branch"]
    assert b3["branchCode"] == "BLR_KRM_01"
    assert b3["tokenPrefix"] == "KRM1"

    # 4. Update preserves custom codes when branch name changes and allows editing codes
    upd_res = client.put(
        f"/api/clinic-portal/branches/{b3['id']}",
        headers=headers,
        json={
            "branchName": "Koramangala Flagship",
            "branchCode": "BLR-KRM-MAIN",
            "tokenPrefix": "KRM2",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
            "isPrimary": False,
            "status": "active",
        },
    )
    assert upd_res.status_code == 200, upd_res.text
    b3_updated = upd_res.json()["branch"]
    assert b3_updated["branchName"] == "Koramangala Flagship"
    assert b3_updated["branchCode"] == "BLR-KRM-MAIN"
    assert b3_updated["tokenPrefix"] == "KRM2"

    # 5. Validation: invalid branchCode on create & update -> 400 INVALID_BRANCH_CODE
    bad_code_create = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Whitefield Wing",
            "branchCode": "---",
            "pincode": "560066",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "ITPL Main Road",
        },
    )
    assert bad_code_create.status_code == 400
    assert bad_code_create.json()["code"] == "INVALID_BRANCH_CODE"

    bad_code_update = client.put(
        f"/api/clinic-portal/branches/{b3['id']}",
        headers=headers,
        json={
            "branchName": "Koramangala Flagship",
            "branchCode": "A",
            "tokenPrefix": "KRM2",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
        },
    )
    assert bad_code_update.status_code == 400
    assert bad_code_update.json()["code"] == "INVALID_BRANCH_CODE"

    # 6. Validation: invalid tokenPrefix on create & update -> 400 INVALID_TOKEN_PREFIX
    bad_prefix_create = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Whitefield Wing",
            "tokenPrefix": "X",
            "pincode": "560066",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "ITPL Main Road",
        },
    )
    assert bad_prefix_create.status_code == 400
    assert bad_prefix_create.json()["code"] == "INVALID_TOKEN_PREFIX"

    bad_prefix_update = client.put(
        f"/api/clinic-portal/branches/{b3['id']}",
        headers=headers,
        json={
            "branchName": "Koramangala Flagship",
            "branchCode": "BLR-KRM-MAIN",
            "tokenPrefix": "TOOLONG1",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
        },
    )
    assert bad_prefix_update.status_code == 400
    assert bad_prefix_update.json()["code"] == "INVALID_TOKEN_PREFIX"

    # 7. Validation: duplicate custom branchCode / tokenPrefix -> 409
    dup_code_create = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "Whitefield Wing",
            "branchCode": "ben-ind",
            "pincode": "560066",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "ITPL Main Road",
        },
    )
    assert dup_code_create.status_code == 409
    assert dup_code_create.json()["code"] == "DUPLICATE_BRANCH_CODE"

    dup_prefix_update = client.put(
        f"/api/clinic-portal/branches/{b3['id']}",
        headers=headers,
        json={
            "branchName": "Koramangala Flagship",
            "branchCode": "BLR-KRM-MAIN",
            "tokenPrefix": "IND",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
        },
    )
    assert dup_prefix_update.status_code == 409
    assert dup_prefix_update.json()["code"] == "DUPLICATE_TOKEN_PREFIX"


def test_cross_clinic_schedule_overlap_alert_and_confirmation():
    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00029",
        email="group-overlap@test-portal.digiq.in",
        clinic_name="Group Overlap Clinic",
        slug="group-overlap-clinic-test",
        clinic_type="group",
    )
    client = TestClient(app)
    csrf = _login(client, "group-overlap@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    b1 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "North Clinic",
            "pincode": "560001",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "1 North Ave",
            "isPrimary": True,
            "status": "active",
        },
    ).json()["branch"]
    b2 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "South Clinic",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "2 South Ave",
            "isPrimary": False,
            "status": "active",
        },
    ).json()["branch"]

    # 1. Adjacent non-overlapping slots (09:00-13:00 and 13:00-17:00) do NOT alert
    adj_res = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Ananya Rao",
            "specialization": "Pediatrics",
            "status": "active",
            "branchMappings": [
                {
                    "branchId": b1["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "13:00"},
                        {"dayOfWeek": "Wed", "startTime": "10:00", "endTime": "14:00"},
                    ],
                },
                {
                    "branchId": b2["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Mon", "startTime": "13:00", "endTime": "17:00"},
                    ],
                },
            ],
        },
    )
    assert adj_res.status_code == 201, adj_res.text
    doc1 = adj_res.json()["doctor"]
    assert doc1["scheduleOverlaps"] == []

    # 2. Doctor create with overlapping multi-clinic slots returns 409 unless confirmed
    overlap_create_payload = {
        "fullName": "Dr. Rohan Kulkarni",
        "specialization": "Orthopedics",
        "status": "active",
        "branchMappings": [
            {
                "branchId": b1["id"],
                "status": "active",
                "slots": [{"dayOfWeek": "Tue", "startTime": "09:00", "endTime": "13:00"}],
            },
            {
                "branchId": b2["id"],
                "status": "active",
                "slots": [{"dayOfWeek": "Tue", "startTime": "11:00", "endTime": "15:00"}],
            },
        ],
    }
    res_409 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json=overlap_create_payload,
    )
    assert res_409.status_code == 409, res_409.text
    body_409 = res_409.json()
    assert body_409["code"] == "CROSS_CLINIC_SCHEDULE_OVERLAP"
    assert len(body_409["overlaps"]) == 1
    ov = body_409["overlaps"][0]
    assert ov["dayOfWeek"] == "Tue"
    assert ov["overlapStartTime"] == "11:00"
    assert ov["overlapEndTime"] == "13:00"
    assert {ov["clinicA"]["branchName"], ov["clinicB"]["branchName"]} == {
        "North Clinic",
        "South Clinic",
    }

    # Ensure unconfirmed create did not persist the doctor
    list_after_409 = client.get("/api/clinic-portal/doctors").json()["doctors"]
    assert len(list_after_409) == 1

    # Confirming saves the doctor cleanly
    res_confirm = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={**overlap_create_payload, "confirmOverlaps": True},
    )
    assert res_confirm.status_code == 201, res_confirm.text
    doc2 = res_confirm.json()["doctor"]
    assert len(doc2["scheduleOverlaps"]) == 1

    # 3. Doctor update introducing an overlap returns 409 unless confirmed
    update_payload = {
        "fullName": "Dr. Ananya Rao",
        "specialization": "Pediatrics",
        "status": "active",
        "branchMappings": [
            {
                "branchId": b1["id"],
                "status": "active",
                "slots": [
                    {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "13:00"},
                    {"dayOfWeek": "Wed", "startTime": "10:00", "endTime": "14:00"},
                ],
            },
            {
                "branchId": b2["id"],
                "status": "active",
                "slots": [
                    {"dayOfWeek": "Mon", "startTime": "12:00", "endTime": "16:00"},
                ],
            },
        ],
    }
    upd_409 = client.put(
        f"/api/clinic-portal/doctors/{doc1['id']}",
        headers=headers,
        json=update_payload,
    )
    assert upd_409.status_code == 409, upd_409.text
    upd_body = upd_409.json()
    assert upd_body["code"] == "CROSS_CLINIC_SCHEDULE_OVERLAP"
    assert upd_body["overlaps"][0]["dayOfWeek"] == "Mon"
    assert upd_body["overlaps"][0]["overlapStartTime"] == "12:00"
    assert upd_body["overlaps"][0]["overlapEndTime"] == "13:00"

    upd_ok = client.put(
        f"/api/clinic-portal/doctors/{doc1['id']}",
        headers=headers,
        json={**update_payload, "confirmOverlaps": True},
    )
    assert upd_ok.status_code == 200, upd_ok.text
    assert len(upd_ok.json()["doctor"]["scheduleOverlaps"]) == 1

    # 4. Branch mapping update creating an overlap with another branch returns 409 unless confirmed
    branch_upsert_payload = {
        "branchId": b2["id"],
        "status": "active",
        "slots": [
            {"dayOfWeek": "Mon", "startTime": "13:00", "endTime": "17:00"},
            {"dayOfWeek": "Wed", "startTime": "12:00", "endTime": "16:00"},
        ],
    }
    bm_409 = client.put(
        f"/api/clinic-portal/doctors/{doc1['id']}/branches/{b2['id']}",
        headers=headers,
        json=branch_upsert_payload,
    )
    assert bm_409.status_code == 409, bm_409.text
    bm_body = bm_409.json()
    assert bm_body["code"] == "CROSS_CLINIC_SCHEDULE_OVERLAP"
    assert len(bm_body["overlaps"]) == 1
    assert bm_body["overlaps"][0]["dayOfWeek"] == "Wed"
    assert bm_body["overlaps"][0]["overlapStartTime"] == "12:00"
    assert bm_body["overlaps"][0]["overlapEndTime"] == "14:00"

    bm_ok = client.put(
        f"/api/clinic-portal/doctors/{doc1['id']}/branches/{b2['id']}",
        headers=headers,
        json={**branch_upsert_payload, "confirmOverlaps": True},
    )
    assert bm_ok.status_code == 200, bm_ok.text
    assert len(bm_ok.json()["doctor"]["scheduleOverlaps"]) == 1


def test_public_clinic_today_availability_excludes_past_sessions_and_filters_remaining_slots(
    monkeypatch,
):
    from datetime import date

    fixed_monday = date(2026, 4, 20)
    monkeypatch.setattr(portal_router, "_today_local", lambda: fixed_monday)

    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00031",
        email="past-sessions@test-portal.digiq.in",
        clinic_name="IST Cutoff Clinic",
        slug="ist-cutoff-clinic-test",
        clinic_type="individual",
    )
    client = TestClient(app)
    csrf = _login(client, "past-sessions@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    # Doc 1: all Monday sessions end by 17:00
    d1 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. All Ended",
            "specialization": "General Medicine",
            "status": "active",
            "clinicDays": ["Mon", "Tue"],
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
                {"dayOfWeek": "Mon", "startTime": "14:00", "endTime": "17:00", "label": "Afternoon"},
                {"dayOfWeek": "Tue", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
            ],
        },
    )
    assert d1.status_code == 201, d1.text
    doc1_id = d1.json()["doctor"]["id"]

    # Doc 2: Morning ended, Evening still upcoming
    d2 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Mixed Sessions",
            "specialization": "Cardiology",
            "status": "active",
            "clinicDays": ["Mon", "Wed"],
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
                {"dayOfWeek": "Mon", "startTime": "18:00", "endTime": "20:00", "label": "Evening"},
                {"dayOfWeek": "Wed", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
            ],
        },
    )
    assert d2.status_code == 201, d2.text
    doc2_id = d2.json()["doctor"]["id"]

    # Doc 3: Morning ended, Afternoon on leave, Evening upcoming
    d3 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Partial Leave",
            "specialization": "Dermatology",
            "status": "active",
            "clinicDays": ["Mon"],
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
                {"dayOfWeek": "Mon", "startTime": "14:00", "endTime": "16:00", "label": "Afternoon"},
                {"dayOfWeek": "Mon", "startTime": "18:00", "endTime": "20:00", "label": "Evening"},
            ],
        },
    )
    assert d3.status_code == 201, d3.text
    doc3 = d3.json()["doctor"]
    doc3_id = doc3["id"]
    doc3_afternoon_slot = next(s for s in doc3["slots"] if s["startTime"] == "14:00")
    u3 = client.post(
        f"/api/clinic-portal/doctors/{doc3_id}/unavailabilities",
        headers=headers,
        json={
            "date": fixed_monday.isoformat(),
            "isFullDay": False,
            "slotIds": [doc3_afternoon_slot["id"]],
            "reason": "Clinic meeting",
        },
    )
    assert u3.status_code == 201, u3.text

    # Doc 4: Morning ended, Evening on leave -> no remaining sessions today
    d4 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Ended Plus Leave",
            "specialization": "Pediatrics",
            "status": "active",
            "clinicDays": ["Mon"],
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
                {"dayOfWeek": "Mon", "startTime": "18:00", "endTime": "20:00", "label": "Evening"},
            ],
        },
    )
    assert d4.status_code == 201, d4.text
    doc4 = d4.json()["doctor"]
    doc4_id = doc4["id"]
    doc4_evening_slot = next(s for s in doc4["slots"] if s["startTime"] == "18:00")
    u4 = client.post(
        f"/api/clinic-portal/doctors/{doc4_id}/unavailabilities",
        headers=headers,
        json={
            "date": fixed_monday.isoformat(),
            "isFullDay": False,
            "slotIds": [doc4_evening_slot["id"]],
            "reason": "Hospital rounds",
        },
    )
    assert u4.status_code == 201, u4.text

    # Doc 5: Legacy fallback schedule without explicit slots (09:00–17:00)
    d5 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Fallback Hours",
            "specialization": "Orthopedics",
            "status": "active",
            "clinicDays": ["Mon", "Tue"],
            "clinicStartTime": "09:00",
            "clinicEndTime": "17:00",
            "slots": [],
        },
    )
    assert d5.status_code == 201, d5.text
    doc5_id = d5.json()["doctor"]["id"]

    # At 17:00 IST (exact boundary: 17:00 sessions have ended)
    monkeypatch.setattr(portal_router, "_now_local_hhmm", lambda: "17:00")
    pub_1700 = client.get("/api/clinic-portal/public/ist-cutoff-clinic-test")
    assert pub_1700.status_code == 200, pub_1700.text
    by_id_1700 = {doc["id"]: doc for doc in pub_1700.json()["doctors"]}

    assert by_id_1700[doc1_id]["todayAvailability"] == {
        "status": "unavailable_today",
        "label": "Sessions Ended Today",
        "reason": None,
    }
    assert by_id_1700[doc1_id]["todayRemainingSlots"] == []
    assert len(by_id_1700[doc1_id]["slots"]) == 3

    assert by_id_1700[doc2_id]["todayAvailability"] == {
        "status": "available",
        "label": "Available Today",
        "reason": None,
    }
    assert [(s["dayOfWeek"], s["startTime"], s["endTime"]) for s in by_id_1700[doc2_id]["todayRemainingSlots"]] == [
        ("Mon", "18:00", "20:00")
    ]
    assert len(by_id_1700[doc2_id]["slots"]) == 3

    assert by_id_1700[doc3_id]["todayAvailability"] == {
        "status": "partial_unavailable",
        "label": "1 of 3 slots available today",
        "reason": None,
    }
    assert [(s["dayOfWeek"], s["startTime"], s["endTime"]) for s in by_id_1700[doc3_id]["todayRemainingSlots"]] == [
        ("Mon", "18:00", "20:00")
    ]

    assert by_id_1700[doc4_id]["todayAvailability"] == {
        "status": "unavailable_today",
        "label": "Unavailable Today",
        "reason": "Hospital rounds",
    }
    assert by_id_1700[doc4_id]["todayRemainingSlots"] == []

    assert by_id_1700[doc5_id]["todayAvailability"] == {
        "status": "unavailable_today",
        "label": "Sessions Ended Today",
        "reason": None,
    }
    assert by_id_1700[doc5_id]["todayRemainingSlots"] == []

    available_today_1700 = [
        doc["id"]
        for doc in pub_1700.json()["doctors"]
        if doc["todayAvailability"]["status"] in {"available", "partial_unavailable"}
    ]
    assert set(available_today_1700) == {doc2_id, doc3_id}

    # At 16:59 IST (before 17:00 cutoff: Doc 1 afternoon & Doc 5 fallback are still active)
    monkeypatch.setattr(portal_router, "_now_local_hhmm", lambda: "16:59")
    pub_1659 = client.get("/api/clinic-portal/public/ist-cutoff-clinic-test")
    assert pub_1659.status_code == 200, pub_1659.text
    by_id_1659 = {doc["id"]: doc for doc in pub_1659.json()["doctors"]}

    assert by_id_1659[doc1_id]["todayAvailability"]["status"] == "available"
    assert [(s["startTime"], s["endTime"]) for s in by_id_1659[doc1_id]["todayRemainingSlots"]] == [
        ("14:00", "17:00")
    ]
    assert by_id_1659[doc5_id]["todayAvailability"] == {
        "status": "available",
        "label": "Available Today",
        "reason": None,
    }
    available_today_1659 = [
        doc["id"]
        for doc in pub_1659.json()["doctors"]
        if doc["todayAvailability"]["status"] in {"available", "partial_unavailable"}
    ]
    assert set(available_today_1659) == {doc1_id, doc2_id, doc3_id, doc5_id}


def test_public_group_clinic_branch_scoped_past_sessions_and_fallback_cutoff(
    monkeypatch,
):
    from datetime import date

    fixed_monday = date(2026, 4, 20)
    monkeypatch.setattr(portal_router, "_today_local", lambda: fixed_monday)
    monkeypatch.setattr(portal_router, "_now_local_hhmm", lambda: "17:00")

    _seed_clinic(
        phone=f"{TEST_PHONE_PREFIX}00032",
        email="branch-cutoff@test-portal.digiq.in",
        clinic_name="Branch Cutoff Group",
        slug="branch-cutoff-group-test",
        clinic_type="group",
    )
    client = TestClient(app)
    csrf = _login(client, "branch-cutoff@test-portal.digiq.in")
    headers = {"X-CSRF-Token": csrf}

    b1 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "East Wing",
            "pincode": "560038",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "100 Feet Road",
            "status": "active",
        },
    ).json()["branch"]
    b2 = client.post(
        "/api/clinic-portal/branches",
        headers=headers,
        json={
            "branchName": "West Wing",
            "pincode": "560034",
            "country": "India",
            "state": "Karnataka",
            "city": "Bengaluru",
            "addressLine1": "80 Feet Road",
            "status": "active",
        },
    ).json()["branch"]

    # Doc with explicit slots: upcoming evening at East Wing, ended morning only at West Wing
    d1 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Branch Slots",
            "specialization": "ENT",
            "status": "active",
            "branchMappings": [
                {
                    "branchId": b1["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "12:00", "label": "Morning"},
                        {"dayOfWeek": "Mon", "startTime": "18:00", "endTime": "20:00", "label": "Evening"},
                    ],
                },
                {
                    "branchId": b2["id"],
                    "status": "active",
                    "slots": [
                        {"dayOfWeek": "Mon", "startTime": "13:00", "endTime": "15:00", "label": "Afternoon"},
                    ],
                },
            ],
        },
    )
    assert d1.status_code == 201, d1.text
    doc1_id = d1.json()["doctor"]["id"]

    # Doc with fallback hours: ended at East Wing (16:00), active at West Wing (19:00)
    d2 = client.post(
        "/api/clinic-portal/doctors",
        headers=headers,
        json={
            "fullName": "Dr. Branch Fallback",
            "specialization": "Neurology",
            "status": "active",
            "branchMappings": [
                {
                    "branchId": b1["id"],
                    "status": "active",
                    "clinicDays": ["Mon"],
                    "clinicStartTime": "09:00",
                    "clinicEndTime": "16:00",
                    "slots": [],
                },
                {
                    "branchId": b2["id"],
                    "status": "active",
                    "clinicDays": ["Mon"],
                    "clinicStartTime": "09:00",
                    "clinicEndTime": "19:00",
                    "slots": [],
                },
            ],
        },
    )
    assert d2.status_code == 201, d2.text
    doc2_id = d2.json()["doctor"]["id"]

    pub_b1 = client.get(f"/api/clinic-portal/public/branch-cutoff-group-test?branch={b1['id']}")
    assert pub_b1.status_code == 200, pub_b1.text
    b1_docs = {d["id"]: d for d in pub_b1.json()["doctors"]}
    assert b1_docs[doc1_id]["todayAvailability"]["status"] == "available"
    assert [(s["startTime"], s["endTime"]) for s in b1_docs[doc1_id]["todayRemainingSlots"]] == [
        ("18:00", "20:00")
    ]
    assert b1_docs[doc2_id]["todayAvailability"] == {
        "status": "unavailable_today",
        "label": "Sessions Ended Today",
        "reason": None,
    }

    pub_b2 = client.get(f"/api/clinic-portal/public/branch-cutoff-group-test?branch={b2['id']}")
    assert pub_b2.status_code == 200, pub_b2.text
    b2_docs = {d["id"]: d for d in pub_b2.json()["doctors"]}
    assert b2_docs[doc1_id]["todayAvailability"] == {
        "status": "unavailable_today",
        "label": "Sessions Ended Today",
        "reason": None,
    }
    assert b2_docs[doc1_id]["todayRemainingSlots"] == []
    assert b2_docs[doc2_id]["todayAvailability"] == {
        "status": "available",
        "label": "Available Today",
        "reason": None,
    }



