"""
End-to-end backend tests for DigiQ Support Ticketing & Patient/Clinic/Admin Notifications:
- Patient-to-Clinic tickets (create, branch targeting, clinic/branch reply, patient reply, resolve, notifications)
- Patient-to-System tickets (create, Super Admin filter/reply/resolve, patient follow-up, notifications)
- Clinic & Group Branch-to-System tickets (create, branch isolation, Super Admin reply/resolve, notifications)
- Authorization & ownership boundaries (unauthenticated, cross-patient, cross-clinic, cross-branch, resolved ticket lock)
- Patient in-app notifications API (list, All/Unread filter, unread-count, mark read/unread, mark-all-read)
"""

import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    AdminRole,
    AdminRoleClinic,
    AdminRolePermission,
    AdminSession,
    AdminUser,
    ClinicBranch,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    PatientSession,
    SubscriptionPlan,
    SupportTicket,
    utcnow,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.services import notification_service  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.security import (  # noqa: E402
    clinic_login_rate_limiter as security_clinic_login_rate_limiter,
    generate_csrf_token,
    generate_session_token,
    hash_password,
    hash_session_token,
)

CLINIC_PHONE_PREFIX = "+9199993"
PATIENT_PHONE_PREFIX = "+9199994"
STRONG_PW = "SupportTest#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
        clinic_ids = list(
            db.scalars(
                select(ClinicRegistration.id).where(
                    ClinicRegistration.phone.like(f"{CLINIC_PHONE_PREFIX}%")
                )
            ).all()
        )
        patient_ids = list(
            db.scalars(
                select(PatientAccount.id).where(
                    PatientAccount.phone.like(f"{PATIENT_PHONE_PREFIX}%")
                )
            ).all()
        )
        if clinic_ids:
            db.execute(
                delete(SupportTicket).where(
                    (SupportTicket.requester_clinic_id.in_(clinic_ids))
                    | (SupportTicket.target_clinic_id.in_(clinic_ids))
                )
            )
            db.execute(delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids)))
        if patient_ids:
            db.execute(
                delete(SupportTicket).where(SupportTicket.requester_patient_id.in_(patient_ids))
            )
            db.execute(delete(InAppNotification).where(InAppNotification.patient_id.in_(patient_ids)))
        db.execute(
            delete(InAppNotification).where(
                InAppNotification.recipient_scope == "super_admin",
                InAppNotification.event_type.in_(
                    [
                        "support_ticket_created",
                        "support_ticket_replied",
                        "support_ticket_resolved",
                        "support_ticket_reopened",
                    ]
                ),
            )
        )
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.template_key.in_(
                    ["support_ticket_replied", "support_ticket_resolved"]
                )
            )
        )
        if clinic_ids:
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))
        if patient_ids:
            db.execute(delete(PatientAccount).where(PatientAccount.id.in_(patient_ids)))
        db.execute(
            delete(AdminUser).where(AdminUser.email.like("support-scoped-%@digiq-test.in"))
        )
        db.execute(
            delete(AdminRole).where(AdminRole.role_name.like("support_scoped_test_%"))
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    from app import security as app_security
    from app.services import notification_jobs

    monkeypatch.setattr(
        notification_service,
        "send_template_email",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="test-isolated"),
    )
    monkeypatch.setattr(
        notification_service,
        "send_template_sms",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="test-isolated"),
    )
    portal_router.clinic_login_rate_limiter.reset()
    security_clinic_login_rate_limiter.reset()
    _cleanup()
    yield
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    _cleanup()
    portal_router.clinic_login_rate_limiter.reset()
    security_clinic_login_rate_limiter.reset()


def _seed_clinic(
    *,
    phone: str,
    email: str,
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
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Residency Road",
            status="active",
        )
        db.add(clinic)
        db.commit()
        db.refresh(clinic)
        return clinic
    finally:
        db.close()


def _seed_branch(
    *,
    clinic_id,
    branch_name: str,
    login_id: str,
    is_primary: bool = False,
) -> ClinicBranch:
    db = SessionLocal()
    try:
        branch = ClinicBranch(
            clinic_id=clinic_id,
            branch_name=branch_name,
            branch_code=login_id,
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1=f"{branch_name} Street",
            is_primary=is_primary,
            status="active",
            login_id=login_id,
            password_hash=hash_password(STRONG_PW),
            login_enabled=True,
        )
        db.add(branch)
        db.commit()
        db.refresh(branch)
        return branch
    finally:
        db.close()


def _seed_patient_and_session(
    *, phone: str, full_name: str, email: str | None = None
) -> tuple[PatientAccount, str, str]:
    db = SessionLocal()
    try:
        patient = PatientAccount(
            phone=phone,
            full_name=full_name,
            email=email,
            status="active",
        )
        db.add(patient)
        db.flush()

        raw_token = generate_session_token()
        csrf_token = generate_csrf_token()
        session = PatientSession(
            patient_id=patient.id,
            token_hash=hash_session_token(raw_token),
            csrf_token=csrf_token,
            remember_me=True,
            expires_at=utcnow() + timedelta(days=7),
        )
        db.add(session)
        db.commit()
        db.refresh(patient)
        return patient, raw_token, csrf_token
    finally:
        db.close()


def _create_superadmin_session() -> tuple[str, str]:
    db = SessionLocal()
    try:
        role = db.scalar(select(AdminRole).where(AdminRole.id == 1))
        if role is None:
            role = AdminRole(id=1, role_name="superadmin", description="Super Admin")
            db.add(role)
            db.flush()
        admin = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if admin is None:
            admin = AdminUser(
                name="DigiQ Super Admin",
                email="superadmin@digiq.local",
                password_hash=hash_password(STRONG_PW),
                role_id=1,
                status="active",
            )
            db.add(admin)
            db.flush()

        raw_token = generate_session_token()
        csrf_token = generate_csrf_token()
        session = AdminSession(
            admin_user_id=admin.id,
            session_token_hash=hash_session_token(raw_token),
            csrf_token=csrf_token,
            device_name="pytest",
            browser="pytest",
            operating_system="Linux",
            ip_address="127.0.0.1",
            expires_at=utcnow() + timedelta(hours=4),
            status="active",
        )
        db.add(session)
        db.commit()
        return raw_token, csrf_token
    finally:
        db.close()


def _create_scoped_admin_session(clinic_ids: list, *, suffix: str) -> tuple[str, str]:
    db = SessionLocal()
    try:
        role = AdminRole(
            role_name=f"support_scoped_test_{suffix}",
            description="Scoped support admin for tests",
            status="active",
            clinic_scope_type="custom",
        )
        db.add(role)
        db.flush()

        db.add(
            AdminRolePermission(
                role_id=role.id,
                module_key="support_tickets",
                can_view=True,
                can_add=False,
                can_edit=True,
                can_status=True,
                can_download=False,
            )
        )
        for cid in clinic_ids:
            db.add(AdminRoleClinic(role_id=role.id, clinic_id=cid))

        admin = AdminUser(
            name=f"Scoped Admin {suffix}",
            email=f"support-scoped-{suffix}@digiq-test.in",
            password_hash=hash_password(STRONG_PW),
            role_id=role.id,
            status="active",
        )
        db.add(admin)
        db.flush()

        raw_token = generate_session_token()
        csrf_token = generate_csrf_token()
        session = AdminSession(
            admin_user_id=admin.id,
            session_token_hash=hash_session_token(raw_token),
            csrf_token=csrf_token,
            device_name="pytest",
            browser="pytest",
            operating_system="Linux",
            ip_address="127.0.0.1",
            expires_at=utcnow() + timedelta(hours=4),
            status="active",
        )
        db.add(session)
        db.commit()
        return raw_token, csrf_token
    finally:
        db.close()


def _patient_client(raw_token: str, csrf_token: str) -> tuple[TestClient, dict[str, str]]:
    client = TestClient(app)
    client.cookies.set(settings.patient_session_cookie_name, raw_token)
    client.cookies.set(settings.patient_csrf_cookie_name, csrf_token)
    return client, {"X-CSRF-Token": csrf_token}


def _admin_client(raw_token: str, csrf_token: str) -> tuple[TestClient, dict[str, str]]:
    client = TestClient(app)
    client.cookies.set(settings.session_cookie_name, raw_token)
    client.cookies.set(settings.csrf_cookie_name, csrf_token)
    return client, {"X-CSRF-Token": csrf_token}


def _clinic_login(identifier: str) -> tuple[TestClient, dict[str, str]]:
    client = TestClient(app)
    res = client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": identifier, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    csrf = res.json()["csrfToken"]
    return client, {"X-CSRF-Token": csrf}


# ---------------------------------------------------------------------------
# 1. Patient-to-Clinic Flow + Branch Scoping + Notifications
# ---------------------------------------------------------------------------


def test_patient_to_clinic_ticket_lifecycle_and_notifications():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0001",
        email="support-grp@digiq-test.in",
        clinic_name="CarePlus Group",
        slug="careplus-support-grp",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic.id, branch_name="Indiranagar", login_id="CP-INDIRA-1", is_primary=True
    )
    branch_b = _seed_branch(
        clinic_id=clinic.id, branch_name="Whitefield", login_id="CP-WHITE-2", is_primary=False
    )

    patient, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0001", full_name="Aarav Mehta", email="aarav@test.in"
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)

    # Meta returns predefined categories & clinics with branches
    meta = p_client.get("/api/patient/support/meta")
    assert meta.status_code == 200
    meta_data = meta.json()
    assert len(meta_data["categories"]["clinic"]) >= 5
    assert len(meta_data["categories"]["system"]) >= 5
    found_clinic = next((c for c in meta_data["clinics"] if c["id"] == str(clinic.id)), None)
    assert found_clinic is not None
    assert len(found_clinic["branches"]) == 2

    # Patient creates a ticket targeted at clinic + branch_a
    create_res = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "queue_wait_time",
            "subject": "Long delay in morning slot",
            "description": "Token T-04 has been waiting over 35 minutes past tentative time.",
            "clinicId": str(clinic.id),
            "branchId": str(branch_a.id),
        },
    )
    assert create_res.status_code == 201, create_res.text
    ticket = create_res.json()["ticket"]
    assert ticket["ticketNumber"].startswith("TKT-")
    assert ticket["status"] == "open"
    assert ticket["target"]["branchId"] == str(branch_a.id)

    # Branch A sees the ticket & notification; Branch B does NOT
    ba_client, ba_hdr = _clinic_login("CP-INDIRA-1")
    bb_client, _bb_hdr = _clinic_login("CP-WHITE-2")
    grp_client, _grp_hdr = _clinic_login(clinic.phone)

    assert len(ba_client.get("/api/clinic-portal/support/patient-tickets").json()["tickets"]) == 1
    assert len(bb_client.get("/api/clinic-portal/support/patient-tickets").json()["tickets"]) == 0
    assert len(grp_client.get("/api/clinic-portal/support/patient-tickets").json()["tickets"]) == 1

    # Branch B cannot read or reply to Branch A's ticket
    assert bb_client.get(f"/api/clinic-portal/support/tickets/{ticket['id']}").status_code == 404

    # Branch A has unread notification
    ba_notifs = ba_client.get("/api/clinic-portal/notifications").json()
    assert ba_notifs["unreadCount"] >= 1
    assert any(n["eventType"] == "support_ticket_created" for n in ba_notifs["items"])

    # Branch A replies -> status becomes 'replied' & Patient gets notification
    reply_res = ba_client.post(
        f"/api/clinic-portal/support/tickets/{ticket['id']}/replies",
        headers=ba_hdr,
        json={"message": "Sorry for the delay! The doctor is finishing an urgent case and will call T-04 next."},
    )
    assert reply_res.status_code == 201, reply_res.text
    replied = reply_res.json()["ticket"]
    assert replied["status"] == "replied"
    assert len(replied["replies"]) == 1
    assert replied["replies"][0]["senderType"] == "clinic"

    # Check Patient notification bell (unread count + list + filter + mark read)
    p_unread = p_client.get("/api/patient/notifications/unread-count").json()
    assert p_unread["unreadCount"] == 1
    p_notifs = p_client.get("/api/patient/notifications?status=unread").json()
    assert len(p_notifs["items"]) == 1
    notif_id = p_notifs["items"][0]["id"]
    assert p_notifs["items"][0]["eventType"] == "support_ticket_replied"

    mark_res = p_client.patch(
        f"/api/patient/notifications/{notif_id}/read",
        headers=p_hdr,
        json={"isRead": True},
    )
    assert mark_res.status_code == 200
    assert mark_res.json()["unreadCount"] == 0

    # Patient posts follow-up reply -> status returns to 'open', clinic notified
    p_reply = p_client.post(
        f"/api/patient/support/tickets/{ticket['id']}/replies",
        headers=p_hdr,
        json={"message": "Thanks for the update, I am at the reception desk."},
    )
    assert p_reply.status_code == 201
    assert p_reply.json()["ticket"]["status"] == "open"
    assert len(p_reply.json()["ticket"]["replies"]) == 2

    # Patient marks ticket resolved -> clinic notified, no further replies allowed
    resolve_res = p_client.post(
        f"/api/patient/support/tickets/{ticket['id']}/resolve",
        headers=p_hdr,
    )
    assert resolve_res.status_code == 200
    resolved_ticket = resolve_res.json()["ticket"]
    assert resolved_ticket["status"] == "resolved"
    assert resolved_ticket["resolvedByType"] == "patient"

    # Replying to a resolved ticket fails with 400
    blocked = ba_client.post(
        f"/api/clinic-portal/support/tickets/{ticket['id']}/replies",
        headers=ba_hdr,
        json={"message": "Trying to reply after resolve"},
    )
    assert blocked.status_code == 400
    assert blocked.json()["code"] == "TICKET_RESOLVED"


# ---------------------------------------------------------------------------
# 2. Patient-to-System & Clinic/Branch-to-System + Super Admin Support Desk
# ---------------------------------------------------------------------------


def test_system_tickets_super_admin_flow_and_notifications():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0002",
        email="support-solo@digiq-test.in",
        clinic_name="Apex Heart Clinic",
        slug="apex-heart-support",
        clinic_type="individual",
    )
    patient, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0002", full_name="Priya Nair"
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)
    c_client, c_hdr = _clinic_login(clinic.phone)
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

    # Patient raises system ticket
    p_tkt_res = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "system",
            "categoryKey": "login_otp",
            "subject": "Delayed OTP on Airtel",
            "description": "OTP took 90 seconds to arrive during sign-in.",
        },
    )
    assert p_tkt_res.status_code == 201, p_tkt_res.text
    p_tkt = p_tkt_res.json()["ticket"]

    # Clinic raises system ticket
    c_tkt_res = c_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=c_hdr,
        json={
            "categoryKey": "queue_token_system",
            "subject": "Need help configuring evening slot",
            "description": "Our evening consultation slot needs a 10-minute buffer.",
        },
    )
    assert c_tkt_res.status_code == 201, c_tkt_res.text
    c_tkt = c_tkt_res.json()["ticket"]

    # Super Admin received notifications for both system tickets, linked directly to each ticket
    a_notifs = a_client.get("/api/admin/notifications?status=unread").json()
    created_notifs = [n for n in a_notifs["items"] if n["eventType"] == "support_ticket_created"]
    assert len(created_notifs) >= 2
    p_created_notif = next(
        (n for n in created_notifs if (n.get("metadata") or {}).get("ticketId") == p_tkt["id"]),
        None,
    )
    c_created_notif = next(
        (n for n in created_notifs if (n.get("metadata") or {}).get("ticketId") == c_tkt["id"]),
        None,
    )
    assert p_created_notif is not None
    assert p_created_notif["metadata"]["linkTarget"] == f"/support-tickets?ticket={p_tkt['id']}"
    assert c_created_notif is not None
    assert c_created_notif["metadata"]["linkTarget"] == f"/support-tickets?ticket={c_tkt['id']}"

    # Super Admin lists & filters by source
    all_sys = a_client.get("/api/admin/support/tickets").json()
    assert all_sys["summary"]["fromPatients"] >= 1
    assert all_sys["summary"]["fromClinics"] >= 1

    only_patients = a_client.get("/api/admin/support/tickets?source=patient").json()
    assert all(t["requesterType"] == "patient" for t in only_patients["items"])
    assert any(t["id"] == p_tkt["id"] for t in only_patients["items"])

    only_clinics = a_client.get("/api/admin/support/tickets?source=clinic").json()
    assert all(t["requesterType"] == "clinic" for t in only_clinics["items"])
    assert any(t["id"] == c_tkt["id"] for t in only_clinics["items"])

    # Super Admin replies to patient ticket & resolves clinic ticket
    a_reply_p = a_client.post(
        f"/api/admin/support/tickets/{p_tkt['id']}/replies",
        headers=a_hdr,
        json={"message": "We refreshed our SMS route for Airtel. Please try again."},
    )
    assert a_reply_p.status_code == 201
    assert a_reply_p.json()["ticket"]["status"] == "replied"

    a_resolve_c = a_client.post(
        f"/api/admin/support/tickets/{c_tkt['id']}/resolve",
        headers=a_hdr,
    )
    assert a_resolve_c.status_code == 200
    assert a_resolve_c.json()["ticket"]["status"] == "resolved"
    assert a_resolve_c.json()["ticket"]["resolvedByType"] == "super_admin"

    # Patient received reply notification; Clinic received resolved notification
    p_bell = p_client.get("/api/patient/notifications?status=unread").json()
    assert p_bell["unreadCount"] == 1
    assert p_bell["items"][0]["eventType"] == "support_ticket_replied"

    # Patient mark-all-read clears badge
    p_mark_all = p_client.post("/api/patient/notifications/mark-all-read", headers=p_hdr).json()
    assert p_mark_all["unreadCount"] == 0

    c_bell = c_client.get("/api/clinic-portal/notifications?status=unread").json()
    assert any(n["eventType"] == "support_ticket_resolved" for n in c_bell["items"])


def test_super_admin_system_ticket_notifications_link_directly_to_ticket():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0005",
        email="support-links@digiq-test.in",
        clinic_name="DirectLink Diagnostics",
        slug="directlink-diagnostics",
        clinic_type="individual",
    )
    _, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0005", full_name="Vikram Rao"
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)
    c_client, c_hdr = _clinic_login(clinic.phone)
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, _a_hdr = _admin_client(admin_tok, admin_csrf)

    # Patient system ticket: create -> reply -> resolve
    p_create = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "system",
            "categoryKey": "booking_token",
            "subject": "Token PDF download issue",
            "description": "Unable to download token slip on mobile browser.",
        },
    )
    assert p_create.status_code == 201, p_create.text
    p_tkt_id = p_create.json()["ticket"]["id"]

    assert (
        p_client.post(
            f"/api/patient/support/tickets/{p_tkt_id}/replies",
            headers=p_hdr,
            json={"message": "Tested on Chrome mobile and still seeing a blank preview."},
        ).status_code
        == 201
    )
    assert (
        p_client.post(
            f"/api/patient/support/tickets/{p_tkt_id}/resolve",
            headers=p_hdr,
        ).status_code
        == 200
    )

    # Clinic system ticket (non-top-up): create -> reply -> resolve
    c_create = c_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=c_hdr,
        json={
            "categoryKey": "doctor_schedule_setup",
            "subject": "Split shift schedule setup",
            "description": "Need guidance on configuring split morning and evening shifts.",
        },
    )
    assert c_create.status_code == 201, c_create.text
    c_tkt_id = c_create.json()["ticket"]["id"]

    assert (
        c_client.post(
            f"/api/clinic-portal/support/tickets/{c_tkt_id}/replies",
            headers=c_hdr,
            json={"message": "Adding that two doctors share the same OPD room."},
        ).status_code
        == 201
    )
    assert (
        c_client.post(
            f"/api/clinic-portal/support/tickets/{c_tkt_id}/resolve",
            headers=c_hdr,
        ).status_code
        == 200
    )

    notifs_res = a_client.get("/api/admin/notifications?pageSize=50")
    assert notifs_res.status_code == 200, notifs_res.text
    items = notifs_res.json()["items"]

    for ticket_id in (p_tkt_id, c_tkt_id):
        expected_link = f"/support-tickets?ticket={ticket_id}"
        for event_type in (
            "support_ticket_created",
            "support_ticket_replied",
            "support_ticket_resolved",
        ):
            matched = next(
                (
                    n
                    for n in items
                    if n["eventType"] == event_type
                    and (n.get("metadata") or {}).get("ticketId") == ticket_id
                ),
                None,
            )
            assert matched is not None, f"Missing {event_type} notification for ticket {ticket_id}"
            assert matched["metadata"]["linkTarget"] == expected_link


# ---------------------------------------------------------------------------
# 3. Authorization & Ownership Isolation
# ---------------------------------------------------------------------------


def test_support_ticket_authorization_and_isolation():
    # Unauthenticated requests rejected
    anon = TestClient(app)
    assert anon.get("/api/patient/support/tickets").status_code == 401
    assert anon.get("/api/patient/notifications").status_code == 401
    assert anon.get("/api/clinic-portal/support/patient-tickets").status_code == 401
    assert anon.get("/api/admin/support/tickets").status_code == 401

    # Patient A cannot read or reply to Patient B's ticket
    _, p1_tok, p1_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0003", full_name="Patient One"
    )
    _, p2_tok, p2_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0004", full_name="Patient Two"
    )
    p1_client, p1_hdr = _patient_client(p1_tok, p1_csrf)
    p2_client, p2_hdr = _patient_client(p2_tok, p2_csrf)

    tkt = p1_client.post(
        "/api/patient/support/tickets",
        headers=p1_hdr,
        json={
            "targetType": "system",
            "categoryKey": "account_profile",
            "subject": "Private profile inquiry",
            "description": "Need help updating my email address.",
        },
    ).json()["ticket"]

    assert p2_client.get(f"/api/patient/support/tickets/{tkt['id']}").status_code == 404
    assert (
        p2_client.post(
            f"/api/patient/support/tickets/{tkt['id']}/replies",
            headers=p2_hdr,
            json={"message": "Unauthorized reply"},
        ).status_code
        == 404
    )
    assert (
        p2_client.post(
            f"/api/patient/support/tickets/{tkt['id']}/resolve",
            headers=p2_hdr,
        ).status_code
        == 404
    )

    # Invalid category rejected
    bad_cat = p1_client.post(
        "/api/patient/support/tickets",
        headers=p1_hdr,
        json={
            "targetType": "system",
            "categoryKey": "nonexistent_category",
            "subject": "Bad category",
            "description": "Should fail validation cleanly.",
        },
    )
    assert bad_cat.status_code == 400
    assert bad_cat.json()["code"] == "INVALID_CATEGORY"


# ---------------------------------------------------------------------------
# 4. External Email & SMS Alerts + Communication Settings & Logs
# ---------------------------------------------------------------------------


def _set_channel_enabled(channel: str, enabled: bool) -> bool | None:
    db = SessionLocal()
    try:
        row = db.get(CommunicationChannelSetting, channel)
        prev = row.enabled if row is not None else None
        if row is None:
            row = CommunicationChannelSetting(
                channel=channel,
                enabled=enabled,
                config_json="{}",
                secret_json="{}",
            )
            db.add(row)
        else:
            row.enabled = enabled
        db.commit()
        return prev
    finally:
        db.close()


def _restore_channel(channel: str, prev: bool | None) -> None:
    db = SessionLocal()
    try:
        row = db.get(CommunicationChannelSetting, channel)
        if prev is None:
            if row is not None:
                db.delete(row)
        elif row is not None:
            row.enabled = prev
        db.commit()
    finally:
        db.close()


def _set_template_active(channel: str, template_key: str, is_active: bool) -> None:
    db = SessionLocal()
    try:
        ensure_default_templates(db)
        tpl = (
            db.query(CommunicationTemplate)
            .filter(
                CommunicationTemplate.channel == channel,
                CommunicationTemplate.template_key == template_key,
            )
            .first()
        )
        assert tpl is not None
        tpl.is_active = is_active
        db.commit()
    finally:
        db.close()


def test_support_ticket_email_and_sms_alerts_respect_settings_and_log(monkeypatch):
    prev_smtp = _set_channel_enabled("smtp", True)
    prev_sms = _set_channel_enabled("sms", True)
    prev_sms_tpls = {
        key: _set_template_active("sms", key, True)
        for key in ("support_ticket_created", "support_ticket_replied", "support_ticket_resolved")
    }
    sent_emails: list[dict] = []
    sent_sms: list[dict] = []

    def fake_send_email(db, *, template_key, to_email, variables):
        sent_emails.append({"template_key": template_key, "to_email": to_email, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key, to_phone, variables):
        sent_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)

    try:
        clinic = _seed_clinic(
            phone=f"{CLINIC_PHONE_PREFIX}0010",
            email="alerts-clinic@digiq-test.in",
            clinic_name="VitalCare Clinic",
            slug="vitalcare-alerts",
            clinic_type="group",
        )
        branch = _seed_branch(
            clinic_id=clinic.id,
            branch_name="Koramangala",
            login_id="VC-KORA-1",
            is_primary=True,
        )
        # Give branch a distinct email so we verify branch contact precedence
        db = SessionLocal()
        try:
            br_row = db.get(ClinicBranch, branch.id)
            br_row.email = "koramangala@digiq-test.in"
            db.commit()
        finally:
            db.close()

        patient_with_email, p1_tok, p1_csrf = _seed_patient_and_session(
            phone=f"{PATIENT_PHONE_PREFIX}0010",
            full_name="Meera Krishnan",
            email="meera@digiq-test.in",
        )
        patient_phone_only, p2_tok, p2_csrf = _seed_patient_and_session(
            phone=f"{PATIENT_PHONE_PREFIX}0011",
            full_name="Rohan Das",
            email=None,
        )

        p1_client, p1_hdr = _patient_client(p1_tok, p1_csrf)
        p2_client, p2_hdr = _patient_client(p2_tok, p2_csrf)
        c_client, c_hdr = _clinic_login("VC-KORA-1")
        admin_tok, admin_csrf = _create_superadmin_session()
        a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

        # 1. Patient -> Clinic ticket: clinic replies & resolves -> patient gets email + SMS for both
        t1 = p1_client.post(
            "/api/patient/support/tickets",
            headers=p1_hdr,
            json={
                "targetType": "clinic",
                "categoryKey": "queue_wait_time",
                "subject": "Queue moving slowly",
                "description": "Please confirm estimated consultation time.",
                "clinicId": str(clinic.id),
                "branchId": str(branch.id),
            },
        ).json()["ticket"]

        assert (
            c_client.post(
                f"/api/clinic-portal/support/tickets/{t1['id']}/replies",
                headers=c_hdr,
                json={"message": "Your token will be called in 10 minutes."},
            ).status_code
            == 201
        )
        assert (
            c_client.post(
                f"/api/clinic-portal/support/tickets/{t1['id']}/resolve",
                headers=c_hdr,
            ).status_code
            == 200
        )

        from app.services import notification_jobs

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 3
        assert {e["template_key"] for e in sent_emails} == {
            "support_ticket_created",
            "support_ticket_replied",
            "support_ticket_resolved",
        }
        assert all(e["to_email"] == "meera@digiq-test.in" for e in sent_emails)
        assert len(sent_sms) == 3
        assert all(s["to_phone"] == patient_with_email.phone for s in sent_sms)

        # 2. Phone-only patient -> System ticket: Super Admin replies & resolves -> SMS only (no email)
        t2 = p2_client.post(
            "/api/patient/support/tickets",
            headers=p2_hdr,
            json={
                "targetType": "system",
                "categoryKey": "login_otp",
                "subject": "OTP delivery check",
                "description": "Checking OTP route on my mobile.",
            },
        ).json()["ticket"]

        assert (
            a_client.post(
                f"/api/admin/support/tickets/{t2['id']}/replies",
                headers=a_hdr,
                json={"message": "SMS route verified."},
            ).status_code
            == 201
        )
        assert (
            a_client.post(
                f"/api/admin/support/tickets/{t2['id']}/resolve",
                headers=a_hdr,
            ).status_code
            == 200
        )

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 3  # No email sent for phone-only patient
        assert len(sent_sms) == 6
        assert [s["to_phone"] for s in sent_sms[3:]] == [
            patient_phone_only.phone,
            patient_phone_only.phone,
            patient_phone_only.phone,
        ]

        # 3. Clinic branch -> System ticket: Super Admin replies & resolves -> branch email + clinic phone fallback
        t3 = c_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers=c_hdr,
            json={
                "categoryKey": "technical_bug",
                "subject": "TV display refresh lag",
                "description": "Token board lags by 30 seconds.",
            },
        ).json()["ticket"]

        assert (
            a_client.post(
                f"/api/admin/support/tickets/{t3['id']}/replies",
                headers=a_hdr,
                json={"message": "We pushed a fix for board polling."},
            ).status_code
            == 201
        )
        assert (
            a_client.post(
                f"/api/admin/support/tickets/{t3['id']}/resolve",
                headers=a_hdr,
            ).status_code
            == 200
        )

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 6
        assert [e["to_email"] for e in sent_emails[3:]] == [
            "koramangala@digiq-test.in",
            "koramangala@digiq-test.in",
            "koramangala@digiq-test.in",
        ]
        assert len(sent_sms) == 9
        assert [s["to_phone"] for s in sent_sms[6:]] == [clinic.phone, clinic.phone, clinic.phone]

        # Verify Communication Logs via Super Admin API
        logs_res = a_client.get("/api/communication-logs?pageSize=50")
        assert logs_res.status_code == 200
        support_logs = [
            item
            for item in logs_res.json()["items"]
            if item["templateKey"] in ("support_ticket_replied", "support_ticket_resolved")
        ]
        assert len(support_logs) == 10  # 4 email + 6 sms
        assert all(item["status"] == "sent" for item in support_logs)
        assert any(item["ownerType"] == "patient" and item["channel"] == "email" for item in support_logs)
        assert any(item["ownerType"] == "patient" and item["channel"] == "sms" for item in support_logs)
        assert any(item["ownerType"] == "clinic" and item["channel"] == "email" for item in support_logs)
        assert any(item["ownerType"] == "clinic" and item["channel"] == "sms" for item in support_logs)
    finally:
        for key, prev in prev_sms_tpls.items():
            if prev is not None:
                _set_template_active("sms", key, prev)
        _restore_channel("smtp", prev_smtp)
        _restore_channel("sms", prev_sms)


def test_support_ticket_alerts_skip_disabled_channels_and_log_failures(monkeypatch):
    prev_smtp = _set_channel_enabled("smtp", False)
    prev_sms = _set_channel_enabled("sms", False)
    email_calls: list[str] = []
    sms_calls: list[str] = []

    def fake_send_email(db, *, template_key, to_email, variables):
        email_calls.append(to_email)
        return DeliveryResult(attempted=True, sent=False, reason="SMTP connection refused")

    def fake_send_sms(db, *, template_key, to_phone, variables):
        sms_calls.append(to_phone)
        raise RuntimeError("Gateway timeout")

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)

    try:
        patient, p_tok, p_csrf = _seed_patient_and_session(
            phone=f"{PATIENT_PHONE_PREFIX}0012",
            full_name="Kavya Sharma",
            email="kavya@digiq-test.in",
        )
        p_client, p_hdr = _patient_client(p_tok, p_csrf)
        admin_tok, admin_csrf = _create_superadmin_session()
        a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

        tkt = p_client.post(
            "/api/patient/support/tickets",
            headers=p_hdr,
            json={
                "targetType": "system",
                "categoryKey": "notifications",
                "subject": "Alert settings test",
                "description": "Testing disabled vs enabled channel behavior.",
            },
        ).json()["ticket"]

        # With both SMTP & SMS disabled: reply succeeds, no external calls, no comm logs
        res1 = a_client.post(
            f"/api/admin/support/tickets/{tkt['id']}/replies",
            headers=a_hdr,
            json={"message": "Reply while channels disabled."},
        )
        assert res1.status_code == 201
        from app.services import notification_jobs

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert email_calls == []
        assert sms_calls == []

        db = SessionLocal()
        try:
            count_disabled = (
                db.query(CommunicationLog)
                .filter(CommunicationLog.template_key == "support_ticket_replied")
                .count()
            )
            assert count_disabled == 0
        finally:
            db.close()

        # Enable both channels, but deactivate email resolved template -> only SMS attempted;
        # SMS raises RuntimeError -> resolve still succeeds (200) and failure is logged
        _set_channel_enabled("smtp", True)
        _set_channel_enabled("sms", True)
        prev_sms_resolved = _set_template_active("sms", "support_ticket_resolved", True)
        _set_template_active("email", "support_ticket_resolved", False)

        res2 = a_client.post(
            f"/api/admin/support/tickets/{tkt['id']}/resolve",
            headers=a_hdr,
        )
        assert res2.status_code == 200
        assert res2.json()["ticket"]["status"] == "resolved"
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert email_calls == []  # Skipped because email template is inactive
        assert sms_calls == [patient.phone]

        db = SessionLocal()
        try:
            failed_logs = (
                db.query(CommunicationLog)
                .filter(CommunicationLog.template_key == "support_ticket_resolved")
                .all()
            )
            assert len(failed_logs) == 1
            assert failed_logs[0].channel == "sms"
            assert failed_logs[0].status == "failed"
            assert "Gateway timeout" in (failed_logs[0].error_message or "")
        finally:
            db.close()
    finally:
        if "prev_sms_resolved" in locals() and prev_sms_resolved is not None:
            _set_template_active("sms", "support_ticket_resolved", prev_sms_resolved)
        _set_template_active("email", "support_ticket_resolved", True)
        _restore_channel("smtp", prev_smtp)
        _restore_channel("sms", prev_sms)


# ---------------------------------------------------------------------------
# 5. Clinic Support Unread Admin Reply Count & Branch-Scoped Read Clearing
# ---------------------------------------------------------------------------


def test_clinic_support_unread_admin_replies_and_branch_scoping():
    # Unauthenticated request rejected
    anon = TestClient(app)
    assert anon.get("/api/clinic-portal/support/unread-count").status_code == 401

    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0020",
        email="support-unread-grp@digiq-test.in",
        clinic_name="UnreadBadge Group",
        slug="unreadbadge-support-grp",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic.id, branch_name="HSR Layout", login_id="UB-HSR-1", is_primary=True
    )
    branch_b = _seed_branch(
        clinic_id=clinic.id, branch_name="Marathahalli", login_id="UB-MAR-2", is_primary=False
    )

    patient, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0020", full_name="Neha Kulkarni"
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)
    ba_client, ba_hdr = _clinic_login("UB-HSR-1")
    bb_client, bb_hdr = _clinic_login("UB-MAR-2")
    grp_client, _grp_hdr = _clinic_login(clinic.phone)
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

    # Initial unread counts are 0
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert bb_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert grp_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}

    # Incoming patient query to Branch A does NOT affect clinic support unread count
    pt_res = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "queue_wait_time",
            "subject": "Waiting room question",
            "description": "Is parking available near the reception gate?",
            "clinicId": str(clinic.id),
            "branchId": str(branch_a.id),
        },
    )
    assert pt_res.status_code == 201, pt_res.text
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert grp_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}

    # Branch A and Branch B each raise a system ticket
    tkt_a = ba_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=ba_hdr,
        json={
            "categoryKey": "queue_token_system",
            "subject": "Branch A kiosk printer",
            "description": "Thermal printer needs paper size adjustment.",
        },
    ).json()["ticket"]
    tkt_b = bb_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=bb_hdr,
        json={
            "categoryKey": "technical_bug",
            "subject": "Branch B display refresh",
            "description": "OPD screen refreshes slowly after token call.",
        },
    ).json()["ticket"]

    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert bb_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}

    # Super Admin sends two replies to Branch A's ticket and one reply to Branch B's ticket
    assert (
        a_client.post(
            f"/api/admin/support/tickets/{tkt_a['id']}/replies",
            headers=a_hdr,
            json={"message": "Please share the printer model number."},
        ).status_code
        == 201
    )
    assert (
        a_client.post(
            f"/api/admin/support/tickets/{tkt_a['id']}/replies",
            headers=a_hdr,
            json={"message": "We also enabled 80mm layout on your account."},
        ).status_code
        == 201
    )
    assert (
        a_client.post(
            f"/api/admin/support/tickets/{tkt_b['id']}/replies",
            headers=a_hdr,
            json={"message": "Please clear browser cache on the OPD display."},
        ).status_code
        == 201
    )

    # Branch A sees 2, Branch B sees 1, Group sees 3
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 2}
    assert bb_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 1}
    assert grp_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 3}

    # System tickets list includes per-ticket unreadAdminReplyCount and summary.unreadAdminReplies
    ba_list = ba_client.get("/api/clinic-portal/support/system-tickets").json()
    assert ba_list["summary"]["unreadAdminReplies"] == 2
    assert len(ba_list["tickets"]) == 1
    assert ba_list["tickets"][0]["unreadAdminReplyCount"] == 2
    prev_updated_at = ba_list["tickets"][0]["updatedAt"]

    # Opening Branch A's ticket marks Branch A's admin replies as read without touching Branch B
    ba_detail = ba_client.get(f"/api/clinic-portal/support/tickets/{tkt_a['id']}").json()["ticket"]
    assert ba_detail["unreadAdminReplyCount"] == 0
    assert ba_detail["updatedAt"] == prev_updated_at
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert bb_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 1}
    assert grp_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 1}

    # Super Admin sends a follow-up on Branch A -> Branch A unread becomes 1; replying clears it
    assert (
        a_client.post(
            f"/api/admin/support/tickets/{tkt_a['id']}/replies",
            headers=a_hdr,
            json={"message": "Did the 80mm layout fix the issue?"},
        ).status_code
        == 201
    )
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 1}

    ba_reply = ba_client.post(
        f"/api/clinic-portal/support/tickets/{tkt_a['id']}/replies",
        headers=ba_hdr,
        json={"message": "Yes, prints cleanly now!"},
    )
    assert ba_reply.status_code == 201, ba_reply.text
    assert ba_reply.json()["ticket"]["unreadAdminReplyCount"] == 0
    assert ba_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}

    # Branch B resolving its ticket clears its unread count to 0 (without needing to GET detail first)
    bb_resolve = bb_client.post(
        f"/api/clinic-portal/support/tickets/{tkt_b['id']}/resolve",
        headers=bb_hdr,
    )
    assert bb_resolve.status_code == 200, bb_resolve.text
    assert bb_resolve.json()["ticket"]["unreadAdminReplyCount"] == 0
    assert bb_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}
    assert grp_client.get("/api/clinic-portal/support/unread-count").json() == {"unreadCount": 0}


# ---------------------------------------------------------------------------
# 5. Super Admin & Scoped Admin Access to Clinic-Directed Patient Tickets
# ---------------------------------------------------------------------------


def test_super_admin_lists_replies_resolves_and_scopes_clinic_directed_patient_tickets():
    clinic_a = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0021",
        email="support-scope-a@digiq-test.in",
        clinic_name="Lotus Multispeciality",
        slug="lotus-multispeciality-support",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic_a.id,
        branch_name="Jayanagar",
        login_id="LM-JAYA-1",
        is_primary=True,
    )
    clinic_b = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0022",
        email="support-scope-b@digiq-test.in",
        clinic_name="Horizon Dental Care",
        slug="horizon-dental-support",
        clinic_type="individual",
    )

    _, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0021",
        full_name="Ananya Verma",
        email="ananya@digiq-test.in",
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)
    ba_client, _ba_hdr = _clinic_login("LM-JAYA-1")
    ca_client, ca_hdr = _clinic_login(clinic_a.phone)
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

    scoped_tok, scoped_csrf = _create_scoped_admin_session([clinic_a.id], suffix="clinic-a")
    sa_client, sa_hdr = _admin_client(scoped_tok, scoped_csrf)

    # 1. Admin metadata includes patientToClinic, patientToSystem, and clinicToSystem
    meta_res = a_client.get("/api/admin/support/meta")
    assert meta_res.status_code == 200, meta_res.text
    cats = meta_res.json()["categories"]
    assert any(c["key"] == "queue_wait_time" for c in cats["patientToClinic"])
    assert any(c["key"] == "login_otp" for c in cats["patientToSystem"])
    assert any(c["key"] == "queue_token_system" for c in cats["clinicToSystem"])

    baseline = a_client.get("/api/admin/support/tickets").json()["summary"]

    # Create: (1) Patient -> Clinic A (Branch A), (2) Patient -> Clinic B, (3) Patient -> System, (4) Clinic A -> System
    p_to_a = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "queue_wait_time",
            "subject": "Waiting room delay at Lotus",
            "description": "Token T-12 has been waiting 40 minutes at Jayanagar branch.",
            "clinicId": str(clinic_a.id),
            "branchId": str(branch_a.id),
        },
    ).json()["ticket"]

    p_to_b = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "doctor_availability",
            "subject": "Dentist reschedule confirmation",
            "description": "Checking if Dr. Rao is available in the afternoon slot.",
            "clinicId": str(clinic_b.id),
        },
    ).json()["ticket"]

    p_to_sys = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "system",
            "categoryKey": "login_otp",
            "subject": "OTP delay during login",
            "description": "Login OTP arrived after 2 minutes.",
        },
    ).json()["ticket"]

    c_to_sys = ca_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=ca_hdr,
        json={
            "categoryKey": "queue_token_system",
            "subject": "Display board sync question",
            "description": "Checking token display refresh interval.",
        },
    ).json()["ticket"]

    # 2. Super Admin All & Patients tabs include clinic-directed patient tickets + accurate KPI summary
    all_res = a_client.get("/api/admin/support/tickets?pageSize=100").json()
    assert all_res["summary"]["total"] == baseline["total"] + 4
    assert all_res["summary"]["open"] == baseline["open"] + 4
    assert all_res["summary"]["fromPatients"] == baseline["fromPatients"] + 3
    assert all_res["summary"]["fromClinics"] == baseline["fromClinics"] + 1
    all_ids = {t["id"] for t in all_res["items"]}
    assert {p_to_a["id"], p_to_b["id"], p_to_sys["id"], c_to_sys["id"]}.issubset(all_ids)

    patients_res = a_client.get("/api/admin/support/tickets?source=patient&pageSize=100").json()
    patient_ids = {t["id"] for t in patients_res["items"]}
    assert {p_to_a["id"], p_to_b["id"], p_to_sys["id"]}.issubset(patient_ids)
    assert c_to_sys["id"] not in patient_ids
    lotus_row = next(t for t in patients_res["items"] if t["id"] == p_to_a["id"])
    assert lotus_row["targetType"] == "clinic"
    assert lotus_row["target"]["clinicName"] == "Lotus Multispeciality"
    assert lotus_row["target"]["branchName"] == "Jayanagar"

    # Category filter & search by target clinic name work for clinic-directed patient tickets
    by_cat = a_client.get("/api/admin/support/tickets?source=patient&category=queue_wait_time").json()
    assert any(t["id"] == p_to_a["id"] for t in by_cat["items"])
    assert all(t["categoryKey"] == "queue_wait_time" for t in by_cat["items"])

    by_clinic_search = a_client.get("/api/admin/support/tickets?search=Horizon+Dental").json()
    assert any(t["id"] == p_to_b["id"] for t in by_clinic_search["items"])

    # 3. Clinic-scoped admin sees ONLY Clinic A tickets (patient->Clinic A + Clinic A->system)
    scoped_list = sa_client.get("/api/admin/support/tickets?pageSize=100").json()
    scoped_ids = {t["id"] for t in scoped_list["items"]}
    assert scoped_ids == {p_to_a["id"], c_to_sys["id"]}
    assert scoped_list["summary"]["total"] == 2
    assert scoped_list["summary"]["fromPatients"] == 1
    assert scoped_list["summary"]["fromClinics"] == 1

    # Scoped admin is blocked (403) from Clinic B's clinic-directed ticket and system-targeted patient ticket
    for forbidden_id in (p_to_b["id"], p_to_sys["id"]):
        assert sa_client.get(f"/api/admin/support/tickets/{forbidden_id}").status_code == 403
        reply_403 = sa_client.post(
            f"/api/admin/support/tickets/{forbidden_id}/replies",
            headers=sa_hdr,
            json={"message": "Should be denied"},
        )
        assert reply_403.status_code == 403
        assert reply_403.json()["code"] == "CLINIC_OUT_OF_SCOPE"
        assert (
            sa_client.post(
                f"/api/admin/support/tickets/{forbidden_id}/resolve",
                headers=sa_hdr,
            ).status_code
            == 403
        )

    # Scoped admin CAN open Clinic A's clinic-directed patient ticket
    scoped_detail = sa_client.get(f"/api/admin/support/tickets/{p_to_a['id']}")
    assert scoped_detail.status_code == 200
    assert scoped_detail.json()["ticket"]["target"]["clinicName"] == "Lotus Multispeciality"

    # 4. Super Admin opens, replies to, and resolves clinic-directed patient ticket -> notifies patient & clinic branch
    detail_res = a_client.get(f"/api/admin/support/tickets/{p_to_a['id']}")
    assert detail_res.status_code == 200
    assert detail_res.json()["ticket"]["id"] == p_to_a["id"]

    reply_res = a_client.post(
        f"/api/admin/support/tickets/{p_to_a['id']}/replies",
        headers=a_hdr,
        json={"message": "We coordinated with Lotus Jayanagar reception; your token is next."},
    )
    assert reply_res.status_code == 201, reply_res.text
    assert reply_res.json()["ticket"]["status"] == "replied"
    assert reply_res.json()["ticket"]["replies"][-1]["senderType"] == "super_admin"

    # Summary counts update to reflect replied status
    after_reply = a_client.get("/api/admin/support/tickets").json()["summary"]
    assert after_reply["replied"] == baseline["replied"] + 1
    assert after_reply["open"] == baseline["open"] + 3

    resolve_res = a_client.post(
        f"/api/admin/support/tickets/{p_to_a['id']}/resolve",
        headers=a_hdr,
    )
    assert resolve_res.status_code == 200, resolve_res.text
    assert resolve_res.json()["ticket"]["status"] == "resolved"
    assert resolve_res.json()["ticket"]["resolvedByType"] == "super_admin"

    after_resolve = a_client.get("/api/admin/support/tickets").json()["summary"]
    assert after_resolve["resolved"] == baseline["resolved"] + 1

    # Patient received reply and resolved notifications
    p_notifs = p_client.get("/api/patient/notifications?status=unread").json()["items"]
    p_events = {
        n["eventType"]
        for n in p_notifs
        if (n.get("metadata") or {}).get("ticketId") == p_to_a["id"]
    }
    assert {"support_ticket_replied", "support_ticket_resolved"}.issubset(p_events)

    # Target clinic branch received reply and resolved notifications
    ba_notifs = ba_client.get("/api/clinic-portal/notifications?status=unread").json()["items"]
    ba_events = {
        n["eventType"]
        for n in ba_notifs
        if (n.get("metadata") or {}).get("ticketId") == p_to_a["id"]
    }
    assert {"support_ticket_replied", "support_ticket_resolved"}.issubset(ba_events)


# ---------------------------------------------------------------------------
# 6. Reopening Resolved Tickets (Patient, Clinic, Super Admin) & Permissions
# ---------------------------------------------------------------------------


def test_reopen_resolved_tickets_across_patient_clinic_and_admin_flows():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0020",
        email="reopen-clinic@digiq-test.in",
        clinic_name="ReopenCare Group",
        slug="reopencare-group",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic.id, branch_name="HSR Layout", login_id="RC-HSR-1", is_primary=True
    )
    _, p_tok, p_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0020", full_name="Meera Krishnan", email="meera@test.in"
    )
    p_client, p_hdr = _patient_client(p_tok, p_csrf)
    ba_client, ba_hdr = _clinic_login("RC-HSR-1")
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

    # 1. Patient-to-Clinic ticket: resolve -> patient reopens -> replies work -> clinic resolves & reopens
    p2c = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "queue_wait_time",
            "subject": "Follow-up on token queue",
            "description": "Initial question about morning queue delay.",
            "clinicId": str(clinic.id),
            "branchId": str(branch_a.id),
        },
    ).json()["ticket"]

    assert (
        p_client.post(f"/api/patient/support/tickets/{p2c['id']}/resolve", headers=p_hdr).status_code
        == 200
    )
    # Blocked while resolved
    assert (
        ba_client.post(
            f"/api/clinic-portal/support/tickets/{p2c['id']}/replies",
            headers=ba_hdr,
            json={"message": "Should fail while resolved"},
        ).status_code
        == 400
    )

    # Patient reopens ticket
    reopened_p = p_client.post(
        f"/api/patient/support/tickets/{p2c['id']}/reopen", headers=p_hdr
    )
    assert reopened_p.status_code == 200, reopened_p.text
    tkt = reopened_p.json()["ticket"]
    assert tkt["status"] == "open"
    assert tkt["resolvedAt"] is None
    assert tkt["resolvedByType"] is None
    assert tkt["resolvedByLabel"] is None

    # Clinic receives in-app notification for reopen
    ba_notifs = ba_client.get("/api/clinic-portal/notifications?status=unread").json()["items"]
    assert any(
        n["eventType"] == "support_ticket_reopened"
        and (n.get("metadata") or {}).get("ticketId") == p2c["id"]
        and (n.get("metadata") or {}).get("linkTarget") == "/clinic-portal/support"
        for n in ba_notifs
    )

    # Both parties can immediately reply after reopen
    c_reply = ba_client.post(
        f"/api/clinic-portal/support/tickets/{p2c['id']}/replies",
        headers=ba_hdr,
        json={"message": "We are checking your token slot now."},
    )
    assert c_reply.status_code == 201
    assert c_reply.json()["ticket"]["status"] == "replied"

    # Idempotency: reopening a non-resolved ('replied') ticket keeps status unchanged
    idem = p_client.post(f"/api/patient/support/tickets/{p2c['id']}/reopen", headers=p_hdr)
    assert idem.status_code == 200
    assert idem.json()["ticket"]["status"] == "replied"

    p_reply = p_client.post(
        f"/api/patient/support/tickets/{p2c['id']}/replies",
        headers=p_hdr,
        json={"message": "Thank you for checking!"},
    )
    assert p_reply.status_code == 201
    assert p_reply.json()["ticket"]["status"] == "open"

    # Clinic resolves then reopens -> Patient receives in-app notification with direct ticket link
    assert (
        ba_client.post(
            f"/api/clinic-portal/support/tickets/{p2c['id']}/resolve", headers=ba_hdr
        ).status_code
        == 200
    )
    reopened_c = ba_client.post(
        f"/api/clinic-portal/support/tickets/{p2c['id']}/reopen", headers=ba_hdr
    )
    assert reopened_c.status_code == 200, reopened_c.text
    assert reopened_c.json()["ticket"]["status"] == "open"
    assert reopened_c.json()["ticket"]["resolvedAt"] is None

    p_notifs = p_client.get("/api/patient/notifications?status=unread").json()["items"]
    assert any(
        n["eventType"] == "support_ticket_reopened"
        and (n.get("metadata") or {}).get("ticketId") == p2c["id"]
        and (n.get("metadata") or {}).get("linkTarget")
        == f"/my-tokens?tab=support&ticket={p2c['id']}"
        for n in p_notifs
    )

    # 2. Patient-to-System ticket: Super Admin resolves -> reopens -> replies work
    p2s = p_client.post(
        "/api/patient/support/tickets",
        headers=p_hdr,
        json={
            "targetType": "system",
            "categoryKey": "login_otp",
            "subject": "OTP delivery intermittent",
            "description": "Sometimes OTP takes more than a minute.",
        },
    ).json()["ticket"]

    assert (
        a_client.post(f"/api/admin/support/tickets/{p2s['id']}/resolve", headers=a_hdr).status_code
        == 200
    )
    reopened_a = a_client.post(
        f"/api/admin/support/tickets/{p2s['id']}/reopen", headers=a_hdr
    )
    assert reopened_a.status_code == 200, reopened_a.text
    assert reopened_a.json()["ticket"]["status"] == "open"
    assert reopened_a.json()["ticket"]["resolvedAt"] is None

    p_notifs2 = p_client.get("/api/patient/notifications?status=unread").json()["items"]
    assert any(
        n["eventType"] == "support_ticket_reopened"
        and (n.get("metadata") or {}).get("ticketId") == p2s["id"]
        and (n.get("metadata") or {}).get("linkTarget")
        == f"/my-tokens?tab=support&ticket={p2s['id']}"
        for n in p_notifs2
    )

    assert (
        a_client.post(
            f"/api/admin/support/tickets/{p2s['id']}/replies",
            headers=a_hdr,
            json={"message": "Reopening to confirm OTP speed after gateway tweak."},
        ).status_code
        == 201
    )

    # 3. Clinic-to-System ticket: Super Admin resolves -> Clinic reopens -> Super Admin notified
    c2s = ba_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=ba_hdr,
        json={
            "categoryKey": "queue_token_system",
            "subject": "TV display refresh lag",
            "description": "Queue display lags by 15 seconds on clinic lobby TV.",
        },
    ).json()["ticket"]

    assert (
        a_client.post(f"/api/admin/support/tickets/{c2s['id']}/resolve", headers=a_hdr).status_code
        == 200
    )
    reopened_c2s = ba_client.post(
        f"/api/clinic-portal/support/tickets/{c2s['id']}/reopen", headers=ba_hdr
    )
    assert reopened_c2s.status_code == 200, reopened_c2s.text
    assert reopened_c2s.json()["ticket"]["status"] == "open"

    admin_notifs = a_client.get("/api/admin/notifications?pageSize=50").json()["items"]
    assert any(
        n["eventType"] == "support_ticket_reopened"
        and (n.get("metadata") or {}).get("ticketId") == c2s["id"]
        and (n.get("metadata") or {}).get("linkTarget") == f"/support-tickets?ticket={c2s['id']}"
        for n in admin_notifs
    )

    # Super Admin resolves again and reopens -> Clinic receives reopen notification
    assert (
        a_client.post(f"/api/admin/support/tickets/{c2s['id']}/resolve", headers=a_hdr).status_code
        == 200
    )
    assert (
        a_client.post(f"/api/admin/support/tickets/{c2s['id']}/reopen", headers=a_hdr).status_code
        == 200
    )
    ba_notifs2 = ba_client.get("/api/clinic-portal/notifications?status=unread").json()["items"]
    assert any(
        n["eventType"] == "support_ticket_reopened"
        and (n.get("metadata") or {}).get("ticketId") == c2s["id"]
        and (n.get("metadata") or {}).get("linkTarget") == "/clinic-portal/support"
        for n in ba_notifs2
    )


def test_reopen_ticket_authorization_and_permission_enforcement():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0021",
        email="reopen-auth@digiq-test.in",
        clinic_name="AuthScope Clinic",
        slug="authscope-reopen",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic.id, branch_name="Branch A", login_id="AS-BA-1", is_primary=True
    )
    _branch_b = _seed_branch(
        clinic_id=clinic.id, branch_name="Branch B", login_id="AS-BB-2", is_primary=False
    )
    _, p1_tok, p1_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0021", full_name="Owner Patient"
    )
    _, p2_tok, p2_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0022", full_name="Other Patient"
    )
    p1_client, p1_hdr = _patient_client(p1_tok, p1_csrf)
    p2_client, p2_hdr = _patient_client(p2_tok, p2_csrf)
    bb_client, bb_hdr = _clinic_login("AS-BB-2")

    p2c = p1_client.post(
        "/api/patient/support/tickets",
        headers=p1_hdr,
        json={
            "targetType": "clinic",
            "categoryKey": "appointment_slot",
            "subject": "Scoped clinic ticket",
            "description": "Testing cross-branch and cross-patient reopen isolation.",
            "clinicId": str(clinic.id),
            "branchId": str(branch_a.id),
        },
    ).json()["ticket"]
    assert (
        p1_client.post(
            f"/api/patient/support/tickets/{p2c['id']}/resolve", headers=p1_hdr
        ).status_code
        == 200
    )

    p2s = p1_client.post(
        "/api/patient/support/tickets",
        headers=p1_hdr,
        json={
            "targetType": "system",
            "categoryKey": "account_profile",
            "subject": "System ticket for RBAC test",
            "description": "Testing support_tickets status permission enforcement.",
        },
    ).json()["ticket"]
    assert (
        p1_client.post(
            f"/api/patient/support/tickets/{p2s['id']}/resolve", headers=p1_hdr
        ).status_code
        == 200
    )

    # Unauthenticated reopen requests are rejected
    anon = TestClient(app)
    assert anon.post(f"/api/patient/support/tickets/{p2c['id']}/reopen").status_code == 401
    assert anon.post(f"/api/clinic-portal/support/tickets/{p2c['id']}/reopen").status_code == 401
    assert anon.post(f"/api/admin/support/tickets/{p2s['id']}/reopen").status_code == 401

    # Cross-patient reopen -> 404
    assert (
        p2_client.post(
            f"/api/patient/support/tickets/{p2c['id']}/reopen", headers=p2_hdr
        ).status_code
        == 404
    )

    # Cross-branch reopen -> 404
    assert (
        bb_client.post(
            f"/api/clinic-portal/support/tickets/{p2c['id']}/reopen", headers=bb_hdr
        ).status_code
        == 404
    )

    # Admin without support_tickets/status permission -> 403
    db = SessionLocal()
    created_role_id = None
    created_admin_id = None
    try:
        role = AdminRole(
            role_name="support_viewer_no_status_test",
            description="Can view and reply to tickets but cannot resolve/reopen",
        )
        db.add(role)
        db.flush()
        created_role_id = role.id
        db.add(
            AdminRolePermission(
                role_id=role.id,
                module_key="support_tickets",
                can_view=True,
                can_add=False,
                can_edit=True,
                can_status=False,
                can_download=False,
            )
        )
        limited_admin = AdminUser(
            name="Limited Support Agent",
            email="limited-reopen-test@digiq.local",
            password_hash=hash_password(STRONG_PW),
            role_id=role.id,
            status="active",
        )
        db.add(limited_admin)
        db.flush()
        created_admin_id = limited_admin.id

        raw_token = generate_session_token()
        csrf_token = generate_csrf_token()
        db.add(
            AdminSession(
                admin_user_id=limited_admin.id,
                session_token_hash=hash_session_token(raw_token),
                csrf_token=csrf_token,
                device_name="pytest",
                browser="pytest",
                operating_system="Linux",
                ip_address="127.0.0.1",
                expires_at=utcnow() + timedelta(hours=2),
                status="active",
            )
        )
        db.commit()

        limited_client, limited_hdr = _admin_client(raw_token, csrf_token)
        assert limited_client.get(f"/api/admin/support/tickets/{p2s['id']}").status_code == 200
        assert (
            limited_client.post(
                f"/api/admin/support/tickets/{p2s['id']}/reopen", headers=limited_hdr
            ).status_code
            == 403
        )
    finally:
        if created_admin_id is not None:
            db.execute(delete(AdminSession).where(AdminSession.admin_user_id == created_admin_id))
            db.execute(delete(AdminUser).where(AdminUser.id == created_admin_id))
        if created_role_id is not None:
            db.execute(
                delete(AdminRolePermission).where(AdminRolePermission.role_id == created_role_id)
            )
            db.execute(delete(AdminRole).where(AdminRole.id == created_role_id))
        db.commit()
        db.close()


def test_plan_switch_ticket_metadata_and_admin_direct_plan_assignment():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}9101",
        email="plan-switch-ticket@digiq.local",
        clinic_name="Plan Switch Test Clinic",
        slug="plan-switch-test-clinic",
    )

    db = SessionLocal()
    created_plan_ids = []
    created_role_id = None
    created_admin_id = None
    try:
        current_plan = SubscriptionPlan(
            name="Starter Plan Switch Test",
            plan_code="STR-SWT-TEST",
            target_type="both",
            pricing_model="fixed_monthly_quota",
            billing_cycle="monthly",
            currency="INR",
            base_amount=999,
            monthly_sms_quota=500,
            monthly_email_quota=1000,
            status="active",
        )
        target_plan = SubscriptionPlan(
            name="Pro Plan Switch Test",
            plan_code="PRO-SWT-TEST",
            target_type="both",
            pricing_model="fixed_monthly_quota",
            billing_cycle="quarterly",
            currency="INR",
            base_amount=4999,
            monthly_sms_quota=3000,
            monthly_email_quota=10000,
            status="active",
        )
        inactive_plan = SubscriptionPlan(
            name="Archived Plan Switch Test",
            plan_code="ARC-SWT-TEST",
            target_type="both",
            pricing_model="per_patient_tiered",
            billing_cycle="monthly",
            currency="INR",
            base_amount=0,
            status="inactive",
        )
        db.add_all([current_plan, target_plan, inactive_plan])
        db.flush()
        created_plan_ids = [current_plan.id, target_plan.id, inactive_plan.id]

        db_clinic = db.get(ClinicRegistration, clinic.id)
        assert db_clinic is not None
        db_clinic.subscription_plan_id = current_plan.id
        db_clinic.trial_status = "active"
        db.commit()

        current_plan_id = str(current_plan.id)
        target_plan_id = str(target_plan.id)
        inactive_plan_id = str(inactive_plan.id)
    finally:
        db.close()

    try:
        c_client, c_hdr = _clinic_login(clinic.phone)
        a_tok, a_csrf = _create_superadmin_session()
        a_client, a_hdr = _admin_client(a_tok, a_csrf)

        # Inactive plan ID is rejected when raising ticket
        r_inactive = c_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers=c_hdr,
            json={
                "categoryKey": "onboarding_billing",
                "subject": "Plan Switch Request: Archived Plan",
                "description": "Please switch us to the archived plan.",
                "requestedPlanId": inactive_plan_id,
                "planRequestType": "plan_switch",
            },
        )
        assert r_inactive.status_code == 400
        assert r_inactive.json()["code"] == "PLAN_INACTIVE"

        # Regular system ticket without requestedPlanId has planRequest=None
        r_plain = c_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers=c_hdr,
            json={
                "categoryKey": "other",
                "subject": "General billing question",
                "description": "Can we receive GST invoices via email?",
            },
        )
        assert r_plain.status_code == 201, r_plain.text
        plain_ticket = r_plain.json()["ticket"]
        assert plain_ticket["planRequest"] is None

        # Assigning a plan on a non-plan ticket without explicit planId returns 400
        r_non_plan = a_client.post(
            f"/api/admin/support/tickets/{plain_ticket['id']}/assign-plan",
            headers=a_hdr,
            json={},
        )
        assert r_non_plan.status_code == 400
        assert r_non_plan.json()["code"] == "NOT_A_PLAN_TICKET"

        # Clinic raises a plan-switch ticket with structured requestedPlanId metadata
        r_create = c_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers=c_hdr,
            json={
                "categoryKey": "onboarding_billing",
                "subject": "Plan Switch Request: Pro Plan Switch Test (PRO-SWT-TEST) (Quarterly)",
                "description": "We would like to switch our clinic to the Pro Plan Switch Test plan.",
                "requestedPlanId": target_plan_id,
                "planRequestType": "plan_switch",
            },
        )
        assert r_create.status_code == 201, r_create.text
        ticket = r_create.json()["ticket"]
        plan_req = ticket["planRequest"]
        assert plan_req is not None
        assert plan_req["requestType"] == "plan_switch"
        assert plan_req["requestedPlanId"] == target_plan_id
        assert plan_req["requestedPlanName"] == "Pro Plan Switch Test"
        assert plan_req["requestedPlanCode"] == "PRO-SWT-TEST"
        assert plan_req["billingCycle"] == "quarterly"
        assert plan_req["pricingModel"] == "fixed_monthly_quota"
        assert plan_req["baseAmount"] == 4999.0
        assert plan_req["monthlySmsQuota"] == 3000
        assert plan_req["monthlyEmailQuota"] == 10000
        assert plan_req["currentPlanId"] == current_plan_id
        assert plan_req["currentPlanName"] == "Starter Plan Switch Test"
        assert plan_req["clinicCurrentPlanId"] == current_plan_id
        assert plan_req["status"] == "pending"

        # Super Admin sees planRequest in ticket list and detail
        r_detail = a_client.get(f"/api/admin/support/tickets/{ticket['id']}")
        assert r_detail.status_code == 200
        assert r_detail.json()["ticket"]["planRequest"]["requestedPlanId"] == target_plan_id

        # Admin without clinics:edit permission gets 403
        db = SessionLocal()
        try:
            role = AdminRole(
                role_name="support_no_clinic_edit_plan_test",
                description="Can view tickets but cannot edit clinics",
            )
            db.add(role)
            db.flush()
            created_role_id = role.id
            db.add(
                AdminRolePermission(
                    role_id=role.id,
                    module_key="support_tickets",
                    can_view=True,
                    can_add=False,
                    can_edit=True,
                    can_status=True,
                    can_download=False,
                )
            )
            limited_admin = AdminUser(
                name="Support Only Admin",
                email="support-no-plan-assign@digiq.local",
                password_hash=hash_password(STRONG_PW),
                role_id=role.id,
                status="active",
            )
            db.add(limited_admin)
            db.flush()
            created_admin_id = limited_admin.id
            raw_tok = generate_session_token()
            csrf_tok = generate_csrf_token()
            db.add(
                AdminSession(
                    admin_user_id=limited_admin.id,
                    session_token_hash=hash_session_token(raw_tok),
                    csrf_token=csrf_tok,
                    device_name="pytest",
                    browser="pytest",
                    operating_system="Linux",
                    ip_address="127.0.0.1",
                    expires_at=utcnow() + timedelta(hours=2),
                    status="active",
                )
            )
            db.commit()
            limited_client, limited_hdr = _admin_client(raw_tok, csrf_tok)
            r_forbid = limited_client.post(
                f"/api/admin/support/tickets/{ticket['id']}/assign-plan",
                headers=limited_hdr,
                json={"resolveTicket": True},
            )
            assert r_forbid.status_code == 403
        finally:
            db.close()

        # Super Admin assigns the requested plan directly from the ticket (reply + resolve)
        r_assign = a_client.post(
            f"/api/admin/support/tickets/{ticket['id']}/assign-plan",
            headers=a_hdr,
            json={
                "replyMessage": "Switched your clinic to Pro Plan Switch Test.",
                "resolveTicket": True,
            },
        )
        assert r_assign.status_code == 200, r_assign.text
        assign_body = r_assign.json()
        updated_ticket = assign_body["ticket"]
        assert updated_ticket["status"] == "resolved"
        assert len(updated_ticket["replies"]) == 1
        assert "Pro Plan Switch Test" in updated_ticket["replies"][0]["message"]
        updated_req = updated_ticket["planRequest"]
        assert updated_req["status"] == "assigned"
        assert updated_req["assignedPlanId"] == target_plan_id
        assert updated_req["assignedPlanName"] == "Pro Plan Switch Test"
        assert updated_req["assignedAt"] is not None
        assert updated_req["assignedPlanExpiryDisplay"] is not None
        assert updated_req["clinicCurrentPlanId"] == target_plan_id

        # Verify clinic record in DB was actually updated
        db = SessionLocal()
        try:
            refreshed_clinic = db.get(ClinicRegistration, clinic.id)
            assert refreshed_clinic is not None
            assert str(refreshed_clinic.subscription_plan_id) == target_plan_id
            assert refreshed_clinic.plan_assigned_at is not None
            assert refreshed_clinic.plan_expires_at is not None
            assert refreshed_clinic.trial_status == "converted"
        finally:
            db.close()

        # Double assignment returns 409 PLAN_ALREADY_ASSIGNED
        r_dup = a_client.post(
            f"/api/admin/support/tickets/{ticket['id']}/assign-plan",
            headers=a_hdr,
            json={"resolveTicket": False},
        )
        assert r_dup.status_code == 409
        assert r_dup.json()["code"] == "PLAN_ALREADY_ASSIGNED"
    finally:
        db = SessionLocal()
        try:
            if created_admin_id is not None:
                db.execute(
                    delete(AdminSession).where(AdminSession.admin_user_id == created_admin_id)
                )
                db.execute(delete(AdminUser).where(AdminUser.id == created_admin_id))
            if created_role_id is not None:
                db.execute(
                    delete(AdminRolePermission).where(
                        AdminRolePermission.role_id == created_role_id
                    )
                )
                db.execute(delete(AdminRole).where(AdminRole.id == created_role_id))
            db_clinic = db.get(ClinicRegistration, clinic.id)
            if db_clinic is not None:
                db_clinic.subscription_plan_id = None
                db.flush()
            if created_plan_ids:
                db.execute(
                    delete(SubscriptionPlan).where(SubscriptionPlan.id.in_(created_plan_ids))
                )
            db.commit()
        finally:
            db.close()


# ---------------------------------------------------------------------------
# 6. Support Ticket Creation & Reply Attachments + Validation + Authorization
# ---------------------------------------------------------------------------

SAMPLE_PNG = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
SAMPLE_PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"


def test_support_ticket_creation_and_reply_attachments_end_to_end():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0020",
        email="attach-clinic@digiq-test.in",
        clinic_name="AttachCare Group",
        slug="attachcare-group",
        clinic_type="group",
    )
    branch_a = _seed_branch(
        clinic_id=clinic.id, branch_name="Jayanagar", login_id="AC-JAYA-1", is_primary=True
    )
    branch_b = _seed_branch(
        clinic_id=clinic.id, branch_name="Hebbal", login_id="AC-HEBB-2", is_primary=False
    )

    patient1, p1_tok, p1_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0020", full_name="Ananya Rao", email="ananya@digiq-test.in"
    )
    patient2, p2_tok, p2_csrf = _seed_patient_and_session(
        phone=f"{PATIENT_PHONE_PREFIX}0021", full_name="Vikram Joshi"
    )

    p1_client, p1_hdr = _patient_client(p1_tok, p1_csrf)
    p2_client, _p2_hdr = _patient_client(p2_tok, p2_csrf)
    ba_client, ba_hdr = _clinic_login("AC-JAYA-1")
    bb_client, _bb_hdr = _clinic_login("AC-HEBB-2")
    admin_tok, admin_csrf = _create_superadmin_session()
    a_client, a_hdr = _admin_client(admin_tok, admin_csrf)

    # 1. Patient raises a clinic ticket WITH PNG + PDF attachments via multipart/form-data
    create_res = p1_client.post(
        "/api/patient/support/tickets",
        headers=p1_hdr,
        data={
            "targetType": "clinic",
            "categoryKey": "appointment_slot",
            "subject": "Screenshot of slot error",
            "description": "Attaching screenshot and receipt PDF from today's visit.",
            "clinicId": str(clinic.id),
            "branchId": str(branch_a.id),
        },
        files=[
            ("files", ("error-screen.png", SAMPLE_PNG, "image/png")),
            ("files", ("receipt.pdf", SAMPLE_PDF, "application/pdf")),
        ],
    )
    assert create_res.status_code == 201, create_res.text
    ticket = create_res.json()["ticket"]
    assert ticket["attachmentCount"] == 2
    assert len(ticket["attachments"]) == 2
    png_att = next(a for a in ticket["attachments"] if a["fileName"] == "error-screen.png")
    pdf_att = next(a for a in ticket["attachments"] if a["fileName"] == "receipt.pdf")
    assert png_att["isImage"] is True
    assert png_att["contentType"] == "image/png"
    assert png_att["fileSize"] == len(SAMPLE_PNG)
    assert png_att["replyId"] is None
    assert pdf_att["isImage"] is False
    assert pdf_att["contentType"] == "application/pdf"
    assert pdf_att["fileSize"] == len(SAMPLE_PDF)

    # Patient and scoped Branch A can view inline and download attachments with safe headers
    dl_png = p1_client.get(
        f"/api/patient/support/tickets/{ticket['id']}/attachments/{png_att['id']}"
    )
    assert dl_png.status_code == 200
    assert dl_png.content == SAMPLE_PNG
    assert dl_png.headers["content-type"].startswith("image/png")
    assert dl_png.headers["x-content-type-options"] == "nosniff"
    assert "inline" in dl_png.headers["content-disposition"]

    dl_pdf = ba_client.get(
        f"/api/clinic-portal/support/tickets/{ticket['id']}/attachments/{pdf_att['id']}?download=true"
    )
    assert dl_pdf.status_code == 200
    assert dl_pdf.content == SAMPLE_PDF
    assert dl_pdf.headers["content-type"].startswith("application/pdf")
    assert "attachment" in dl_pdf.headers["content-disposition"]

    # 2. Clinic replies with text + image attachment
    c_reply = ba_client.post(
        f"/api/clinic-portal/support/tickets/{ticket['id']}/replies",
        headers=ba_hdr,
        data={"message": "Here is the updated slot confirmation."},
        files=[("files", ("confirm.png", SAMPLE_PNG, "image/png"))],
    )
    assert c_reply.status_code == 201, c_reply.text
    c_reply_item = c_reply.json()["ticket"]["replies"][0]
    assert len(c_reply_item["attachments"]) == 1
    assert c_reply_item["attachments"][0]["replyId"] == c_reply_item["id"]
    c_att_id = c_reply_item["attachments"][0]["id"]

    # Patient can download the clinic's reply attachment
    p_dl_reply = p1_client.get(
        f"/api/patient/support/tickets/{ticket['id']}/attachments/{c_att_id}"
    )
    assert p_dl_reply.status_code == 200
    assert p_dl_reply.content == SAMPLE_PNG

    # 3. Patient posts an attachment-only reply (empty message text)
    p_att_only = p1_client.post(
        f"/api/patient/support/tickets/{ticket['id']}/replies",
        headers=p1_hdr,
        data={"message": ""},
        files=[("files", ("followup.pdf", SAMPLE_PDF, "application/pdf"))],
    )
    assert p_att_only.status_code == 201, p_att_only.text
    p_reply_item = p_att_only.json()["ticket"]["replies"][1]
    assert p_reply_item["message"] == ""
    assert len(p_reply_item["attachments"]) == 1
    assert p_reply_item["attachments"][0]["fileName"] == "followup.pdf"

    # 4. Clinic raises a system ticket WITH attachment; Super Admin downloads & replies with attachment
    sys_res = ba_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=ba_hdr,
        data={
            "categoryKey": "technical_bug",
            "subject": "Kiosk print layout issue",
            "description": "Attached a PDF export showing the misaligned token header.",
        },
        files=[("files", ("kiosk-slip.pdf", SAMPLE_PDF, "application/pdf"))],
    )
    assert sys_res.status_code == 201, sys_res.text
    sys_tkt = sys_res.json()["ticket"]
    assert len(sys_tkt["attachments"]) == 1
    sys_att_id = sys_tkt["attachments"][0]["id"]

    admin_dl = a_client.get(
        f"/api/admin/support/tickets/{sys_tkt['id']}/attachments/{sys_att_id}"
    )
    assert admin_dl.status_code == 200
    assert admin_dl.content == SAMPLE_PDF

    admin_reply = a_client.post(
        f"/api/admin/support/tickets/{sys_tkt['id']}/replies",
        headers=a_hdr,
        data={"message": "Please verify with this fixed screenshot."},
        files=[("files", ("fixed.png", SAMPLE_PNG, "image/png"))],
    )
    assert admin_reply.status_code == 201, admin_reply.text
    admin_att_id = admin_reply.json()["ticket"]["replies"][0]["attachments"][0]["id"]

    ba_dl_admin = ba_client.get(
        f"/api/clinic-portal/support/tickets/{sys_tkt['id']}/attachments/{admin_att_id}"
    )
    assert ba_dl_admin.status_code == 200
    assert ba_dl_admin.content == SAMPLE_PNG

    # 5. Authorization & scope isolation on attachment downloads
    anon = TestClient(app)
    assert anon.get(f"/api/patient/support/tickets/{ticket['id']}/attachments/{png_att['id']}").status_code == 401
    assert anon.get(f"/api/clinic-portal/support/tickets/{ticket['id']}/attachments/{png_att['id']}").status_code == 401
    assert anon.get(f"/api/admin/support/tickets/{sys_tkt['id']}/attachments/{sys_att_id}").status_code == 401

    # Cross-patient blocked
    assert p2_client.get(
        f"/api/patient/support/tickets/{ticket['id']}/attachments/{png_att['id']}"
    ).status_code == 404

    # Cross-branch blocked on both patient-to-clinic and clinic-to-system tickets
    assert bb_client.get(
        f"/api/clinic-portal/support/tickets/{ticket['id']}/attachments/{png_att['id']}"
    ).status_code == 404
    assert bb_client.get(
        f"/api/clinic-portal/support/tickets/{sys_tkt['id']}/attachments/{sys_att_id}"
    ).status_code == 404

    # Mismatched ticket_id and attachment_id blocked
    assert ba_client.get(
        f"/api/clinic-portal/support/tickets/{sys_tkt['id']}/attachments/{png_att['id']}"
    ).status_code == 404

    # Super Admin can also view attachments on clinic-directed patient tickets
    admin_patient_dl = a_client.get(
        f"/api/admin/support/tickets/{ticket['id']}/attachments/{png_att['id']}"
    )
    assert admin_patient_dl.status_code == 200
    assert admin_patient_dl.content == SAMPLE_PNG


def test_support_ticket_attachment_validation_errors():
    clinic = _seed_clinic(
        phone=f"{CLINIC_PHONE_PREFIX}0022",
        email="attach-val@digiq-test.in",
        clinic_name="ValidateCare Clinic",
        slug="validatecare-clinic",
        clinic_type="individual",
    )
    c_client, c_hdr = _clinic_login(clinic.phone)

    # Unsupported file type on ticket creation
    bad_type_create = c_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=c_hdr,
        data={
            "categoryKey": "technical_bug",
            "subject": "Bad file type test",
            "description": "Trying to upload an HTML file.",
        },
        files=[("files", ("evil.html", b"<script>alert(1)</script>", "text/html"))],
    )
    assert bad_type_create.status_code == 400
    assert bad_type_create.json()["code"] == "INVALID_ATTACHMENT_TYPE"

    # Create a valid ticket first to test reply validation
    tkt = c_client.post(
        "/api/clinic-portal/support/system-tickets",
        headers=c_hdr,
        json={
            "categoryKey": "technical_bug",
            "subject": "Reply validation target",
            "description": "Ticket used to test reply attachment validation rules.",
        },
    ).json()["ticket"]

    # Empty message AND no files rejected
    empty_reply = c_client.post(
        f"/api/clinic-portal/support/tickets/{tkt['id']}/replies",
        headers=c_hdr,
        data={"message": "   "},
    )
    assert empty_reply.status_code == 400
    assert empty_reply.json()["code"] == "VALIDATION_ERROR"

    # Empty (0-byte) file rejected
    empty_file = c_client.post(
        f"/api/clinic-portal/support/tickets/{tkt['id']}/replies",
        headers=c_hdr,
        data={"message": "Empty file"},
        files=[("files", ("blank.png", b"", "image/png"))],
    )
    assert empty_file.status_code == 400
    assert empty_file.json()["code"] == "ATTACHMENT_EMPTY"

    # Oversized file (> 5 MB) rejected
    oversized = c_client.post(
        f"/api/clinic-portal/support/tickets/{tkt['id']}/replies",
        headers=c_hdr,
        data={"message": "Too big"},
        files=[("files", ("huge.png", b"A" * (5 * 1024 * 1024 + 10), "image/png"))],
    )
    assert oversized.status_code == 400
    assert oversized.json()["code"] == "ATTACHMENT_TOO_LARGE"

    # Too many files (> 5) rejected
    too_many = c_client.post(
        f"/api/clinic-portal/support/tickets/{tkt['id']}/replies",
        headers=c_hdr,
        data={"message": "Too many"},
        files=[("files", (f"img-{i}.png", SAMPLE_PNG, "image/png")) for i in range(6)],
    )
    assert too_many.status_code == 400
    assert too_many.json()["code"] == "TOO_MANY_ATTACHMENTS"
