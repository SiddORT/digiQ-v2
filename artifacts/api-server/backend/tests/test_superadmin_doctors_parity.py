"""
End-to-end backend tests for Super Admin Add/Edit Doctor parity with Clinic Portal.

Covers:
1. Unassigned doctor create, detail fetch, and edit with full profile fields and multi-slot schedules
2. Single clinic scheduling-context endpoint, OPD room assignment, duplicate token prefix check, and room conflict (409)
3. Group clinic multi-branch mapping, per-branch OPD rooms, cross-clinic overlap warning (409) + confirmOverlaps=True save
4. Cross-portal parity: doctors created/edited in Super Admin reflect accurately in GET /api/doctors/{id} and Clinic Portal
5. Clinic-scope RBAC enforcement on detail and clinic-context endpoints
"""

import json
import secrets
import sys
import uuid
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
    AdminAuditLog,
    AdminRole,
    AdminRoleClinic,
    AdminRolePermission,
    AdminUser,
    ClinicBranch,
    ClinicDoctor,
    ClinicOpdRoom,
    ClinicRegistration,
    DoctorSpecialization,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402

TEST_PASSWORD = f"DigiQ#DocParity!{secrets.token_hex(6)}A9"
TEST_TAG = "test-sa-doc-parity"
TEST_PHONE_PREFIX = "+9199994"
TEST_CLINIC_PASSWORD = "ClinicUser#9988!"


@pytest.fixture(scope="module", autouse=True)
def setup_superadmin():
    db = SessionLocal()
    try:
        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing.password_hash if existing else None
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    yield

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


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(ClinicDoctor).where(
                ClinicDoctor.full_name.like(f"%{TEST_TAG}%")
            )
        )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(AdminUser).where(
                AdminUser.email.like(f"%@{TEST_TAG}.digiq.in")
            )
        )
        db.execute(
            delete(AdminRole).where(
                AdminRole.role_name.like(f"%{TEST_TAG}%")
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.description.like(f"%{TEST_TAG}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state():
    _cleanup()
    yield
    _cleanup()


def _login_superadmin() -> tuple[TestClient, dict[str, str]]:
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD},
    )
    assert res.status_code == 200, res.text
    csrf = res.cookies.get("digiq_csrf_token") or client.cookies.get("digiq_csrf_token")
    assert csrf
    return client, {"X-CSRF-Token": csrf}


def _get_active_spec_id() -> str:
    db = SessionLocal()
    try:
        spec = db.scalar(
            select(DoctorSpecialization).where(DoctorSpecialization.status == "active")
        )
        if spec is None:
            spec = DoctorSpecialization(name=f"Cardiology {TEST_TAG}", status="active")
            db.add(spec)
            db.commit()
            db.refresh(spec)
        return str(spec.id)
    finally:
        db.close()


def _create_clinic(
    *,
    name: str,
    clinic_type: str,
    phone_suffix: str,
    token_prefix: str,
) -> tuple[uuid.UUID, str]:
    db = SessionLocal()
    try:
        email = f"{phone_suffix}@{TEST_TAG}.digiq.in"
        clinic = ClinicRegistration(
            clinic_name=name,
            slug=f"{TEST_TAG}-{phone_suffix}-{uuid.uuid4().hex[:6]}",
            clinic_type=clinic_type,
            token_prefix=token_prefix,
            phone=f"{TEST_PHONE_PREFIX}{phone_suffix}",
            email=email,
            password_hash=hash_password(TEST_CLINIC_PASSWORD),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 MG Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        db.refresh(clinic)
        return clinic.id, email
    finally:
        db.close()


def test_unassigned_doctor_full_profile_and_multi_slot_roundtrip():
    client, headers = _login_superadmin()
    spec_id = _get_active_spec_id()

    create_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Aarav Mehta {TEST_TAG}",
            "tokenPrefix": "AMH",
            "specializationId": spec_id,
            "qualification": "MBBS, MD (Cardiology)",
            "registrationNumber": "KMC-90210",
            "experienceYears": 12,
            "consultationFee": 750,
            "avgConsultationMinutes": 20,
            "phoneCountryCode": "+91",
            "phone": "9876543210",
            "email": f"aarav.{TEST_TAG}@clinic.in",
            "bio": "Senior interventional cardiologist.",
            "clinicId": None,
            "status": "active",
            "slots": [
                {"dayOfWeek": "Mon", "startTime": "09:00", "endTime": "13:00"},
                {"dayOfWeek": "Mon", "startTime": "17:00", "endTime": "20:00"},
                {"dayOfWeek": "Wed", "startTime": "10:00", "endTime": "14:00"},
            ],
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()["doctor"]
    doc_id = created["id"]
    assert created["tokenPrefix"] == "AMH"
    assert created["effectiveTokenPrefix"] == "AMH"
    assert created["qualification"] == "MBBS, MD (Cardiology)"
    assert created["registrationNumber"] == "KMC-90210"
    assert created["experienceYears"] == 12
    assert created["consultationFee"] == 750
    assert created["avgConsultationMinutes"] == 20
    assert created["bio"] == "Senior interventional cardiologist."
    assert created["clinicDays"] == ["Mon", "Wed"]
    assert len(created["slots"]) == 3

    detail_res = client.get(f"/api/doctors/{doc_id}")
    assert detail_res.status_code == 200, detail_res.text
    detail = detail_res.json()["doctor"]
    assert detail["id"] == doc_id
    assert detail["bio"] == "Senior interventional cardiologist."
    assert len(detail["slots"]) == 3

    update_res = client.put(
        f"/api/doctors/{doc_id}",
        headers=headers,
        json={
            "fullName": f"Dr. Aarav Mehta {TEST_TAG}",
            "tokenPrefix": "AM2",
            "specializationId": spec_id,
            "qualification": "MBBS, MD, DM",
            "registrationNumber": "KMC-90210",
            "experienceYears": 13,
            "consultationFee": 800,
            "avgConsultationMinutes": 15,
            "phoneCountryCode": "+1",
            "phone": "4155550199",
            "email": "",
            "bio": "Updated bio text.",
            "clinicId": None,
            "status": "inactive",
            "slots": [
                {"dayOfWeek": "Fri", "startTime": "09:30", "endTime": "12:30"},
            ],
        },
    )
    assert update_res.status_code == 200, update_res.text
    updated = update_res.json()["doctor"]
    assert updated["tokenPrefix"] == "AM2"
    assert updated["qualification"] == "MBBS, MD, DM"
    assert updated["experienceYears"] == 13
    assert updated["consultationFee"] == 800
    assert updated["phoneCountryCode"] == "+1"
    assert updated["phone"] == "4155550199"
    assert updated["email"] is None
    assert updated["status"] == "inactive"
    assert updated["clinicDays"] == ["Fri"]
    assert len(updated["slots"]) == 1


def test_single_clinic_context_opd_rooms_and_conflicts():
    client, headers = _login_superadmin()
    spec_id = _get_active_spec_id()
    clinic_id, _ = _create_clinic(
        name=f"Single Clinic {TEST_TAG}",
        clinic_type="individual",
        phone_suffix="10001",
        token_prefix="SGL",
    )

    db = SessionLocal()
    try:
        active_room = ClinicOpdRoom(
            clinic_id=clinic_id,
            branch_id=None,
            room_name="OPD Room 1",
            room_code="OPD1",
            status="active",
        )
        inactive_room = ClinicOpdRoom(
            clinic_id=clinic_id,
            branch_id=None,
            room_name="Archived Room",
            room_code="ARC1",
            status="inactive",
        )
        db.add_all([active_room, inactive_room])
        db.commit()
        active_room_id = str(active_room.id)
    finally:
        db.close()

    ctx_res = client.get(f"/api/doctors/clinic-context/{clinic_id}")
    assert ctx_res.status_code == 200, ctx_res.text
    ctx_data = ctx_res.json()
    assert ctx_data["clinic"]["clinicType"] == "individual"
    assert "tokenPrefix" not in ctx_data["clinic"]
    assert "effectiveTokenPrefix" not in ctx_data["clinic"]
    assert len(ctx_data["rooms"]) == 1
    assert ctx_data["rooms"][0]["id"] == active_room_id
    assert "existingDoctorTokenPrefixes" not in ctx_data

    # Doctor 1 takes OPD Room 1 on Mon 09:00-13:00 with prefix KSH
    res1 = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Kavya Shetty {TEST_TAG}",
            "tokenPrefix": "KSH",
            "specializationId": spec_id,
            "clinicId": str(clinic_id),
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": "Mon",
                    "startTime": "09:00",
                    "endTime": "13:00",
                    "roomId": active_room_id,
                }
            ],
        },
    )
    assert res1.status_code == 201, res1.text
    doc1 = res1.json()["doctor"]
    assert doc1["slots"][0]["roomId"] == active_room_id
    assert doc1["slots"][0]["roomName"] == "OPD Room 1"

    # Duplicate token prefix in same clinic -> 409
    dup_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Kiran Rao {TEST_TAG}",
            "tokenPrefix": "KSH",
            "specializationId": spec_id,
            "clinicId": str(clinic_id),
            "status": "active",
            "slots": [],
        },
    )
    assert dup_res.status_code == 409, dup_res.text
    assert dup_res.json()["code"] == "DUPLICATE_DOCTOR_TOKEN_PREFIX"

    # Overlapping OPD room slot -> 409 ROOM_SLOT_CONFLICT
    conflict_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Kiran Rao {TEST_TAG}",
            "specializationId": spec_id,
            "clinicId": str(clinic_id),
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": "Mon",
                    "startTime": "11:00",
                    "endTime": "14:00",
                    "roomId": active_room_id,
                }
            ],
        },
    )
    assert conflict_res.status_code == 409, conflict_res.text
    assert conflict_res.json()["code"] == "ROOM_SLOT_CONFLICT"

    # Non-overlapping slot in same room + auto-generated token prefix -> 201
    ok_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Kiran Rao {TEST_TAG}",
            "specializationId": spec_id,
            "clinicId": str(clinic_id),
            "status": "active",
            "slots": [
                {
                    "dayOfWeek": "Mon",
                    "startTime": "14:00",
                    "endTime": "18:00",
                    "roomId": active_room_id,
                }
            ],
        },
    )
    assert ok_res.status_code == 201, ok_res.text
    doc2 = ok_res.json()["doctor"]
    assert doc2["tokenPrefix"] and doc2["tokenPrefix"] != "KSH"


def test_group_clinic_branch_mappings_overlap_confirmation_and_clinic_portal_parity():
    client, headers = _login_superadmin()
    spec_id = _get_active_spec_id()
    group_id, group_email = _create_clinic(
        name=f"Group Clinic {TEST_TAG}",
        clinic_type="group",
        phone_suffix="10002",
        token_prefix="GRP",
    )

    db = SessionLocal()
    try:
        branch_a = ClinicBranch(
            clinic_id=group_id,
            branch_name="Indiranagar Branch",
            branch_code="BLR-IND",
            pincode="560038",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="12th Main",
            is_primary=True,
            status="active",
        )
        branch_b = ClinicBranch(
            clinic_id=group_id,
            branch_name="Koramangala Branch",
            branch_code="BLR-KOR",
            pincode="560034",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="80 Feet Road",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_a, branch_b])
        db.flush()

        room_a = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=branch_a.id,
            room_name="Indira Room A",
            room_code="IRA",
            status="active",
        )
        room_b = ClinicOpdRoom(
            clinic_id=group_id,
            branch_id=branch_b.id,
            room_name="Kora Room B",
            room_code="KRB",
            status="active",
        )
        db.add_all([room_a, room_b])
        db.commit()
        branch_a_id = str(branch_a.id)
        branch_b_id = str(branch_b.id)
        room_a_id = str(room_a.id)
        room_b_id = str(room_b.id)
    finally:
        db.close()

    ctx_res = client.get(f"/api/doctors/clinic-context/{group_id}")
    assert ctx_res.status_code == 200, ctx_res.text
    ctx_data = ctx_res.json()
    assert ctx_data["clinic"]["clinicType"] == "group"
    assert "tokenPrefix" not in ctx_data["clinic"]
    assert "effectiveTokenPrefix" not in ctx_data["clinic"]
    assert len(ctx_data["branches"]) == 2
    for branch in ctx_data["branches"]:
        assert "tokenPrefix" not in branch
        assert "effectiveTokenPrefix" not in branch
    assert len(ctx_data["rooms"]) == 2

    payload = {
        "fullName": f"Dr. Meera Nair {TEST_TAG}",
        "tokenPrefix": "MNR",
        "specializationId": spec_id,
        "qualification": "MBBS, DNB",
        "registrationNumber": "KMC-44221",
        "experienceYears": 9,
        "consultationFee": 500,
        "avgConsultationMinutes": 15,
        "phoneCountryCode": "+91",
        "phone": "9811122233",
        "email": f"meera.{TEST_TAG}@clinic.in",
        "bio": "Practicing across Bengaluru branches.",
        "clinicId": str(group_id),
        "branchId": branch_a_id,
        "status": "active",
        "branchMappings": [
            {
                "branchId": branch_a_id,
                "status": "active",
                "slots": [
                    {
                        "dayOfWeek": "Tue",
                        "startTime": "09:00",
                        "endTime": "13:00",
                        "roomId": room_a_id,
                    }
                ],
            },
            {
                "branchId": branch_b_id,
                "status": "active",
                "slots": [
                    {
                        "dayOfWeek": "Tue",
                        "startTime": "11:00",
                        "endTime": "15:00",
                        "roomId": room_b_id,
                    }
                ],
            },
        ],
    }

    # Without confirmOverlaps -> 409 CROSS_CLINIC_SCHEDULE_OVERLAP
    overlap_res = client.post("/api/doctors", headers=headers, json=payload)
    assert overlap_res.status_code == 409, overlap_res.text
    detail = overlap_res.json()
    assert detail["code"] == "CROSS_CLINIC_SCHEDULE_OVERLAP"
    assert len(detail["overlaps"]) == 1
    assert detail["overlaps"][0]["dayOfWeek"] == "Tue"

    # With confirmOverlaps=True -> 201
    confirmed_res = client.post(
        "/api/doctors",
        headers=headers,
        json={**payload, "confirmOverlaps": True},
    )
    assert confirmed_res.status_code == 201, confirmed_res.text
    created = confirmed_res.json()["doctor"]
    assert created["tokenPrefix"] == "MNR"
    assert len(created["branchMappings"]) == 2
    assert len(created["scheduleOverlaps"]) == 1

    # Verify Clinic Portal sees the exact same doctor data
    clinic_client = TestClient(app)
    login_res = clinic_client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": group_email, "password": TEST_CLINIC_PASSWORD},
    )
    assert login_res.status_code == 200, login_res.text
    portal_docs_res = clinic_client.get("/api/clinic-portal/doctors")
    assert portal_docs_res.status_code == 200, portal_docs_res.text
    portal_doc = next(
        (d for d in portal_docs_res.json()["doctors"] if d["id"] == created["id"]),
        None,
    )
    assert portal_doc is not None
    assert portal_doc["tokenPrefix"] == "MNR"
    assert portal_doc["qualification"] == "MBBS, DNB"
    assert portal_doc["bio"] == "Practicing across Bengaluru branches."
    assert len(portal_doc["branchMappings"]) == 2
    assert len(portal_doc["scheduleOverlaps"]) == 1


def test_clinic_scoped_admin_cannot_access_out_of_scope_context_or_doctor():
    spec_id = _get_active_spec_id()
    in_clinic_id, _ = _create_clinic(
        name=f"InScope Clinic {TEST_TAG}",
        clinic_type="individual",
        phone_suffix="10003",
        token_prefix="INS",
    )
    out_clinic_id, _ = _create_clinic(
        name=f"OutScope Clinic {TEST_TAG}",
        clinic_type="individual",
        phone_suffix="10004",
        token_prefix="OUT",
    )

    sa_client, sa_headers = _login_superadmin()
    out_doc_res = sa_client.post(
        "/api/doctors",
        headers=sa_headers,
        json={
            "fullName": f"Dr. Out Scope {TEST_TAG}",
            "specializationId": spec_id,
            "clinicId": str(out_clinic_id),
            "status": "active",
            "slots": [],
        },
    )
    assert out_doc_res.status_code == 201, out_doc_res.text
    out_doc_id = out_doc_res.json()["doctor"]["id"]

    scoped_email = f"scoped-mgr@{TEST_TAG}.digiq.in"
    scoped_pw = "ScopedMgr#9988!"
    db = SessionLocal()
    try:
        role = AdminRole(
            role_name=f"Scoped Doc Mgr {TEST_TAG}",
            description="Scoped role",
            status="active",
            clinic_scope_type="custom",
            clinic_scope_values_json="[]",
        )
        db.add(role)
        db.flush()
        db.add(AdminRoleClinic(role_id=role.id, clinic_id=in_clinic_id))
        db.add(
            AdminRolePermission(
                role_id=role.id,
                module_key="doctors",
                can_view=True,
                can_add=True,
                can_edit=True,
                can_status=True,
                can_download=False,
            )
        )
        user = AdminUser(
            name=f"Scoped Manager {TEST_TAG}",
            email=scoped_email,
            password_hash=hash_password(scoped_pw),
            role_id=role.id,
            status="active",
        )
        db.add(user)
        db.commit()
    finally:
        db.close()

    scoped_client = TestClient(app)
    login_res = scoped_client.post(
        "/api/auth/login",
        json={"email": scoped_email, "password": scoped_pw},
    )
    assert login_res.status_code == 200, login_res.text

    # In-scope context succeeds
    in_ctx = scoped_client.get(f"/api/doctors/clinic-context/{in_clinic_id}")
    assert in_ctx.status_code == 200, in_ctx.text

    # Out-of-scope context and doctor detail return 403
    out_ctx = scoped_client.get(f"/api/doctors/clinic-context/{out_clinic_id}")
    assert out_ctx.status_code == 403, out_ctx.text
    assert out_ctx.json()["code"] == "CLINIC_OUT_OF_SCOPE"

    out_doc = scoped_client.get(f"/api/doctors/{out_doc_id}")
    assert out_doc.status_code == 403, out_doc.text
    assert out_doc.json()["code"] == "CLINIC_OUT_OF_SCOPE"


def test_superadmin_doctor_phone_strips_matching_country_code():
    """Saving a doctor with a country-code-prefixed phone strips the duplicate prefix
    while preserving valid 10-digit local numbers that start with the country code."""
    client, headers = _login_superadmin()
    spec_id = _get_active_spec_id()

    create_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "fullName": f"Dr. Phone Prefix {TEST_TAG}",
            "specializationId": spec_id,
            "phoneCountryCode": "+91",
            "phone": "+919372536005",
            "status": "active",
            "slots": [],
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()["doctor"]
    assert created["phoneCountryCode"] == "+91"
    assert created["phone"] == "9372536005"

    # Updating with bare duplicated prefix strips it consistently
    update_bare = client.put(
        f"/api/doctors/{created['id']}",
        headers=headers,
        json={
            "fullName": f"Dr. Phone Prefix {TEST_TAG}",
            "specializationId": spec_id,
            "phoneCountryCode": "+91",
            "phone": "91 9372536005",
            "status": "active",
            "slots": [],
        },
    )
    assert update_bare.status_code == 200, update_bare.text
    assert update_bare.json()["doctor"]["phone"] == "9372536005"

    # A valid 10-digit Indian local number starting with 91 is preserved untouched
    update_local = client.put(
        f"/api/doctors/{created['id']}",
        headers=headers,
        json={
            "fullName": f"Dr. Phone Prefix {TEST_TAG}",
            "specializationId": spec_id,
            "phoneCountryCode": "+91",
            "phone": "9123456789",
            "status": "active",
            "slots": [],
        },
    )
    assert update_local.status_code == 200, update_local.text
    assert update_local.json()["doctor"]["phone"] == "9123456789"

