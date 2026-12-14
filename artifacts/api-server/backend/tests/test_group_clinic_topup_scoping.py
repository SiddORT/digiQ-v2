"""
Backend tests for Main-Clinic Top-Up Scoping & Top-Up Request History in Quota Usage.

Covers:
1. Group clinic branch session attempting POST /api/clinic-portal/quota-usage/topup-request
   receives HTTP 403 with code MAIN_CLINIC_LOGIN_REQUIRED and creates no ticket.
2. Group clinic main session succeeds with HTTP 201, and GET /api/clinic-portal/quota-usage
   (for both main and branch sessions) + GET /api/clinic-portal/auth/me return the request in topupRequests.
3. Crediting the top-up ticket updates topupRequests status to 'credited' and populates topupCredits.
4. Standalone individual clinic session succeeds with HTTP 201 and receives topupRequests in quota usage.
"""

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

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
    AdminUser,
    ClinicBranch,
    ClinicMessagingTopupCredit,
    ClinicMonthlyMessagingUsage,
    ClinicRegistration,
    ClinicSession,
    InAppNotification,
    SubscriptionPlan,
    SupportTicket,
    utcnow,
)
from app.security import hash_password, hash_session_token, login_rate_limiter  # noqa: E402
from app.services.clinic_quota_service import current_usage_month_ist  # noqa: E402

TEST_PASSWORD = f"DigiQ#TopupScope!{secrets.token_hex(6)}A9"
TEST_PLAN_PREFIX = "Test Topup Scope Plan T523"
TEST_PHONE_PREFIX = "+9199995"
TEST_EMAIL_SUFFIX = "@test-topup-t523.digiq.in"
CLINIC_PW = "ClinicScope#2026!"


def _cleanup_test_data() -> None:
    db = SessionLocal()
    try:
        clinic_ids = list(
            db.scalars(
                select(ClinicRegistration.id).where(
                    ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
                )
            ).all()
        )
        if clinic_ids:
            db.execute(
                delete(SupportTicket).where(
                    SupportTicket.requester_clinic_id.in_(clinic_ids)
                )
            )
            db.execute(
                delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(ClinicMessagingTopupCredit).where(
                    ClinicMessagingTopupCredit.clinic_id.in_(clinic_ids)
                )
            )
            db.execute(
                delete(ClinicMonthlyMessagingUsage).where(
                    ClinicMonthlyMessagingUsage.clinic_id.in_(clinic_ids)
                )
            )
            db.execute(
                delete(ClinicSession).where(ClinicSession.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(ClinicBranch).where(ClinicBranch.clinic_id.in_(clinic_ids))
            )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(SubscriptionPlan).where(
                SubscriptionPlan.name.like(f"{TEST_PLAN_PREFIX}%")
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.description.like(f"%{TEST_PLAN_PREFIX}%")
                | AdminAuditLog.description.like("%Topup Scope Clinic T523%")
            )
        )
        db.commit()
    finally:
        db.close()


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
    _cleanup_test_data()

    yield

    _cleanup_test_data()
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


@pytest.fixture(autouse=True)
def clean_per_test():
    _cleanup_test_data()
    yield
    _cleanup_test_data()


def _login_superadmin() -> tuple[TestClient, str]:
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD},
    )
    assert res.status_code == 200, res.text
    csrf = res.cookies.get("digiq_csrf_token") or client.cookies.get("digiq_csrf_token")
    assert csrf
    return client, csrf


def _create_fixed_monthly_plan(admin_client: TestClient, csrf: str, *, name: str) -> dict:
    res = admin_client.post(
        "/api/plans",
        headers={"X-CSRF-Token": csrf},
        json={
            "name": name,
            "planCode": f"T523-{secrets.token_hex(3).upper()}",
            "targetType": "both",
            "pricingModel": "fixed_monthly_quota",
            "billingCycle": "monthly",
            "currency": "INR",
            "baseAmount": 1999,
            "monthlySmsQuota": 500,
            "monthlyEmailQuota": 1000,
            "smsTopupPerUnitPrice": 0.30,
            "emailTopupPerUnitPrice": 0.15,
            "topupPacks": [
                {"channel": "sms", "label": "500 SMS Pack", "quantity": 500, "price": 125},
                {"channel": "email", "label": "1000 Email Pack", "quantity": 1000, "price": 100},
            ],
            "status": "active",
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["plan"]


def _make_clinic_session(
    db,
    clinic_id: uuid.UUID,
    *,
    branch_id: uuid.UUID | None = None,
) -> tuple[TestClient, str]:
    raw_token = secrets.token_urlsafe(32)
    csrf_token = secrets.token_urlsafe(24)
    sess = ClinicSession(
        clinic_id=clinic_id,
        branch_id=branch_id,
        session_token_hash=hash_session_token(raw_token),
        csrf_token=csrf_token,
        device_name="Pytest Clinic Browser",
        browser="Pytest",
        operating_system="Linux",
        ip_address="127.0.0.1",
        expires_at=utcnow() + timedelta(hours=4),
        status="active",
    )
    db.add(sess)
    db.commit()

    client = TestClient(app)
    client.cookies.set("digiq_clinic_session", raw_token)
    client.cookies.set("digiq_clinic_csrf_token", csrf_token)
    return client, csrf_token


def _create_group_clinic_with_branch(suffix: str) -> tuple[uuid.UUID, TestClient, str, TestClient, str]:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}{suffix}",
            email=f"group{suffix}{TEST_EMAIL_SUFFIX}",
            clinic_name=f"Topup Scope Clinic T523 Group {suffix}",
            slug=f"topup-scope-t523-grp-{suffix}-{secrets.token_hex(3)}",
            clinic_type="group",
            password_hash=hash_password(CLINIC_PW),
            status="active",
            trial_started_at=utcnow(),
            trial_ends_at=utcnow() + timedelta(days=30),
            trial_status="active",
        )
        db.add(clinic)
        db.flush()

        branch = ClinicBranch(
            clinic_id=clinic.id,
            branch_name=f"Westside Branch {suffix}",
            branch_code=f"WEST-{suffix}",
            token_prefix="WST",
            pincode="400050",
            city="Mumbai",
            state="Maharashtra",
            country="India",
            address_line_1="12 Link Road",
            login_id=f"WEST-LOGIN-{suffix}",
            password_hash=hash_password(CLINIC_PW),
            login_enabled=True,
            is_primary=True,
            status="active",
        )
        db.add(branch)
        db.flush()

        clinic_id = clinic.id
        main_client, main_csrf = _make_clinic_session(db, clinic.id, branch_id=None)
        branch_client, branch_csrf = _make_clinic_session(db, clinic.id, branch_id=branch.id)
    finally:
        db.close()

    return clinic_id, main_client, main_csrf, branch_client, branch_csrf


def _create_individual_clinic(suffix: str) -> tuple[uuid.UUID, TestClient, str]:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}{suffix}",
            email=f"indiv{suffix}{TEST_EMAIL_SUFFIX}",
            clinic_name=f"Topup Scope Clinic T523 Indiv {suffix}",
            slug=f"topup-scope-t523-ind-{suffix}-{secrets.token_hex(3)}",
            clinic_type="individual",
            password_hash=hash_password(CLINIC_PW),
            status="active",
            trial_started_at=utcnow(),
            trial_ends_at=utcnow() + timedelta(days=30),
            trial_status="active",
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id
        client, csrf = _make_clinic_session(db, clinic.id, branch_id=None)
    finally:
        db.close()

    return clinic_id, client, csrf


def test_group_branch_session_blocked_from_topup_request_and_main_login_succeeds():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Group",
    )
    clinic_id, main_client, main_csrf, branch_client, branch_csrf = _create_group_clinic_with_branch("10001")

    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text

    sms_pack = next(p for p in plan["topupPacks"] if p["channel"] == "sms")
    month = current_usage_month_ist()

    with (
        patch(
            "app.services.support_ticket_service.enqueue_template_notifications",
            return_value=True,
        ),
        patch(
            "app.services.support_ticket_service.enqueue_support_ticket_external_alerts",
            return_value=True,
        ),
    ):
        # 1. Branch session is rejected with HTTP 403 MAIN_CLINIC_LOGIN_REQUIRED
        branch_req = branch_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": branch_csrf},
            json={
                "channel": "sms",
                "topupPackId": sms_pack["id"],
                "usageMonth": month,
                "note": "Attempted from branch login",
            },
        )
        assert branch_req.status_code == 403, branch_req.text
        err_body = branch_req.json()
        assert err_body["code"] == "MAIN_CLINIC_LOGIN_REQUIRED"
        assert "main clinic login" in err_body["error"].lower()

        # Verify no ticket was created
        usage_before = main_client.get(f"/api/clinic-portal/quota-usage?month={month}")
        assert usage_before.status_code == 200, usage_before.text
        assert usage_before.json()["topupRequests"] == []
        assert usage_before.json()["topupCredits"] == []

        # 2. Main group clinic session succeeds with HTTP 201
        main_req = main_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": main_csrf},
            json={
                "channel": "sms",
                "topupPackId": sms_pack["id"],
                "usageMonth": month,
                "note": "Need extra SMS for flu clinic",
            },
        )
        assert main_req.status_code == 201, main_req.text
        created_ticket = main_req.json()["ticket"]
        ticket_id = created_ticket["id"]
        ticket_number = created_ticket["ticketNumber"]

        # 3. Main session quota-usage and /auth/me include the pending top-up request
        usage_after = main_client.get(f"/api/clinic-portal/quota-usage?month={month}")
        assert usage_after.status_code == 200, usage_after.text
        body = usage_after.json()
        assert len(body["topupRequests"]) == 1
        req_item = body["topupRequests"][0]
        assert req_item["ticketId"] == ticket_id
        assert req_item["ticketNumber"] == ticket_number
        assert req_item["channel"] == "sms"
        assert req_item["packLabel"] == "500 SMS Pack"
        assert req_item["quantity"] == 500
        assert req_item["estimatedAmount"] == 125.0
        assert req_item["status"] == "pending"
        assert req_item["usageMonth"] == month
        assert req_item["createdAt"] is not None
        assert req_item["matchesSelectedMonth"] is True

        me_res = main_client.get("/api/clinic-portal/auth/me")
        assert me_res.status_code == 200, me_res.text
        assert len(me_res.json()["quotaUsage"]["topupRequests"]) == 1
        assert me_res.json()["quotaUsage"]["topupRequests"][0]["ticketNumber"] == ticket_number

        # 4. Branch session can still read shared quota usage & request history (read-only)
        branch_usage = branch_client.get(f"/api/clinic-portal/quota-usage?month={month}")
        assert branch_usage.status_code == 200, branch_usage.text
        assert len(branch_usage.json()["topupRequests"]) == 1
        assert branch_usage.json()["topupRequests"][0]["ticketNumber"] == ticket_number

        # 5. Super Admin credits the top-up ticket -> status flips to 'credited' in quota-usage
        credit_res = admin_client.post(
            f"/api/admin/support/tickets/{ticket_id}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={"resolveTicket": True, "replyMessage": "Credited 500 SMS."},
        )
        assert credit_res.status_code == 201, credit_res.text

        usage_credited = main_client.get(f"/api/clinic-portal/quota-usage?month={month}")
        assert usage_credited.status_code == 200, usage_credited.text
        credited_body = usage_credited.json()
        assert len(credited_body["topupCredits"]) == 1
        assert credited_body["topupCredits"][0]["quantity"] == 500
        assert len(credited_body["topupRequests"]) == 1
        credited_req = credited_body["topupRequests"][0]
        assert credited_req["status"] == "credited"
        assert credited_req["creditedQuantity"] == 500
        assert credited_req["creditedAt"] is not None


def test_standalone_individual_clinic_can_request_topup_and_view_history():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Individual",
    )
    clinic_id, indiv_client, indiv_csrf = _create_individual_clinic("10002")

    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text

    month = current_usage_month_ist()

    with (
        patch(
            "app.services.support_ticket_service.enqueue_template_notifications",
            return_value=True,
        ),
        patch(
            "app.services.support_ticket_service.enqueue_support_ticket_external_alerts",
            return_value=True,
        ),
    ):
        req_res = indiv_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": indiv_csrf},
            json={
                "channel": "email",
                "quantity": 250,
                "usageMonth": month,
            },
        )
        assert req_res.status_code == 201, req_res.text
        ticket_number = req_res.json()["ticket"]["ticketNumber"]

        usage_res = indiv_client.get(f"/api/clinic-portal/quota-usage?month={month}")
        assert usage_res.status_code == 200, usage_res.text
        requests_list = usage_res.json()["topupRequests"]
        assert len(requests_list) == 1
        assert requests_list[0]["ticketNumber"] == ticket_number
        assert requests_list[0]["channel"] == "email"
        assert requests_list[0]["isCustomQuantity"] is True
        assert requests_list[0]["quantity"] == 250
        assert requests_list[0]["estimatedAmount"] == 37.5
        assert requests_list[0]["status"] == "pending"
