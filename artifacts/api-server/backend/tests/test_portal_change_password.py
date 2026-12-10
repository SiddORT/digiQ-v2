"""
End-to-end backend tests for authenticated Change Password in Clinic Portal
(main clinic + branch-scoped login) and Doctor Portal.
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
    ClinicAuthChallenge,
    ClinicBranch,
    ClinicRegistration,
    ClinicSession,
    DoctorAccount,
    DoctorAuthChallenge,
    DoctorSession,
    utcnow,
)
from app.security import (  # noqa: E402
    clinic_login_rate_limiter,
    doctor_login_rate_limiter,
    hash_password,
)
from app.services import clinic_auth_service, doctor_auth_service  # noqa: E402

CLINIC_PHONE_PREFIX = "+9199996"
DOCTOR_PHONE_PREFIX = "+9198886"
INITIAL_CLINIC_PW = "ClinicInit#2026!"
NEW_CLINIC_PW = "ClinicNext#2027!"
INITIAL_BRANCH_PW = "BranchInit#2026!"
NEW_BRANCH_PW = "BranchNext#2027!"
INITIAL_DOCTOR_PW = "DoctorInit#2026!"
NEW_DOCTOR_PW = "DoctorNext#2027!"


def _cleanup() -> None:
    with SessionLocal() as db:
        clinic_ids = [
            row[0]
            for row in db.query(ClinicRegistration.id)
            .filter(ClinicRegistration.phone.like(f"{CLINIC_PHONE_PREFIX}%"))
            .all()
        ]
        if clinic_ids:
            db.execute(delete(ClinicAuthChallenge).where(ClinicAuthChallenge.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicSession).where(ClinicSession.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicBranch).where(ClinicBranch.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))

        doctor_ids = [
            row[0]
            for row in db.query(DoctorAccount.id)
            .filter(DoctorAccount.phone.like(f"{DOCTOR_PHONE_PREFIX}%"))
            .all()
        ]
        if doctor_ids:
            db.execute(delete(DoctorAuthChallenge).where(DoctorAuthChallenge.doctor_account_id.in_(doctor_ids)))
            db.execute(delete(DoctorSession).where(DoctorSession.doctor_account_id.in_(doctor_ids)))
            db.execute(delete(DoctorAccount).where(DoctorAccount.id.in_(doctor_ids)))

        db.commit()


def _seed_clinic_with_branch(
    *,
    phone: str = "+919999600001",
    email: str = "pwtest@clinic.digiq.in",
    slug: str = "pw-change-test-clinic",
    branch_login_id: str = "PWBRN01",
) -> tuple[ClinicRegistration, ClinicBranch]:
    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=phone,
            email=email,
            clinic_name="Sunrise Group Clinics",
            slug=slug,
            clinic_type="group",
            password_hash=hash_password(INITIAL_CLINIC_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Indiranagar Main Rd",
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Indiranagar Branch",
            branch_code="BLR-IND",
            login_id=branch_login_id,
            login_enabled=True,
            password_hash=hash_password(INITIAL_BRANCH_PW),
            phone="+919999600099",
            email="indiranagar@clinic.digiq.in",
            pincode="560038",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Indiranagar Main Rd",
            is_primary=True,
            status="active",
        )
        db.add(branch)
        db.commit()
        db.refresh(clinic)
        db.refresh(branch)
        return clinic, branch


def _seed_doctor(
    *,
    phone: str = "+919888600001",
    email: str = "pwtest@doctor.digiq.in",
) -> DoctorAccount:
    now = utcnow()
    with SessionLocal() as db:
        account = DoctorAccount(
            phone=phone,
            full_name="Dr. Meera Nair",
            email=email,
            password_hash=hash_password(INITIAL_DOCTOR_PW),
            status="active",
            phone_verified_at=now,
            activated_at=now,
        )
        db.add(account)
        db.commit()
        db.refresh(account)
        return account


@pytest.fixture(autouse=True)
def _isolate_and_cleanup(monkeypatch):
    clinic_login_rate_limiter._buckets.clear()
    doctor_login_rate_limiter._buckets.clear()
    _cleanup()
    # Isolate external messaging transports so tests never reach real SMTP/SMS gateways
    monkeypatch.setattr(clinic_auth_service, "dispatch_template_notifications", lambda *a, **kw: None)
    monkeypatch.setattr(doctor_auth_service, "dispatch_template_notifications", lambda *a, **kw: None)
    yield
    _cleanup()
    clinic_login_rate_limiter._buckets.clear()
    doctor_login_rate_limiter._buckets.clear()


def test_main_clinic_change_password_validation_and_session_handling():
    _seed_clinic_with_branch()

    client_a = TestClient(app)
    client_b = TestClient(app)
    branch_client = TestClient(app)

    # Unauthenticated request rejected
    unauth = client_a.post(
        "/api/clinic-auth/change-password",
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": NEW_CLINIC_PW,
            "confirmPassword": NEW_CLINIC_PW,
        },
    )
    assert unauth.status_code == 401

    # Sign in two main-clinic sessions + one branch session
    login_a = client_a.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999600001", "password": INITIAL_CLINIC_PW, "rememberMe": False},
    )
    assert login_a.status_code == 200
    csrf_a = login_a.json()["csrfToken"]

    login_b = client_b.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999600001", "password": INITIAL_CLINIC_PW, "rememberMe": False},
    )
    assert login_b.status_code == 200

    login_branch = branch_client.post(
        "/api/clinic-auth/login",
        json={"identifier": "PWBRN01", "password": INITIAL_BRANCH_PW, "rememberMe": False},
    )
    assert login_branch.status_code == 200

    # Missing CSRF rejected
    no_csrf = client_a.post(
        "/api/clinic-auth/change-password",
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": NEW_CLINIC_PW,
            "confirmPassword": NEW_CLINIC_PW,
        },
    )
    assert no_csrf.status_code == 403

    # Wrong current password rejected
    wrong_cur = client_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": "WrongPassword#1!",
            "newPassword": NEW_CLINIC_PW,
            "confirmPassword": NEW_CLINIC_PW,
        },
    )
    assert wrong_cur.status_code == 401
    assert wrong_cur.json()["code"] == "INVALID_PASSWORD"

    # Mismatched confirmation rejected
    mismatch = client_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": NEW_CLINIC_PW,
            "confirmPassword": "Different#2027!",
        },
    )
    assert mismatch.status_code == 400
    assert mismatch.json()["code"] == "PASSWORD_MISMATCH"

    # Weak password rejected with details
    weak = client_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": "weak",
            "confirmPassword": "weak",
        },
    )
    assert weak.status_code == 400
    assert weak.json()["code"] == "WEAK_PASSWORD"
    assert len(weak.json().get("details", [])) >= 3

    # Reusing current password rejected
    reuse = client_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": INITIAL_CLINIC_PW,
            "confirmPassword": INITIAL_CLINIC_PW,
        },
    )
    assert reuse.status_code == 400
    assert reuse.json()["code"] == "PASSWORD_REUSE"

    # Valid change succeeds
    ok = client_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": NEW_CLINIC_PW,
            "confirmPassword": NEW_CLINIC_PW,
        },
    )
    assert ok.status_code == 200
    assert ok.json()["revokedSessionCount"] == 1

    # Active session stays signed in, other main clinic session is revoked, branch session unaffected
    assert client_a.get("/api/clinic-auth/me").status_code == 200
    assert client_b.get("/api/clinic-auth/me").status_code == 401
    assert branch_client.get("/api/clinic-auth/me").status_code == 200

    # Sign in again: old password fails, new password succeeds
    fresh = TestClient(app)
    old_login = fresh.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999600001", "password": INITIAL_CLINIC_PW, "rememberMe": False},
    )
    assert old_login.status_code == 401

    new_login = fresh.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999600001", "password": NEW_CLINIC_PW, "rememberMe": False},
    )
    assert new_login.status_code == 200


def test_branch_clinic_change_password_updates_only_branch_credentials():
    _seed_clinic_with_branch()

    branch_a = TestClient(app)
    branch_b = TestClient(app)
    main_client = TestClient(app)

    login_main = main_client.post(
        "/api/clinic-auth/login",
        json={"identifier": "+919999600001", "password": INITIAL_CLINIC_PW, "rememberMe": False},
    )
    assert login_main.status_code == 200

    login_ba = branch_a.post(
        "/api/clinic-auth/login",
        json={"identifier": "PWBRN01", "password": INITIAL_BRANCH_PW, "rememberMe": False},
    )
    assert login_ba.status_code == 200
    assert login_ba.json()["sessionScope"] == "branch"
    csrf_ba = login_ba.json()["csrfToken"]

    login_bb = branch_b.post(
        "/api/clinic-auth/login",
        json={"identifier": "PWBRN01", "password": INITIAL_BRANCH_PW, "rememberMe": False},
    )
    assert login_bb.status_code == 200

    # Wrong current password (even passing main clinic password) must fail for branch session
    wrong = branch_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_ba},
        json={
            "currentPassword": INITIAL_CLINIC_PW,
            "newPassword": NEW_BRANCH_PW,
            "confirmPassword": NEW_BRANCH_PW,
        },
    )
    assert wrong.status_code == 401
    assert wrong.json()["code"] == "INVALID_PASSWORD"

    # Valid branch password update
    ok = branch_a.post(
        "/api/clinic-auth/change-password",
        headers={"X-CSRF-Token": csrf_ba},
        json={
            "currentPassword": INITIAL_BRANCH_PW,
            "newPassword": NEW_BRANCH_PW,
            "confirmPassword": NEW_BRANCH_PW,
        },
    )
    assert ok.status_code == 200
    assert ok.json()["revokedSessionCount"] == 1

    # Active branch session stays signed in, other branch session revoked, main clinic session stays active
    assert branch_a.get("/api/clinic-auth/me").status_code == 200
    assert branch_b.get("/api/clinic-auth/me").status_code == 401
    assert main_client.get("/api/clinic-auth/me").status_code == 200

    # Branch login works with new password, fails with old password; main clinic still uses main password
    fresh = TestClient(app)
    assert (
        fresh.post(
            "/api/clinic-auth/login",
            json={"identifier": "PWBRN01", "password": INITIAL_BRANCH_PW, "rememberMe": False},
        ).status_code
        == 401
    )
    assert (
        fresh.post(
            "/api/clinic-auth/login",
            json={"identifier": "PWBRN01", "password": NEW_BRANCH_PW, "rememberMe": False},
        ).status_code
        == 200
    )
    fresh_main = TestClient(app)
    assert (
        fresh_main.post(
            "/api/clinic-auth/login",
            json={"identifier": "+919999600001", "password": INITIAL_CLINIC_PW, "rememberMe": False},
        ).status_code
        == 200
    )


def test_doctor_change_password_validation_and_session_handling():
    _seed_doctor()

    client_a = TestClient(app)
    client_b = TestClient(app)

    # Unauthenticated request rejected
    unauth = client_a.post(
        "/api/doctor-auth/change-password",
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": NEW_DOCTOR_PW,
            "confirmPassword": NEW_DOCTOR_PW,
        },
    )
    assert unauth.status_code == 401

    login_a = client_a.post(
        "/api/doctor-auth/login",
        json={"phone": "+919888600001", "password": INITIAL_DOCTOR_PW, "rememberMe": False},
    )
    assert login_a.status_code == 200
    csrf_a = login_a.json()["csrfToken"]

    login_b = client_b.post(
        "/api/doctor-auth/login",
        json={"phone": "+919888600001", "password": INITIAL_DOCTOR_PW, "rememberMe": False},
    )
    assert login_b.status_code == 200

    # Missing CSRF rejected
    no_csrf = client_a.post(
        "/api/doctor-auth/change-password",
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": NEW_DOCTOR_PW,
            "confirmPassword": NEW_DOCTOR_PW,
        },
    )
    assert no_csrf.status_code == 403

    # Wrong current password rejected
    wrong = client_a.post(
        "/api/doctor-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": "WrongDoctor#1!",
            "newPassword": NEW_DOCTOR_PW,
            "confirmPassword": NEW_DOCTOR_PW,
        },
    )
    assert wrong.status_code == 401
    assert wrong.json()["code"] == "INVALID_PASSWORD"

    # Mismatched confirmation rejected
    mismatch = client_a.post(
        "/api/doctor-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": NEW_DOCTOR_PW,
            "confirmPassword": "OtherDoctor#2027!",
        },
    )
    assert mismatch.status_code == 400
    assert mismatch.json()["code"] == "PASSWORD_MISMATCH"

    # Weak password rejected
    weak = client_a.post(
        "/api/doctor-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": "short",
            "confirmPassword": "short",
        },
    )
    assert weak.status_code == 400
    assert weak.json()["code"] == "WEAK_PASSWORD"
    assert len(weak.json().get("details", [])) >= 3

    # Reusing current password rejected
    reuse = client_a.post(
        "/api/doctor-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": INITIAL_DOCTOR_PW,
            "confirmPassword": INITIAL_DOCTOR_PW,
        },
    )
    assert reuse.status_code == 400
    assert reuse.json()["code"] == "PASSWORD_REUSE"

    # Valid change succeeds
    ok = client_a.post(
        "/api/doctor-auth/change-password",
        headers={"X-CSRF-Token": csrf_a},
        json={
            "currentPassword": INITIAL_DOCTOR_PW,
            "newPassword": NEW_DOCTOR_PW,
            "confirmPassword": NEW_DOCTOR_PW,
        },
    )
    assert ok.status_code == 200
    assert ok.json()["revokedSessionCount"] == 1

    # Active session remains valid; other session is revoked
    assert client_a.get("/api/doctor-auth/me").status_code == 200
    assert client_b.get("/api/doctor-auth/me").status_code == 401

    # Re-login with old password fails, new password succeeds
    fresh = TestClient(app)
    assert (
        fresh.post(
            "/api/doctor-auth/login",
            json={"phone": "+919888600001", "password": INITIAL_DOCTOR_PW, "rememberMe": False},
        ).status_code
        == 401
    )
    assert (
        fresh.post(
            "/api/doctor-auth/login",
            json={"phone": "+919888600001", "password": NEW_DOCTOR_PW, "rememberMe": False},
        ).status_code
        == 200
    )
