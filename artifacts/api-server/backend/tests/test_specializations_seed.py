"""
Backend tests for POST /api/specializations/seed.

Covers:
1. Unauthenticated request rejected with 401
2. CSRF enforcement rejected with 403
3. Initial seeding from an empty table inserts all 20 standard specializations and records an audit log
4. Idempotent re-seeding inserts 0, skips 20, creates no duplicates, and does not add a redundant audit log
5. Partial seeding inserts only missing entries while preserving existing custom descriptions, statuses, and custom specializations
6. RBAC permission enforcement: admins without specializations:add receive 403; admins with specializations:add succeed
"""

import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select, update

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.cli.seed_specializations import STANDARD_SPECIALIZATIONS  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminAuditLog,
    AdminRole,
    AdminRolePermission,
    AdminSession,
    AdminUser,
    ClinicDoctor,
    DoctorSpecialization,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402

TEST_PASSWORD = f"DigiQ#SeedSpec!{secrets.token_hex(6)}A9"
SUBADMIN_PASSWORD = f"DigiQ#SubSpec!{secrets.token_hex(6)}B7"


@pytest.fixture(scope="module", autouse=True)
def setup_and_restore():
    started_at = datetime.now(timezone.utc)
    db = SessionLocal()
    try:
        existing_sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_sa_hash = existing_sa.password_hash if existing_sa else None

        orig_specs = [
            {
                "id": row.id,
                "name": row.name,
                "description": row.description,
                "status": row.status,
                "created_at": row.created_at,
                "updated_at": row.updated_at,
            }
            for row in db.scalars(select(DoctorSpecialization)).all()
        ]
        orig_doctor_links = [
            (doc_id, spec_id)
            for doc_id, spec_id in db.execute(
                select(ClinicDoctor.id, ClinicDoctor.specialization_id).where(
                    ClinicDoctor.specialization_id.is_not(None)
                )
            ).all()
        ]
    finally:
        db.close()

    provision_superadmin(password=TEST_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    yield

    db = SessionLocal()
    try:
        # Clean up audit logs created during this test module
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.action == "SPECIALIZATIONS_SEEDED",
                AdminAuditLog.created_at >= started_at,
            )
        )

        # Restore original specializations and doctor links
        db.execute(delete(DoctorSpecialization))
        db.flush()
        for spec_data in orig_specs:
            db.add(DoctorSpecialization(**spec_data))
        db.flush()
        for doc_id, spec_id in orig_doctor_links:
            db.execute(
                update(ClinicDoctor)
                .where(ClinicDoctor.id == doc_id)
                .values(specialization_id=spec_id)
            )

        # Restore superadmin password hash
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if sa:
            if original_sa_hash:
                sa.password_hash = original_sa_hash
            sa.failed_login_count = 0
            sa.locked_until = None
            sa.status = "active"

        db.commit()
    finally:
        db.close()
    login_rate_limiter.reset()


def _login_client(email: str = SUPERADMIN_EMAIL, password: str = TEST_PASSWORD) -> tuple[TestClient, str]:
    login_rate_limiter.reset()
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert res.status_code == 200, res.text
    csrf = res.cookies.get("digiq_csrf_token") or client.cookies.get("digiq_csrf_token") or res.json().get("csrfToken")
    assert csrf
    return client, csrf


def _count_seed_audit_logs() -> int:
    with SessionLocal() as db:
        return int(
            db.scalar(
                select(func.count(AdminAuditLog.id)).where(
                    AdminAuditLog.action == "SPECIALIZATIONS_SEEDED"
                )
            )
            or 0
        )


def test_seed_requires_authentication_and_csrf():
    unauth = TestClient(app)
    res = unauth.post("/api/specializations/seed")
    assert res.status_code == 401

    client, _ = _login_client()
    res_no_csrf = client.post("/api/specializations/seed")
    assert res_no_csrf.status_code == 403


def test_initial_seed_and_idempotent_reseed():
    client, csrf = _login_client()

    with SessionLocal() as db:
        db.execute(delete(DoctorSpecialization))
        db.commit()

    audit_before = _count_seed_audit_logs()

    # First seed from empty table
    res1 = client.post("/api/specializations/seed", headers={"X-CSRF-Token": csrf})
    assert res1.status_code == 200, res1.text
    body1 = res1.json()
    expected_count = len(STANDARD_SPECIALIZATIONS)
    assert body1["inserted"] == expected_count
    assert body1["skipped"] == 0
    assert body1["total"] == expected_count
    assert f"Added {expected_count}" in body1["message"]

    audit_after_first = _count_seed_audit_logs()
    assert audit_after_first == audit_before + 1

    # Second seed must be idempotent: 0 inserted, 20 skipped, no duplicates, no new audit log
    res2 = client.post("/api/specializations/seed", headers={"X-CSRF-Token": csrf})
    assert res2.status_code == 200, res2.text
    body2 = res2.json()
    assert body2["inserted"] == 0
    assert body2["skipped"] == expected_count
    assert body2["total"] == expected_count
    assert "already exist" in body2["message"].lower()

    audit_after_second = _count_seed_audit_logs()
    assert audit_after_second == audit_after_first

    with SessionLocal() as db:
        names = db.scalars(select(DoctorSpecialization.name)).all()
        assert len(names) == expected_count
        assert len({n.lower() for n in names}) == expected_count


def test_seed_preserves_existing_customizations_and_inserts_only_missing():
    client, csrf = _login_client()
    expected_count = len(STANDARD_SPECIALIZATIONS)

    # Ensure full standard set exists first
    res_init = client.post("/api/specializations/seed", headers={"X-CSRF-Token": csrf})
    assert res_init.status_code == 200

    custom_desc = "Custom cardiology scope preserved across seed runs."
    custom_spec_name = f"Sleep Medicine {secrets.token_hex(3)}"

    with SessionLocal() as db:
        cardio = db.scalar(
            select(DoctorSpecialization).where(DoctorSpecialization.name == "Cardiology")
        )
        assert cardio is not None
        cardio.description = custom_desc
        cardio.status = "inactive"

        # Remove two standard specializations
        db.execute(
            delete(DoctorSpecialization).where(
                DoctorSpecialization.name.in_(["Urology", "Nephrology"])
            )
        )

        # Add a custom non-standard specialization
        db.add(
            DoctorSpecialization(
                name=custom_spec_name,
                description="Custom sleep disorder clinic specialty.",
                status="active",
            )
        )
        db.commit()

    audit_before = _count_seed_audit_logs()

    res = client.post("/api/specializations/seed", headers={"X-CSRF-Token": csrf})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["inserted"] == 2
    assert body["skipped"] == expected_count - 2
    assert body["total"] == expected_count + 1
    assert "Added 2" in body["message"]
    assert f"{expected_count - 2} already existed" in body["message"]

    assert _count_seed_audit_logs() == audit_before + 1

    with SessionLocal() as db:
        cardio = db.scalar(
            select(DoctorSpecialization).where(DoctorSpecialization.name == "Cardiology")
        )
        assert cardio is not None
        assert cardio.description == custom_desc
        assert cardio.status == "inactive"

        custom_row = db.scalar(
            select(DoctorSpecialization).where(DoctorSpecialization.name == custom_spec_name)
        )
        assert custom_row is not None

        for restored_name in ("Urology", "Nephrology"):
            row = db.scalar(
                select(DoctorSpecialization).where(DoctorSpecialization.name == restored_name)
            )
            assert row is not None
            assert row.status == "active"


def test_seed_permission_enforcement():
    suffix = secrets.token_hex(4)
    role_no_add_name = f"SpecViewerOnly_{suffix}"
    role_with_add_name = f"SpecAdder_{suffix}"
    email_no_add = f"spec-viewer-{suffix}@digiq.in"
    email_with_add = f"spec-adder-{suffix}@digiq.in"

    created_user_ids = []
    created_role_ids = []

    with SessionLocal() as db:
        role_no_add = AdminRole(
            role_name=role_no_add_name,
            description="Can view and edit specializations, cannot add",
            status="active",
        )
        role_with_add = AdminRole(
            role_name=role_with_add_name,
            description="Can view and add specializations",
            status="active",
        )
        db.add_all([role_no_add, role_with_add])
        db.flush()
        created_role_ids.extend([role_no_add.id, role_with_add.id])

        db.add_all(
            [
                AdminRolePermission(
                    role_id=role_no_add.id,
                    module_key="specializations",
                    can_view=True,
                    can_add=False,
                    can_edit=True,
                    can_status=True,
                ),
                AdminRolePermission(
                    role_id=role_with_add.id,
                    module_key="specializations",
                    can_view=True,
                    can_add=True,
                    can_edit=False,
                    can_status=False,
                ),
            ]
        )

        user_no_add = AdminUser(
            name="Spec Viewer Only",
            email=email_no_add,
            password_hash=hash_password(SUBADMIN_PASSWORD),
            role_id=role_no_add.id,
            status="active",
        )
        user_with_add = AdminUser(
            name="Spec Adder",
            email=email_with_add,
            password_hash=hash_password(SUBADMIN_PASSWORD),
            role_id=role_with_add.id,
            status="active",
        )
        db.add_all([user_no_add, user_with_add])
        db.flush()
        created_user_ids.extend([user_no_add.id, user_with_add.id])
        db.commit()

    try:
        # Admin without specializations:add is forbidden (403)
        viewer_client, viewer_csrf = _login_client(email_no_add, SUBADMIN_PASSWORD)
        res_forbidden = viewer_client.post(
            "/api/specializations/seed",
            headers={"X-CSRF-Token": viewer_csrf},
        )
        assert res_forbidden.status_code == 403, res_forbidden.text

        # Admin with specializations:add is allowed (200)
        adder_client, adder_csrf = _login_client(email_with_add, SUBADMIN_PASSWORD)
        res_allowed = adder_client.post(
            "/api/specializations/seed",
            headers={"X-CSRF-Token": adder_csrf},
        )
        assert res_allowed.status_code == 200, res_allowed.text
        body = res_allowed.json()
        assert body["total"] >= len(STANDARD_SPECIALIZATIONS)
    finally:
        with SessionLocal() as db:
            if created_user_ids:
                db.execute(delete(AdminSession).where(AdminSession.admin_user_id.in_(created_user_ids)))
                db.execute(delete(AdminAuditLog).where(AdminAuditLog.admin_user_id.in_(created_user_ids)))
                db.execute(delete(AdminUser).where(AdminUser.id.in_(created_user_ids)))
            if created_role_ids:
                db.execute(delete(AdminRolePermission).where(AdminRolePermission.role_id.in_(created_role_ids)))
                db.execute(delete(AdminRole).where(AdminRole.id.in_(created_role_ids)))
            db.commit()
