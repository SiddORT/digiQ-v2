"""Tests for the expanded Super Admin Dashboard Operations & Security summary endpoint."""

import secrets
import sys
import uuid
from datetime import timedelta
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
    AdminSession,
    AdminUser,
    ClinicDoctor,
    ClinicRegistration,
    QueueBooking,
    SupportTicket,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services.patient_booking_service import today_ist  # noqa: E402

SUPERADMIN_PASSWORD = f"DigiQ#Dash!{secrets.token_hex(6)}A9"
SCOPED_ADMIN_PASSWORD = f"DigiQ#Scope!{secrets.token_hex(6)}B8"


@pytest.fixture(scope="module")
def seeded_dashboard_data():
    db = SessionLocal()
    try:
        existing_sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        original_hash = existing_sa.password_hash if existing_sa else None
    finally:
        db.close()

    provision_superadmin(password=SUPERADMIN_PASSWORD, rotate_password=True)
    login_rate_limiter.reset()

    suffix = secrets.token_hex(4)
    today = today_ist()
    yesterday = today - timedelta(days=1)

    clinic_a_id = uuid.uuid4()
    clinic_b_id = uuid.uuid4()
    clinic_pending_id = uuid.uuid4()
    doc_a1_id = uuid.uuid4()
    doc_a2_id = uuid.uuid4()
    doc_b1_id = uuid.uuid4()
    booking_ids: list[uuid.UUID] = []
    ticket_ids: list[uuid.UUID] = []

    scoped_role_id: int | None = None
    empty_role_id: int | None = None
    scoped_user_id = uuid.uuid4()
    empty_user_id = uuid.uuid4()
    scoped_email = f"dash-scoped-{suffix}@digi-q.in"
    empty_email = f"dash-empty-{suffix}@digi-q.in"

    db = SessionLocal()
    try:
        clinic_a = ClinicRegistration(
            id=clinic_a_id,
            phone=f"+9191{secrets.randbelow(10**8):08d}",
            email=f"clinic-a-{suffix}@example.com",
            clinic_name=f"Alpha Health {suffix}",
            slug=f"alpha-health-{suffix}",
            clinic_type="individual",
            password_hash=hash_password("ClinicPass#1234"),
            city="Mumbai",
            state="Maharashtra",
            status="active",
        )
        clinic_b = ClinicRegistration(
            id=clinic_b_id,
            phone=f"+9192{secrets.randbelow(10**8):08d}",
            email=f"clinic-b-{suffix}@example.com",
            clinic_name=f"Beta Care {suffix}",
            slug=f"beta-care-{suffix}",
            clinic_type="group",
            password_hash=hash_password("ClinicPass#1234"),
            city="Pune",
            state="Maharashtra",
            status="active",
        )
        clinic_pending = ClinicRegistration(
            id=clinic_pending_id,
            phone=f"+9193{secrets.randbelow(10**8):08d}",
            email=f"clinic-p-{suffix}@example.com",
            clinic_name=f"Pending Clinic {suffix}",
            slug=f"pending-clinic-{suffix}",
            clinic_type="individual",
            password_hash=hash_password("ClinicPass#1234"),
            city="Mumbai",
            state="Maharashtra",
            status="pending",
        )
        db.add_all([clinic_a, clinic_b, clinic_pending])
        db.flush()

        db.add_all(
            [
                ClinicDoctor(
                    id=doc_a1_id,
                    clinic_id=clinic_a_id,
                    full_name="Dr. Alpha One",
                    specialization="General Medicine",
                    status="active",
                    portal_link_status="accepted",
                ),
                ClinicDoctor(
                    id=doc_a2_id,
                    clinic_id=clinic_a_id,
                    full_name="Dr. Alpha Two",
                    specialization="Pediatrics",
                    status="active",
                    portal_link_status="not_invited",
                ),
                ClinicDoctor(
                    id=doc_b1_id,
                    clinic_id=clinic_b_id,
                    full_name="Dr. Beta One",
                    specialization="Cardiology",
                    status="active",
                    portal_link_status="accepted",
                ),
            ]
        )
        db.flush()

        bookings_spec = [
            (clinic_a_id, doc_a1_id, today, 1, "completed", "qr_guest"),
            (clinic_a_id, doc_a1_id, today, 2, "in_consultation", "portal_guest"),
            (clinic_a_id, doc_a1_id, today, 3, "booked", "walk_in"),
            (clinic_a_id, doc_a1_id, yesterday, 1, "completed", "phone"),
            (clinic_b_id, doc_b1_id, today, 1, "completed", "qr_patient"),
        ]
        for cid, did, bdate, tnum, status, source in bookings_spec:
            bid = uuid.uuid4()
            booking_ids.append(bid)
            db.add(
                QueueBooking(
                    id=bid,
                    clinic_id=cid,
                    doctor_id=did,
                    booking_date=bdate,
                    slot_start_time="09:00",
                    slot_end_time="12:00",
                    token_number=tnum,
                    token_code=f"T-{tnum:03d}",
                    queue_position=tnum,
                    booking_source=source,
                    patient_name=f"Patient {tnum}",
                    patient_phone=f"+9198{secrets.randbelow(10**8):08d}",
                    tentative_time="09:15",
                    recommended_arrival_time="09:05",
                    status=status,
                )
            )

        t1 = SupportTicket(
            id=uuid.uuid4(),
            ticket_number=f"TKT-A1-{suffix}",
            requester_type="clinic",
            target_type="system",
            category_key="technical",
            category_label="Technical",
            subject="Alpha open ticket",
            description="Need help with scanner",
            status="open",
            requester_clinic_id=clinic_a_id,
        )
        t2 = SupportTicket(
            id=uuid.uuid4(),
            ticket_number=f"TKT-A2-{suffix}",
            requester_type="clinic",
            target_type="system",
            category_key="billing",
            category_label="Billing",
            subject="Alpha replied ticket",
            description="Invoice question",
            status="replied",
            requester_clinic_id=clinic_a_id,
        )
        t3 = SupportTicket(
            id=uuid.uuid4(),
            ticket_number=f"TKT-B1-{suffix}",
            requester_type="clinic",
            target_type="system",
            category_key="technical",
            category_label="Technical",
            subject="Beta open ticket",
            description="Other clinic ticket",
            status="open",
            requester_clinic_id=clinic_b_id,
        )
        ticket_ids.extend([t1.id, t2.id, t3.id])
        db.add_all([t1, t2, t3])

        # Create custom-scoped role restricted to clinic_a and clinic_pending only
        scoped_role = AdminRole(
            role_name=f"dash_scoped_{suffix}",
            description="Scoped dashboard test role",
            status="active",
            is_system=False,
            clinic_scope_type="custom",
        )
        empty_role = AdminRole(
            role_name=f"dash_empty_{suffix}",
            description="Empty-scope dashboard test role",
            status="active",
            is_system=False,
            clinic_scope_type="custom",
        )
        db.add_all([scoped_role, empty_role])
        db.flush()
        scoped_role_id = scoped_role.id
        empty_role_id = empty_role.id

        db.add_all(
            [
                AdminRolePermission(
                    role_id=scoped_role_id,
                    module_key="dashboard",
                    can_view=True,
                ),
                AdminRolePermission(
                    role_id=empty_role_id,
                    module_key="dashboard",
                    can_view=True,
                ),
                AdminRoleClinic(role_id=scoped_role_id, clinic_id=clinic_a_id),
                AdminRoleClinic(role_id=scoped_role_id, clinic_id=clinic_pending_id),
            ]
        )

        db.add_all(
            [
                AdminUser(
                    id=scoped_user_id,
                    name="Scoped Admin",
                    email=scoped_email,
                    password_hash=hash_password(SCOPED_ADMIN_PASSWORD),
                    role_id=scoped_role_id,
                    status="active",
                ),
                AdminUser(
                    id=empty_user_id,
                    name="Empty Scope Admin",
                    email=empty_email,
                    password_hash=hash_password(SCOPED_ADMIN_PASSWORD),
                    role_id=empty_role_id,
                    status="active",
                ),
            ]
        )
        db.commit()
    finally:
        db.close()

    yield {
        "clinic_a_id": str(clinic_a_id),
        "clinic_b_id": str(clinic_b_id),
        "clinic_pending_id": str(clinic_pending_id),
        "scoped_email": scoped_email,
        "empty_email": empty_email,
    }

    # Cleanup all seeded rows and restore Super Admin hash
    db = SessionLocal()
    try:
        db.execute(delete(SupportTicket).where(SupportTicket.id.in_(ticket_ids)))
        db.execute(delete(QueueBooking).where(QueueBooking.id.in_(booking_ids)))
        db.execute(
            delete(ClinicDoctor).where(
                ClinicDoctor.id.in_([doc_a1_id, doc_a2_id, doc_b1_id])
            )
        )
        db.execute(
            delete(AdminSession).where(
                AdminSession.admin_user_id.in_([scoped_user_id, empty_user_id])
            )
        )
        db.execute(
            delete(AdminUser).where(AdminUser.id.in_([scoped_user_id, empty_user_id]))
        )
        if scoped_role_id is not None:
            db.execute(delete(AdminRole).where(AdminRole.id == scoped_role_id))
        if empty_role_id is not None:
            db.execute(delete(AdminRole).where(AdminRole.id == empty_role_id))
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.id.in_([clinic_a_id, clinic_b_id, clinic_pending_id])
            )
        )
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        if sa and original_hash:
            sa.password_hash = original_hash
            sa.failed_login_count = 0
            sa.locked_until = None
            sa.status = "active"
        db.commit()
    finally:
        db.close()


def _login_client(email: str, password: str) -> TestClient:
    login_rate_limiter.reset()
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={"email": email, "password": password, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    return client


def test_superadmin_dashboard_summary_includes_operations_and_security(
    seeded_dashboard_data,
):
    client = _login_client(SUPERADMIN_EMAIL, SUPERADMIN_PASSWORD)
    res = client.get("/api/dashboard/summary")
    assert res.status_code == 200, res.text
    body = res.json()

    # Existing security fields preserved
    assert body["activeSessionsCount"] >= 1
    assert "securityPolicy" in body
    assert isinstance(body["recentAuditLogs"], list)
    assert isinstance(body["recentLoginAttempts"], list)

    # Operations block present and populated
    ops = body["operations"]
    assert ops["isScoped"] is False
    assert ops["scopeType"] == "all"
    assert ops["totalClinics"] >= 3
    assert ops["activeClinics"] >= 2
    assert ops["pendingClinics"] >= 1
    assert ops["activeDoctors"] >= 3
    assert ops["portalAdoptedDoctors"] >= 2
    assert ops["tokensTodayTotal"] >= 4
    assert ops["openSupportTickets"] >= 3
    assert len(ops["tokenTrend14d"]) == 14
    assert [c["channel"] for c in ops["bookingChannelMix"]] == [
        "qr",
        "portal",
        "walk_in",
        "phone",
    ]
    assert any(
        c["clinicId"] == seeded_dashboard_data["clinic_pending_id"]
        for c in ops["pendingApprovalClinics"]
    )
    assert any(
        c["clinicId"] == seeded_dashboard_data["clinic_a_id"]
        for c in ops["topActiveClinicsToday"]
    )


def test_scoped_admin_dashboard_summary_respects_clinic_scope(seeded_dashboard_data):
    client = _login_client(seeded_dashboard_data["scoped_email"], SCOPED_ADMIN_PASSWORD)
    res = client.get("/api/dashboard/summary")
    assert res.status_code == 200, res.text
    ops = res.json()["operations"]

    assert ops["isScoped"] is True
    assert ops["scopeType"] == "custom"
    # Only clinic_a (active) and clinic_pending (pending) are in scope
    assert ops["totalClinics"] == 2
    assert ops["activeClinics"] == 1
    assert ops["pendingClinics"] == 1
    assert ops["suspendedClinics"] == 0

    # Only clinic_a's 2 doctors (1 accepted -> 50.0%)
    assert ops["totalDoctors"] == 2
    assert ops["activeDoctors"] == 2
    assert ops["portalAdoptedDoctors"] == 1
    assert ops["portalAdoptionRate"] == 50.0

    # Only clinic_a's 3 today tokens (1 completed, 1 in_consultation, 1 waiting)
    assert ops["tokensTodayTotal"] == 3
    assert ops["tokensTodayCompleted"] == 1
    assert ops["tokensTodayInConsultation"] == 1
    assert ops["tokensTodayWaiting"] == 1

    # 14d total for clinic_a = 4 (3 today + 1 yesterday)
    assert ops["tokensLast14DaysTotal"] == 4
    assert ops["tokensLast14DaysCompleted"] == 2
    channel_counts = {c["channel"]: c["count"] for c in ops["bookingChannelMix"]}
    assert channel_counts == {"qr": 1, "portal": 1, "walk_in": 1, "phone": 1}

    # Only clinic_a's 2 open/replied tickets (clinic_b excluded)
    assert ops["openSupportTickets"] == 2
    assert ops["unrepliedSupportTickets"] == 1
    assert ops["repliedSupportTickets"] == 1

    # Top active clinics only contains clinic_a
    assert [c["clinicId"] for c in ops["topActiveClinicsToday"]] == [
        seeded_dashboard_data["clinic_a_id"]
    ]
    assert [c["clinicId"] for c in ops["pendingApprovalClinics"]] == [
        seeded_dashboard_data["clinic_pending_id"]
    ]


def test_empty_scope_admin_dashboard_summary_returns_zeroes(seeded_dashboard_data):
    client = _login_client(seeded_dashboard_data["empty_email"], SCOPED_ADMIN_PASSWORD)
    res = client.get("/api/dashboard/summary")
    assert res.status_code == 200, res.text
    ops = res.json()["operations"]

    assert ops["isScoped"] is True
    assert ops["totalClinics"] == 0
    assert ops["activeDoctors"] == 0
    assert ops["tokensTodayTotal"] == 0
    assert ops["openSupportTickets"] == 0
    assert len(ops["tokenTrend14d"]) == 14
    assert all(p["total"] == 0 for p in ops["tokenTrend14d"])
    assert all(c["count"] == 0 for c in ops["bookingChannelMix"])
    assert ops["topActiveClinicsToday"] == []
    assert ops["pendingApprovalClinics"] == []
