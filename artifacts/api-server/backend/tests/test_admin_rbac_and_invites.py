"""
End-to-end tests for Task #78:
- Role Master CRUD, Role ID 1 protection, and 16-module permission matrix
- Clinic scoping (all, pincode, city, custom whole-group) across Clinics, Doctors, and Support Tickets
- Email-only Admin User invitation, resend invite, token validation, and password setup activation
- Admin Forgot Password email flow, token validation, and session-revoking password reset
"""

import secrets
import sys
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.cli.provision_superadmin import SUPERADMIN_EMAIL, provision_superadmin  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminRole,
    AdminUser,
    ClinicDoctor,
    ClinicRegistration,
    CommunicationLog,
    DoctorSpecialization,
    SupportTicket,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import auth_service  # noqa: E402
from app.services.messaging_service import DeliveryResult  # noqa: E402

SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


@pytest.fixture()
def superadmin_client():
    login_rate_limiter.reset()
    auth_service.admin_password_reset_rate_limiter.reset()
    provision_superadmin(password=SUPERADMIN_TEST_PASSWORD)
    with SessionLocal() as db:
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert sa is not None
        sa.password_hash = hash_password(SUPERADMIN_TEST_PASSWORD)
        sa.status = "active"
        sa.failed_login_count = 0
        sa.locked_until = None
        db.commit()
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={
            "email": SUPERADMIN_EMAIL,
            "password": SUPERADMIN_TEST_PASSWORD,
            "rememberMe": False,
        },
    )
    assert res.status_code == 200, res.text
    csrf = res.json()["csrfToken"]
    client.headers.update({"X-CSRF-Token": csrf})
    return client


def _make_clinic(db, *, name: str, city: str, pincode: str, clinic_type: str = "individual") -> ClinicRegistration:
    suffix = secrets.token_hex(4)
    c = ClinicRegistration(
        clinic_name=name,
        slug=f"rbac-test-{suffix}",
        clinic_type=clinic_type,
        phone=f"+9198{secrets.randbelow(90000000) + 10000000}",
        email=f"clinic-{suffix}@example.com",
        city=city,
        state="Karnataka",
        pincode=pincode,
        status="active",
        password_hash=hash_password("ClinicTest#1234!"),
    )
    db.add(c)
    db.flush()
    return c


def test_role_master_protection_and_crud(superadmin_client: TestClient):
    # Role ID 1 cannot be edited or deactivated
    r_edit = superadmin_client.put(
        "/api/admin-users/roles/1",
        json={
            "roleName": "Hacked Superadmin",
            "description": "nope",
            "status": "active",
            "clinicScope": {"scopeType": "all", "values": [], "clinicIds": []},
            "permissions": {},
        },
    )
    assert r_edit.status_code == 403

    r_status = superadmin_client.patch(
        "/api/admin-users/roles/1/status",
        json={"status": "inactive"},
    )
    assert r_status.status_code == 403

    # Metadata returns all 16 modules
    meta_res = superadmin_client.get("/api/admin-users/meta")
    assert meta_res.status_code == 200
    meta = meta_res.json()
    assert len(meta["modules"]) == 16

    # Create a custom role with city scope and partial permissions
    role_name = f"Clinic Manager {secrets.token_hex(3)}"
    create_res = superadmin_client.post(
        "/api/admin-users/roles",
        json={
            "roleName": role_name,
            "description": "Manages clinics and doctors in Bengaluru",
            "status": "active",
            "clinicScope": {"scopeType": "city", "values": ["Bengaluru"], "clinicIds": []},
            "permissions": {
                "clinics": {"view": True, "status": True},
                "doctors": {"view": True, "add": True},
                "support_tickets": {"view": True},
            },
        },
    )
    assert create_res.status_code == 201, create_res.text
    role = create_res.json()["role"]
    assert role["id"] >= 2
    assert role["isSystem"] is False
    assert role["clinicScope"]["scopeType"] == "city"
    assert role["clinicScope"]["values"] == ["Bengaluru"]
    assert role["permissions"]["clinics"]["view"] is True
    assert role["permissions"]["clinics"]["status"] is True
    assert role["permissions"]["doctors"]["add"] is True
    assert role["permissions"]["audit_logs"]["view"] is False

    # Update the custom role
    update_res = superadmin_client.put(
        f"/api/admin-users/roles/{role['id']}",
        json={
            "roleName": f"{role_name} Updated",
            "description": "Updated description",
            "status": "active",
            "clinicScope": {"scopeType": "pincode", "values": ["560038"], "clinicIds": []},
            "permissions": {
                "clinics": {"view": True},
            },
        },
    )
    assert update_res.status_code == 200
    updated_role = update_res.json()["role"]
    assert updated_role["clinicScope"]["scopeType"] == "pincode"
    assert updated_role["clinicScope"]["values"] == ["560038"]

    # Toggle status inactive -> active
    deact = superadmin_client.patch(
        f"/api/admin-users/roles/{role['id']}/status",
        json={"status": "inactive"},
    )
    assert deact.status_code == 200
    assert deact.json()["role"]["status"] == "inactive"

    # Cleanup
    with SessionLocal() as db:
        row = db.get(AdminRole, role["id"])
        if row:
            db.delete(row)
            db.commit()


def test_email_invite_activation_rbac_scoping_and_password_reset(
    superadmin_client: TestClient, monkeypatch
):
    captured_emails: list[dict] = []

    def fake_send_template_email(db, *, template_key: str, to_email: str, variables: dict):
        captured_emails.append(
            {"template_key": template_key, "to_email": to_email, "variables": dict(variables)}
        )
        return DeliveryResult(attempted=True, sent=True)

    from app.services import messaging_service, notification_jobs

    monkeypatch.setattr(
        auth_service,
        "check_template_email_ready",
        lambda db, *, template_key: messaging_service.ChannelReadiness(ready=True),
    )
    monkeypatch.setattr(messaging_service, "send_template_email", fake_send_template_email)

    # Seed two clinics (one in-scope custom group, one out-of-scope) + doctors + support tickets
    with SessionLocal() as db:
        in_scope_clinic = _make_clinic(
            db,
            name=f"Alpha Group {secrets.token_hex(2)}",
            city="Bengaluru",
            pincode="560038",
            clinic_type="group",
        )
        out_scope_clinic = _make_clinic(
            db,
            name=f"Beta Clinic {secrets.token_hex(2)}",
            city="Mumbai",
            pincode="400001",
            clinic_type="individual",
        )
        spec = db.scalar(select(DoctorSpecialization).limit(1))
        if spec is None:
            spec = DoctorSpecialization(name="General Medicine", status="active")
            db.add(spec)
            db.flush()

        doc_in = ClinicDoctor(
            clinic_id=in_scope_clinic.id,
            specialization_id=spec.id,
            full_name="Dr. In Scope",
            specialization=spec.name,
            phone_country_code="+91",
            phone=f"98{secrets.randbelow(90000000) + 10000000}",
            email=f"doc-in-{secrets.token_hex(3)}@example.com",
            status="active",
        )
        doc_out = ClinicDoctor(
            clinic_id=out_scope_clinic.id,
            specialization_id=spec.id,
            full_name="Dr. Out Scope",
            specialization=spec.name,
            phone_country_code="+91",
            phone=f"98{secrets.randbelow(90000000) + 10000000}",
            email=f"doc-out-{secrets.token_hex(3)}@example.com",
            status="active",
        )
        db.add_all([doc_in, doc_out])

        ticket_in = SupportTicket(
            ticket_number=f"TKT-{secrets.token_hex(3).upper()}",
            requester_type="clinic",
            requester_clinic_id=in_scope_clinic.id,
            target_type="system",
            category_key="technical",
            category_label="Technical Support",
            subject="In-scope clinic issue",
            description="Help needed",
            status="open",
        )
        ticket_out = SupportTicket(
            ticket_number=f"TKT-{secrets.token_hex(3).upper()}",
            requester_type="clinic",
            requester_clinic_id=out_scope_clinic.id,
            target_type="system",
            category_key="technical",
            category_label="Technical Support",
            subject="Out-of-scope clinic issue",
            description="Help needed",
            status="open",
        )
        db.add_all([ticket_in, ticket_out])
        db.commit()

        in_clinic_id = str(in_scope_clinic.id)
        out_clinic_id = str(out_scope_clinic.id)
        doc_in_id = str(doc_in.id)
        doc_out_id = str(doc_out.id)
        ticket_in_id = str(ticket_in.id)
        ticket_out_id = str(ticket_out.id)

    role_id = None
    invited_user_id = None
    try:
        # 1. Create scoped custom role
        role_res = superadmin_client.post(
            "/api/admin-users/roles",
            json={
                "roleName": f"Scoped Manager {secrets.token_hex(3)}",
                "description": "Scoped to Alpha Group only",
                "status": "active",
                "clinicScope": {
                    "scopeType": "custom",
                    "values": [],
                    "clinicIds": [in_clinic_id],
                },
                "permissions": {
                    "clinics": {"view": True},
                    "doctors": {"view": True, "status": True},
                    "support_tickets": {"view": True},
                },
            },
        )
        assert role_res.status_code == 201, role_res.text
        role_id = role_res.json()["role"]["id"]

        # 2. Cannot assign Role ID 1 when creating admin user
        bad_invite = superadmin_client.post(
            "/api/admin-users",
            json={
                "name": "Blocked Super",
                "email": f"blocked-{secrets.token_hex(3)}@example.com",
                "roleId": 1,
            },
        )
        assert bad_invite.status_code == 403

        # 3. Invite new admin user by email only
        invited_email = f"manager-{secrets.token_hex(4)}@example.com"
        invite_res = superadmin_client.post(
            "/api/admin-users",
            json={
                "name": "Priya Nair",
                "email": invited_email,
                "roleId": role_id,
            },
        )
        assert invite_res.status_code == 201, invite_res.text
        invite_body = invite_res.json()
        assert invite_body["emailSent"] is True
        assert invite_body["user"]["status"] == "invited"
        invited_user_id = invite_body["user"]["id"]

        # Verify invite email captured & logged
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(captured_emails) == 1
        assert captured_emails[0]["template_key"] == "admin_user_invite"
        first_setup_url = captured_emails[0]["variables"]["setup_url"]
        first_token = parse_qs(urlparse(first_setup_url).query)["token"][0]

        with SessionLocal() as db:
            log_row = db.scalar(
                select(CommunicationLog).where(
                    CommunicationLog.recipient == invited_email,
                    CommunicationLog.template_key == "admin_user_invite",
                )
            )
            assert log_row is not None
            assert log_row.status == "sent"

        # 4. Invited user cannot sign in before setting password
        anon_client = TestClient(app)
        premature = anon_client.post(
            "/api/auth/login",
            json={"email": invited_email, "password": "SomePassword#1234!"},
        )
        assert premature.status_code == 403
        assert premature.json()["code"] == "ACCOUNT_INVITED"

        # 5. Resend invite invalidates first token and issues second token
        resend_res = superadmin_client.post(f"/api/admin-users/{invited_user_id}/resend-invite")
        assert resend_res.status_code == 200
        assert len(captured_emails) == 2
        second_setup_url = captured_emails[1]["variables"]["setup_url"]
        second_token = parse_qs(urlparse(second_setup_url).query)["token"][0]
        assert second_token != first_token

        old_val = anon_client.get(
            "/api/auth/token/validate", params={"token": first_token, "purpose": "invite"}
        )
        assert old_val.status_code == 400

        new_val = anon_client.get(
            "/api/auth/token/validate", params={"token": second_token, "purpose": "invite"}
        )
        assert new_val.status_code == 200
        assert new_val.json()["email"] == invited_email

        # 6. Complete invite password setup -> activates account
        initial_pw = "ManagerPass#2026!"
        set_pw_res = anon_client.post(
            "/api/auth/set-password",
            json={
                "token": second_token,
                "password": initial_pw,
                "confirmPassword": initial_pw,
            },
        )
        assert set_pw_res.status_code == 200, set_pw_res.text

        # Token cannot be reused
        reuse_res = anon_client.post(
            "/api/auth/set-password",
            json={
                "token": second_token,
                "password": initial_pw,
                "confirmPassword": initial_pw,
            },
        )
        assert reuse_res.status_code == 400

        # 7. Sign in as newly activated scoped manager
        mgr_client = TestClient(app)
        login_res = mgr_client.post(
            "/api/auth/login",
            json={"email": invited_email, "password": initial_pw, "rememberMe": False},
        )
        assert login_res.status_code == 200, login_res.text
        mgr_client.headers.update({"X-CSRF-Token": login_res.json()["csrfToken"]})

        me_res = mgr_client.get("/api/auth/me")
        assert me_res.status_code == 200
        me_data = me_res.json()
        assert me_data["isSuperAdmin"] is False
        assert me_data["permissions"]["clinics"]["view"] is True
        assert me_data["permissions"]["clinics"]["status"] is False
        assert me_data["clinicScope"]["scopeType"] == "custom"
        assert me_data["clinicScope"]["clinicIds"] == [in_clinic_id]

        # 8. Clinic scope & permission enforcement
        clinics_res = mgr_client.get("/api/clinics")
        assert clinics_res.status_code == 200
        returned_clinic_ids = [c["id"] for c in clinics_res.json()["items"]]
        assert in_clinic_id in returned_clinic_ids
        assert out_clinic_id not in returned_clinic_ids

        assert mgr_client.get(f"/api/clinics/{in_clinic_id}").status_code == 200
        assert mgr_client.get(f"/api/clinics/{out_clinic_id}").status_code == 403
        # Clinic details & patients: allowed for in-scope, 403 for out-of-scope
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/details").status_code == 200
        assert mgr_client.get(f"/api/clinics/{out_clinic_id}/details").status_code == 403
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/patients").status_code == 200
        assert mgr_client.get(f"/api/clinics/{out_clinic_id}/patients").status_code == 403
        # Lacks clinics:download -> CSV exports blocked even for in-scope clinic
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/patients/export").status_code == 403
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/token-history/export").status_code == 403
        # Grant clinics:download on role -> CSV export allowed for in-scope, still 403 for out-of-scope
        grant_dl = superadmin_client.put(
            f"/api/admin-users/roles/{role_id}",
            json={
                "roleName": f"Scoped Manager DL {secrets.token_hex(2)}",
                "description": "Scoped to Alpha Group with CSV download",
                "status": "active",
                "clinicScope": {
                    "scopeType": "custom",
                    "values": [],
                    "clinicIds": [in_clinic_id],
                },
                "permissions": {
                    "clinics": {"view": True, "download": True},
                    "doctors": {"view": True, "status": True},
                    "support_tickets": {"view": True},
                },
            },
        )
        assert grant_dl.status_code == 200
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/patients/export").status_code == 200
        assert mgr_client.get(f"/api/clinics/{out_clinic_id}/patients/export").status_code == 403
        assert mgr_client.get(f"/api/clinics/{in_clinic_id}/token-history/export").status_code == 200
        assert mgr_client.get(f"/api/clinics/{out_clinic_id}/token-history/export").status_code == 403
        # Lacks clinics:status
        assert (
            mgr_client.patch(
                f"/api/clinics/{in_clinic_id}/status", json={"status": "suspended"}
            ).status_code
            == 403
        )

        # Doctors scoped
        docs_res = mgr_client.get("/api/doctors")
        assert docs_res.status_code == 200
        returned_doc_ids = [d["id"] for d in docs_res.json()["items"]]
        assert doc_in_id in returned_doc_ids
        assert doc_out_id not in returned_doc_ids

        # Has doctors:status -> can toggle in-scope doctor, 403 on out-of-scope doctor
        assert (
            mgr_client.patch(
                f"/api/doctors/{doc_in_id}/status", json={"status": "inactive"}
            ).status_code
            == 200
        )
        assert (
            mgr_client.patch(
                f"/api/doctors/{doc_out_id}/status", json={"status": "inactive"}
            ).status_code
            == 403
        )

        # Support tickets scoped
        tickets_res = mgr_client.get("/api/admin/support/tickets")
        assert tickets_res.status_code == 200
        returned_ticket_ids = [t["id"] for t in tickets_res.json()["items"]]
        assert ticket_in_id in returned_ticket_ids
        assert ticket_out_id not in returned_ticket_ids
        assert mgr_client.get(f"/api/admin/support/tickets/{ticket_out_id}").status_code == 403

        # Unauthorized modules return 403
        assert mgr_client.get("/api/audit-logs").status_code == 403
        assert mgr_client.get("/api/communication-settings").status_code == 403
        assert mgr_client.get("/api/admin-users").status_code == 403

        # 9. Forgot password & reset password flow (revokes active sessions)
        forgot_res = anon_client.post(
            "/api/auth/forgot-password", json={"email": invited_email}
        )
        assert forgot_res.status_code == 200
        assert len(captured_emails) == 3
        assert captured_emails[2]["template_key"] == "admin_password_reset"
        reset_url = captured_emails[2]["variables"]["reset_url"]
        reset_token = parse_qs(urlparse(reset_url).query)["token"][0]

        val_reset = anon_client.get(
            "/api/auth/token/validate",
            params={"token": reset_token, "purpose": "password_reset"},
        )
        assert val_reset.status_code == 200

        new_pw = "NewResetPass#2026!"
        reset_res = anon_client.post(
            "/api/auth/reset-password",
            json={
                "token": reset_token,
                "password": new_pw,
                "confirmPassword": new_pw,
            },
        )
        assert reset_res.status_code == 200
        assert (reset_res.json().get("revokedCount") or 0) >= 1

        # Existing manager session must now be invalid
        assert mgr_client.get("/api/auth/me").status_code == 401

        # Can sign in with new password
        relogin = anon_client.post(
            "/api/auth/login",
            json={"email": invited_email, "password": new_pw},
        )
        assert relogin.status_code == 200
    finally:
        with SessionLocal() as db:
            if invited_user_id:
                u = db.get(AdminUser, uuid.UUID(invited_user_id))
                if u:
                    db.delete(u)
            if role_id:
                r = db.get(AdminRole, role_id)
                if r:
                    db.delete(r)
            for tid in (ticket_in_id, ticket_out_id):
                t = db.get(SupportTicket, uuid.UUID(tid))
                if t:
                    db.delete(t)
            for did in (doc_in_id, doc_out_id):
                d = db.get(ClinicDoctor, uuid.UUID(did))
                if d:
                    db.delete(d)
            for cid in (in_clinic_id, out_clinic_id):
                c = db.get(ClinicRegistration, uuid.UUID(cid))
                if c:
                    db.delete(c)
            db.commit()
