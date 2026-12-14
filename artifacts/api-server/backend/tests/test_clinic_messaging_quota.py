"""
End-to-end backend tests for Monthly SMS & Email Quota Metering, Top-Up Balances, and Low-Quota Alerts.

Covers:
1. Assigning a Fixed Monthly plan to a clinic via PUT /api/clinics/{id}/plan
2. Tallying monthly SMS and Email sends (sent vs failed) against plan quota + top-up balances
3. Triggering approaching (80%) and exceeded (100%) in-app alerts for both Clinic and Super Admin without duplicates
4. Overage calculation and estimated overage cost
5. Crediting SMS/Email top-up packs (by topupPackId and custom quantity) via POST /api/clinics/{id}/quota-topups
   and verifying allowance restoration + re-alerting on subsequent crossings
6. Super Admin endpoints (/api/clinics/{id}/quota-usage, /api/clinics/{id}/details, /api/plans/quota-usage)
   and Clinic Admin endpoints (/api/clinic-portal/quota-usage, /api/clinic-portal/auth/me)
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
    ClinicMessagingTopupCredit,
    ClinicMonthlyMessagingUsage,
    ClinicRegistration,
    ClinicSession,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    SubscriptionPlan,
    SupportTicket,
    utcnow,
)
from app.security import hash_password, hash_session_token, login_rate_limiter  # noqa: E402
from app.services.clinic_quota_service import current_usage_month_ist  # noqa: E402
from app.services.communication_log_service import record_communication_log  # noqa: E402
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.notification_service import (  # noqa: E402
    EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED,
    EVENT_ADMIN_CLINIC_QUOTA_WARNING,
    EVENT_CLINIC_QUOTA_EXCEEDED,
    EVENT_CLINIC_QUOTA_WARNING,
    SCOPE_CLINIC,
    SCOPE_SUPER_ADMIN,
    dispatch_template_notifications,
)

TEST_PASSWORD = f"DigiQ#Quota!{secrets.token_hex(6)}A9"
TEST_PLAN_PREFIX = "Test Quota Plan T482"
TEST_PHONE_PREFIX = "+9199996"
TEST_EMAIL_SUFFIX = "@test-quota-t482.digiq.in"
CLINIC_PW = "ClinicQuota#2026!"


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
                delete(CommunicationLog).where(CommunicationLog.clinic_id.in_(clinic_ids))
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
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"%{TEST_EMAIL_SUFFIX}")
                | (
                    CommunicationLog.template_key.in_(
                        (
                            EVENT_CLINIC_QUOTA_WARNING,
                            EVENT_CLINIC_QUOTA_EXCEEDED,
                            EVENT_ADMIN_CLINIC_QUOTA_WARNING,
                            EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED,
                        )
                    )
                    & (
                        CommunicationLog.subject.like("%Quota Test Clinic T482%")
                        | CommunicationLog.message_preview.like("%Quota Test Clinic T482%")
                    )
                )
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.description.like(f"%{TEST_PLAN_PREFIX}%")
                | AdminAuditLog.description.like("%Quota Test Clinic T482%")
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


def _create_clinic_and_session(suffix: str) -> tuple[uuid.UUID, TestClient]:
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}{suffix}",
            email=f"clinic{suffix}{TEST_EMAIL_SUFFIX}",
            clinic_name=f"Quota Test Clinic T482 {suffix}",
            slug=f"quota-test-t482-{suffix}-{secrets.token_hex(3)}",
            clinic_type="individual",
            password_hash=hash_password(CLINIC_PW),
            status="active",
            trial_started_at=utcnow(),
            trial_ends_at=utcnow() + timedelta(days=30),
            trial_status="active",
        )
        db.add(clinic)
        db.flush()

        raw_token = secrets.token_urlsafe(32)
        csrf_token = secrets.token_urlsafe(24)
        sess = ClinicSession(
            clinic_id=clinic.id,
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
        clinic_id = clinic.id
    finally:
        db.close()

    client = TestClient(app)
    client.cookies.set("digiq_clinic_session", raw_token)
    client.cookies.set("digiq_clinic_csrf_token", csrf_token)
    return clinic_id, client


def _create_fixed_monthly_plan(
    admin_client: TestClient,
    csrf: str,
    *,
    name: str,
    sms_quota: int = 10,
    email_quota: int = 5,
    sms_unit_rate: float = 0.25,
    email_unit_rate: float = 0.10,
) -> dict:
    res = admin_client.post(
        "/api/plans",
        headers={"X-CSRF-Token": csrf},
        json={
            "name": name,
            "planCode": f"FM{secrets.token_hex(3).upper()}",
            "targetType": "both",
            "pricingModel": "fixed_monthly_quota",
            "billingCycle": "monthly",
            "baseAmount": 1999,
            "monthlySmsQuota": sms_quota,
            "monthlyEmailQuota": email_quota,
            "smsTopupPerUnitPrice": sms_unit_rate,
            "emailTopupPerUnitPrice": email_unit_rate,
            "features": ["queue_token_management", "sms_notifications", "email_notifications"],
            "status": "active",
            "topupPacks": [
                {"channel": "sms", "label": "SMS Boost 10", "quantity": 10, "price": 20},
                {"channel": "email", "label": "Email Boost 5", "quantity": 5, "price": 10},
            ],
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["plan"]


def test_monthly_quota_metering_alerts_overages_and_topups():
    with patch(
        "app.services.notification_service.send_template_email",
        return_value=DeliveryResult(attempted=True, sent=True),
    ):
        _run_monthly_quota_metering_alerts_overages_and_topups()


def _run_monthly_quota_metering_alerts_overages_and_topups():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Pro",
        sms_quota=10,
        email_quota=5,
        sms_unit_rate=0.25,
        email_unit_rate=0.10,
    )
    sms_pack_id = next(p["id"] for p in plan["topupPacks"] if p["channel"] == "sms")
    clinic_id, clinic_client = _create_clinic_and_session("10001")

    # 1. Assign Fixed Monthly plan to clinic
    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text
    assign_body = assign_res.json()
    assert assign_body["clinic"]["subscriptionPlanId"] == plan["id"]
    assert assign_body["clinic"]["trial"]["trialStatus"] == "converted"
    assert assign_body["quotaUsage"]["hasFixedMonthlyQuota"] is True
    assert assign_body["quotaUsage"]["sms"]["planQuota"] == 10
    assert assign_body["quotaUsage"]["sms"]["remaining"] == 10
    assert assign_body["quotaUsage"]["email"]["planQuota"] == 5
    assert assign_body["quotaUsage"]["email"]["remaining"] == 5

    # 2. Record 7 sent SMS + 2 failed SMS (failed must NOT be counted)
    db = SessionLocal()
    try:
        for i in range(7):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198000000{i:02d}",
                owner_name="Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        for i in range(2):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198000009{i:02d}",
                owner_name="Patient",
                owner_type="patient",
                status="failed",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        db.commit()
    finally:
        db.close()

    # At 7/10 (70%): healthy, no alerts yet
    usage_70 = clinic_client.get("/api/clinic-portal/quota-usage")
    assert usage_70.status_code == 200, usage_70.text
    u70 = usage_70.json()
    assert u70["sms"]["used"] == 7
    assert u70["sms"]["remaining"] == 3
    assert u70["sms"]["overage"] == 0
    assert u70["sms"]["alertStatus"] == "ok"
    assert u70["activeAlerts"] == []

    # 3. Send 1 more SMS -> 8/10 (80%) triggers warning alert once for Clinic & Super Admin
    db = SessionLocal()
    try:
        record_communication_log(
            db,
            channel="sms",
            recipient="+919800000008",
            owner_name="Patient",
            owner_type="patient",
            status="sent",
            template_key="appointment_booked_patient",
            clinic_id=clinic_id,
        )
        # 9th SMS -> still approaching, must NOT duplicate warning alert
        record_communication_log(
            db,
            channel="sms",
            recipient="+919800000009",
            owner_name="Patient",
            owner_type="patient",
            status="sent",
            template_key="appointment_booked_patient",
            clinic_id=clinic_id,
        )
        db.commit()

        clinic_warnings = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id == clinic_id,
                InAppNotification.recipient_scope == SCOPE_CLINIC,
                InAppNotification.event_type == EVENT_CLINIC_QUOTA_WARNING,
            )
        ).all()
        admin_warnings = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id == clinic_id,
                InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                InAppNotification.event_type == EVENT_ADMIN_CLINIC_QUOTA_WARNING,
            )
        ).all()
        assert len(clinic_warnings) == 1
        assert len(admin_warnings) == 1
    finally:
        db.close()

    # 4. Send 3 more SMS -> 12/10 (120%, overage=2, est cost = 2 * 0.25 = 0.50)
    db = SessionLocal()
    try:
        for i in range(3):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198000001{i:02d}",
                owner_name="Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        db.commit()

        clinic_exceeded = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id == clinic_id,
                InAppNotification.recipient_scope == SCOPE_CLINIC,
                InAppNotification.event_type == EVENT_CLINIC_QUOTA_EXCEEDED,
            )
        ).all()
        admin_exceeded = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id == clinic_id,
                InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                InAppNotification.event_type == EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED,
            )
        ).all()
        assert len(clinic_exceeded) == 1
        assert len(admin_exceeded) == 1
    finally:
        db.close()

    # Verify Clinic Portal /auth/me & Super Admin /details & /plans/quota-usage reflect overage
    me_res = clinic_client.get("/api/clinic-portal/auth/me")
    assert me_res.status_code == 200
    me_quota = me_res.json()["quotaUsage"]
    assert me_quota["sms"]["used"] == 12
    assert me_quota["sms"]["remaining"] == 0
    assert me_quota["sms"]["overage"] == 2
    assert me_quota["sms"]["estimatedOverageCost"] == 0.5
    assert me_quota["sms"]["alertStatus"] == "exceeded"
    assert len(me_quota["activeAlerts"]) == 1
    assert me_quota["activeAlerts"][0]["severity"] == "exceeded"

    overview_res = admin_client.get("/api/plans/quota-usage?alertStatus=exceeded")
    assert overview_res.status_code == 200, overview_res.text
    ov = overview_res.json()
    matched = [item for item in ov["items"] if item["clinicId"] == str(clinic_id)]
    assert len(matched) == 1
    assert matched[0]["sms"]["overage"] == 2
    assert ov["summary"]["exceededCount"] >= 1

    # 5. Credit SMS Top-Up Pack (+10 SMS) -> totalAllowance = 20, used = 12 (60%), remaining = 8, overage = 0, topupRemaining = 8
    topup_res = admin_client.post(
        f"/api/clinics/{clinic_id}/quota-topups",
        headers={"X-CSRF-Token": admin_csrf},
        json={
            "channel": "sms",
            "topupPackId": sms_pack_id,
            "note": "Test pack credit",
        },
    )
    assert topup_res.status_code == 201, topup_res.text
    tb = topup_res.json()
    assert tb["credit"]["quantity"] == 10
    assert tb["credit"]["amount"] == 20.0
    assert tb["quotaUsage"]["sms"]["totalAllowance"] == 20
    assert tb["quotaUsage"]["sms"]["topupCredited"] == 10
    assert tb["quotaUsage"]["sms"]["remaining"] == 8
    assert tb["quotaUsage"]["sms"]["topupRemaining"] == 8
    assert tb["quotaUsage"]["sms"]["overage"] == 0
    assert tb["quotaUsage"]["sms"]["alertStatus"] == "ok"
    assert tb["quotaUsage"]["activeAlerts"] == []

    # 6. Send 4 more SMS -> 16/20 (80%) should re-trigger warning alert since top-up cleared flags
    db = SessionLocal()
    try:
        for i in range(4):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198000002{i:02d}",
                owner_name="Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        db.commit()

        clinic_warnings_after = db.scalars(
            select(InAppNotification).where(
                InAppNotification.clinic_id == clinic_id,
                InAppNotification.recipient_scope == SCOPE_CLINIC,
                InAppNotification.event_type == EVENT_CLINIC_QUOTA_WARNING,
            )
        ).all()
        assert len(clinic_warnings_after) == 2
    finally:
        db.close()

    # 7. Super Admin details endpoint also exposes current quotaUsage
    details_res = admin_client.get(f"/api/clinics/{clinic_id}/details")
    assert details_res.status_code == 200
    det_quota = details_res.json()["quotaUsage"]
    assert det_quota["sms"]["used"] == 16
    assert det_quota["sms"]["remaining"] == 4
    assert det_quota["sms"]["alertStatus"] == "approaching"
    assert len(det_quota["topupCredits"]) == 1


def test_dispatch_template_notifications_meters_email_and_sms_with_isolated_transports():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Dispatch",
        sms_quota=5,
        email_quota=4,
    )
    clinic_id, clinic_client = _create_clinic_and_session("10002")

    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200

    db = SessionLocal()
    try:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        orig_smtp = smtp_row.enabled if smtp_row else None
        orig_sms = sms_row.enabled if sms_row else None

        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}", secret_json="{}")
            db.add(smtp_row)
        else:
            smtp_row.enabled = True
        if sms_row is None:
            sms_row = CommunicationChannelSetting(channel="sms", enabled=True, config_json="{}", secret_json="{}")
            db.add(sms_row)
        else:
            sms_row.enabled = True

        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "appointment_booked_patient",
            )
        )
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_booked_patient",
            )
        )
        orig_email_active = email_tpl.is_active if email_tpl else None
        orig_sms_active = sms_tpl.is_active if sms_tpl else None
        if email_tpl:
            email_tpl.is_active = True
        if sms_tpl:
            sms_tpl.is_active = True
        db.commit()

        try:
            with (
                patch(
                    "app.services.notification_service.send_template_email",
                    return_value=DeliveryResult(attempted=True, sent=True),
                ),
                patch(
                    "app.services.notification_service.send_template_sms",
                    return_value=DeliveryResult(attempted=True, sent=True),
                ),
            ):
                for idx in range(4):
                    dispatch_template_notifications(
                        db,
                        template_key="appointment_booked_patient",
                        owner_type="patient",
                        owner_name=f"Patient {idx}",
                        to_email=f"p{idx}{TEST_EMAIL_SUFFIX}",
                        to_phone=f"+9197000000{idx:02d}",
                        variables={"patient_name": f"Patient {idx}", "token_code": f"T-{idx}"},
                        clinic_id=clinic_id,
                    )
        finally:
            if orig_smtp is not None and smtp_row:
                smtp_row.enabled = orig_smtp
            if orig_sms is not None and sms_row:
                sms_row.enabled = orig_sms
            if orig_email_active is not None and email_tpl:
                email_tpl.is_active = orig_email_active
            if orig_sms_active is not None and sms_tpl:
                sms_tpl.is_active = orig_sms_active
            db.commit()
    finally:
        db.close()

    # 4 emails / 4 quota = 100% (exceeded), 4 sms / 5 quota = 80% (approaching)
    month = current_usage_month_ist()
    res = clinic_client.get(f"/api/clinic-portal/quota-usage?month={month}")
    assert res.status_code == 200
    body = res.json()
    assert body["email"]["used"] == 4
    assert body["email"]["remaining"] == 0
    assert body["email"]["alertStatus"] == "exceeded"
    assert body["sms"]["used"] == 4
    assert body["sms"]["remaining"] == 1
    assert body["sms"]["alertStatus"] == "approaching"
    assert len(body["activeAlerts"]) == 2


def test_clinic_admin_request_topup_pack_and_custom_quantity():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} TopUpRequest",
        sms_quota=10,
        email_quota=10,
        sms_unit_rate=0.30,
        email_unit_rate=0.15,
    )
    clinic_id, clinic_client = _create_clinic_and_session("33001")
    clinic_csrf = clinic_client.cookies.get("digiq_clinic_csrf_token")
    assert clinic_csrf

    # 1. Clinic without a Fixed Monthly plan cannot request a top-up
    no_plan_res = clinic_client.post(
        "/api/clinic-portal/quota-usage/topup-request",
        headers={"X-CSRF-Token": clinic_csrf},
        json={"channel": "sms", "quantity": 500},
    )
    assert no_plan_res.status_code == 400, no_plan_res.text
    assert no_plan_res.json()["code"] == "FIXED_MONTHLY_PLAN_REQUIRED"

    # Assign Fixed Monthly plan
    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text

    sms_pack = next(p for p in plan["topupPacks"] if p["channel"] == "sms")
    month = current_usage_month_ist()

    with patch(
        "app.services.support_ticket_service.enqueue_template_notifications",
        return_value=True,
    ):
        # 2. Request a configured SMS top-up pack with optional note
        pack_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "channel": "sms",
                "topupPackId": sms_pack["id"],
                "usageMonth": month,
                "note": "Heavy OPD schedule this week, please credit ASAP.",
            },
        )
        assert pack_req.status_code == 201, pack_req.text
        pack_body = pack_req.json()
        assert pack_body["request"]["channel"] == "sms"
        assert pack_body["request"]["topupPackId"] == sms_pack["id"]
        assert pack_body["request"]["quantity"] == sms_pack["quantity"]
        assert pack_body["request"]["estimatedAmount"] == float(sms_pack["price"])
        assert pack_body["ticket"]["categoryKey"] == "onboarding_billing"
        assert pack_body["ticket"]["status"] == "open"
        assert "SMS Top-Up Request" in pack_body["ticket"]["subject"]
        assert "Heavy OPD schedule this week" in pack_body["ticket"]["description"]
        ticket_number = pack_body["ticket"]["ticketNumber"]

        # 3. Verify the ticket is visible to Super Admin in Support Tickets and to the Clinic Portal
        admin_tickets_res = admin_client.get("/api/admin/support/tickets")
        assert admin_tickets_res.status_code == 200, admin_tickets_res.text
        admin_tickets = admin_tickets_res.json()["items"]
        matching = [t for t in admin_tickets if t["ticketNumber"] == ticket_number]
        assert len(matching) == 1
        assert matching[0]["requester"]["type"] == "clinic"
        assert matching[0]["requester"]["id"] == str(clinic_id)

        clinic_tickets_res = clinic_client.get("/api/clinic-portal/support/system-tickets")
        assert clinic_tickets_res.status_code == 200, clinic_tickets_res.text
        clinic_tickets = clinic_tickets_res.json()["tickets"]
        assert any(t["ticketNumber"] == ticket_number for t in clinic_tickets)

        db = SessionLocal()
        try:
            admin_notifs = list(
                db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == clinic_id,
                        InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                        InAppNotification.event_type == "support_ticket_created",
                    )
                ).all()
            )
            assert len(admin_notifs) >= 1
            assert any(ticket_number in n.title for n in admin_notifs)
        finally:
            db.close()

        # 4. Request a custom Email quantity (no pack ID)
        custom_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "channel": "email",
                "quantity": 200,
                "usageMonth": month,
            },
        )
        assert custom_req.status_code == 201, custom_req.text
        custom_body = custom_req.json()
        assert custom_body["request"]["channel"] == "email"
        assert custom_body["request"]["topupPackId"] is None
        assert custom_body["request"]["quantity"] == 200
        assert custom_body["request"]["estimatedAmount"] == 30.0
        assert "Email Top-Up Request" in custom_body["ticket"]["subject"]

        # 5. Channel mismatch fails with 400
        mismatch_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "channel": "email",
                "topupPackId": sms_pack["id"],
            },
        )
        assert mismatch_req.status_code == 400, mismatch_req.text
        assert mismatch_req.json()["code"] == "TOPUP_PACK_CHANNEL_MISMATCH"

        # 6. Missing both pack ID and quantity fails with 400
        missing_qty_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "sms"},
        )
        assert missing_qty_req.status_code == 400, missing_qty_req.text
        assert missing_qty_req.json()["code"] == "INVALID_TOPUP_QUANTITY"


def test_quota_alert_email_templates_dispatch_unmetered_and_deduplicated():
    admin_client, admin_csrf = _login_superadmin()

    # 1. Verify all 4 dedicated quota alert email templates exist and are available
    tpl_res = admin_client.get("/api/communication-templates?channel=email")
    assert tpl_res.status_code == 200, tpl_res.text
    tpl_by_key = {item["templateKey"]: item for item in tpl_res.json()["items"]}
    quota_keys = (
        EVENT_CLINIC_QUOTA_WARNING,
        EVENT_CLINIC_QUOTA_EXCEEDED,
        EVENT_ADMIN_CLINIC_QUOTA_WARNING,
        EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED,
    )
    for key in quota_keys:
        assert key in tpl_by_key, f"Missing quota alert template {key}"
        assert tpl_by_key[key]["eventAvailable"] is True
        assert tpl_by_key[key]["eventUnavailableReason"] is None

    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Email Alerts",
        sms_quota=10,
        email_quota=5,
    )
    clinic_id, clinic_client = _create_clinic_and_session("10003")
    clinic2_id, _ = _create_clinic_and_session("10004")

    for cid in (clinic_id, clinic2_id):
        assign_res = admin_client.put(
            f"/api/clinics/{cid}/plan",
            headers={"X-CSRF-Token": admin_csrf},
            json={"planId": plan["id"]},
        )
        assert assign_res.status_code == 200, assign_res.text

    sent_emails: list[dict] = []

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append(
            {"template_key": template_key, "to_email": to_email, "variables": dict(variables)}
        )
        return DeliveryResult(attempted=True, sent=True)

    db = SessionLocal()
    try:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        orig_smtp = smtp_row.enabled if smtp_row else None
        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(
                channel="smtp", enabled=True, config_json="{}", secret_json="{}"
            )
            db.add(smtp_row)
        else:
            smtp_row.enabled = True

        orig_tpl_states: dict[str, bool] = {}
        tpl_rows: dict[str, CommunicationTemplate] = {}
        for key in quota_keys:
            row = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "email",
                    CommunicationTemplate.template_key == key,
                )
            )
            assert row is not None
            orig_tpl_states[key] = row.is_active
            row.is_active = True
            tpl_rows[key] = row
        db.commit()

        try:
            with patch(
                "app.services.notification_service.send_template_email",
                side_effect=fake_send_email,
            ):
                # 2. Send 4 emails (4/5 = 80% warning) -> triggers clinic & admin warning emails, NOT metered
                for i in range(4):
                    record_communication_log(
                        db,
                        channel="email",
                        recipient=f"patient-e{i}{TEST_EMAIL_SUFFIX}",
                        owner_name="Patient",
                        owner_type="patient",
                        status="sent",
                        template_key="appointment_booked_patient",
                        clinic_id=clinic_id,
                    )
                db.commit()

                clinic_warn_emails = [
                    e for e in sent_emails if e["template_key"] == EVENT_CLINIC_QUOTA_WARNING
                ]
                admin_warn_emails = [
                    e for e in sent_emails if e["template_key"] == EVENT_ADMIN_CLINIC_QUOTA_WARNING
                ]
                assert len(clinic_warn_emails) == 1
                assert clinic_warn_emails[0]["to_email"] == f"clinic10003{TEST_EMAIL_SUFFIX}"
                assert clinic_warn_emails[0]["variables"]["channel_label"] == "Email"
                assert clinic_warn_emails[0]["variables"]["used_count"] == "4"
                assert clinic_warn_emails[0]["variables"]["total_allowance"] == "5"
                assert len(admin_warn_emails) >= 1
                assert all(e["variables"]["channel_label"] == "Email" for e in admin_warn_emails)

                # Quota usage must still be 4 (alert emails NOT metered)
                u4 = clinic_client.get("/api/clinic-portal/quota-usage").json()
                assert u4["email"]["used"] == 4
                assert u4["email"]["remaining"] == 1
                assert u4["email"]["alertStatus"] == "approaching"

                # 3. Send 5th email (5/5 = 100% exceeded) -> triggers exceeded emails once, NOT metered
                sent_emails.clear()
                record_communication_log(
                    db,
                    channel="email",
                    recipient=f"patient-e5{TEST_EMAIL_SUFFIX}",
                    owner_name="Patient",
                    owner_type="patient",
                    status="sent",
                    template_key="appointment_booked_patient",
                    clinic_id=clinic_id,
                )
                # 6th email (6/5 = 120% overage) -> MUST NOT send duplicate exceeded emails in same month
                record_communication_log(
                    db,
                    channel="email",
                    recipient=f"patient-e6{TEST_EMAIL_SUFFIX}",
                    owner_name="Patient",
                    owner_type="patient",
                    status="sent",
                    template_key="appointment_booked_patient",
                    clinic_id=clinic_id,
                )
                db.commit()

                clinic_exc_emails = [
                    e for e in sent_emails if e["template_key"] == EVENT_CLINIC_QUOTA_EXCEEDED
                ]
                admin_exc_emails = [
                    e for e in sent_emails if e["template_key"] == EVENT_ADMIN_CLINIC_QUOTA_EXCEEDED
                ]
                assert len(clinic_exc_emails) == 1
                assert len(admin_exc_emails) >= 1
                # No duplicate warning emails either
                assert not [e for e in sent_emails if e["template_key"] == EVENT_CLINIC_QUOTA_WARNING]

                u6 = clinic_client.get("/api/clinic-portal/quota-usage").json()
                assert u6["email"]["used"] == 6
                assert u6["email"]["overage"] == 1

                # 4. Send 9 SMS (8th hits 80%, 9th stays at 90%) -> triggers SMS warning email ONCE and does NOT increment email quota
                sent_emails.clear()
                for i in range(9):
                    record_communication_log(
                        db,
                        channel="sms",
                        recipient=f"+9198111100{i:02d}",
                        owner_name="Patient",
                        owner_type="patient",
                        status="sent",
                        template_key="appointment_booked_patient",
                        clinic_id=clinic_id,
                    )
                db.commit()

                sms_clinic_warn = [
                    e for e in sent_emails if e["template_key"] == EVENT_CLINIC_QUOTA_WARNING
                ]
                sms_admin_warn = [
                    e for e in sent_emails if e["template_key"] == EVENT_ADMIN_CLINIC_QUOTA_WARNING
                ]
                assert len(sms_clinic_warn) == 1
                assert sms_clinic_warn[0]["variables"]["channel_label"] == "SMS"
                assert len(sms_admin_warn) >= 1
                assert all(e["variables"]["channel_label"] == "SMS" for e in sms_admin_warn)

                # Email counter still 6 (SMS warning emails not metered against Email quota)
                u_after_sms = clinic_client.get("/api/clinic-portal/quota-usage").json()
                assert u_after_sms["email"]["used"] == 6
                assert u_after_sms["sms"]["used"] == 9

                # 5. Inactive template toggle skips clinic warning email while still sending active admin email
                tpl_rows[EVENT_CLINIC_QUOTA_WARNING].is_active = False
                db.commit()
                sent_emails.clear()

                for i in range(8):
                    record_communication_log(
                        db,
                        channel="sms",
                        recipient=f"+9198222200{i:02d}",
                        owner_name="Patient",
                        owner_type="patient",
                        status="sent",
                        template_key="appointment_booked_patient",
                        clinic_id=clinic2_id,
                    )
                db.commit()

                assert not [
                    e for e in sent_emails if e["template_key"] == EVENT_CLINIC_QUOTA_WARNING
                ]
                assert len(
                    [e for e in sent_emails if e["template_key"] == EVENT_ADMIN_CLINIC_QUOTA_WARNING]
                ) >= 1
        finally:
            if orig_smtp is not None and smtp_row:
                smtp_row.enabled = orig_smtp
            for key, orig_active in orig_tpl_states.items():
                if key in tpl_rows:
                    tpl_rows[key].is_active = orig_active
            db.commit()
    finally:
        db.close()


def test_super_admin_credit_topup_directly_from_support_ticket():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} TicketCredit",
        sms_quota=10,
        email_quota=15,
        sms_unit_rate=0.30,
        email_unit_rate=0.15,
    )
    clinic_id, clinic_client = _create_clinic_and_session("33002")
    clinic_csrf = clinic_client.cookies.get("digiq_clinic_csrf_token")
    assert clinic_csrf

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
        # 1. Clinic requests an SMS top-up pack
        pack_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "channel": "sms",
                "topupPackId": sms_pack["id"],
                "usageMonth": month,
                "note": "Please credit before morning OPD.",
            },
        )
        assert pack_req.status_code == 201, pack_req.text
        pack_ticket = pack_req.json()["ticket"]
        ticket_id = pack_ticket["id"]

        # Structured topupRequest metadata is present on creation, list, and detail
        assert pack_ticket["topupRequest"] is not None
        assert pack_ticket["topupRequest"]["channel"] == "sms"
        assert pack_ticket["topupRequest"]["topupPackId"] == sms_pack["id"]
        assert pack_ticket["topupRequest"]["quantity"] == sms_pack["quantity"]
        assert pack_ticket["topupRequest"]["usageMonth"] == month
        assert pack_ticket["topupRequest"]["estimatedAmount"] == float(sms_pack["price"])
        assert pack_ticket["topupRequest"]["status"] == "pending"
        assert pack_ticket["topupRequest"]["isCustomQuantity"] is False

        detail_res = admin_client.get(f"/api/admin/support/tickets/{ticket_id}")
        assert detail_res.status_code == 200, detail_res.text
        detail_ticket = detail_res.json()["ticket"]
        assert detail_ticket["topupRequest"]["status"] == "pending"
        assert detail_ticket["topupRequest"]["planName"] == plan["name"]

        # 2. Super Admin credits top-up + replies + resolves in one step
        credit_res = admin_client.post(
            f"/api/admin/support/tickets/{ticket_id}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={
                "replyMessage": "Your SMS top-up pack has been credited and is ready to use.",
                "resolveTicket": True,
            },
        )
        assert credit_res.status_code == 201, credit_res.text
        credit_body = credit_res.json()
        assert credit_body["credit"]["channel"] == "sms"
        assert credit_body["credit"]["quantity"] == sms_pack["quantity"]
        assert credit_body["credit"]["topupPackId"] == sms_pack["id"]
        assert credit_body["quotaUsage"]["sms"]["topupCredited"] == sms_pack["quantity"]
        assert credit_body["quotaUsage"]["sms"]["totalAllowance"] == 10 + sms_pack["quantity"]

        updated_ticket = credit_body["ticket"]
        assert updated_ticket["status"] == "resolved"
        assert updated_ticket["topupRequest"]["status"] == "credited"
        assert updated_ticket["topupRequest"]["creditedCreditId"] == credit_body["credit"]["id"]
        assert updated_ticket["topupRequest"]["creditedQuantity"] == sms_pack["quantity"]
        assert updated_ticket["topupRequest"]["creditedAt"] is not None
        assert len(updated_ticket["replies"]) == 1
        assert "credited" in updated_ticket["replies"][0]["message"].lower()

        # 3. Duplicate credit attempt is rejected with 409
        dup_res = admin_client.post(
            f"/api/admin/support/tickets/{ticket_id}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={"resolveTicket": True},
        )
        assert dup_res.status_code == 409, dup_res.text
        assert dup_res.json()["code"] == "TOPUP_ALREADY_CREDITED"

        # 4. Custom Email quantity request credited WITHOUT resolving (with reply)
        custom_req = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "channel": "email",
                "quantity": 120,
                "usageMonth": month,
            },
        )
        assert custom_req.status_code == 201, custom_req.text
        custom_ticket = custom_req.json()["ticket"]
        assert custom_ticket["topupRequest"]["isCustomQuantity"] is True
        assert custom_ticket["topupRequest"]["quantity"] == 120
        assert custom_ticket["topupRequest"]["estimatedAmount"] == 18.0

        custom_credit_res = admin_client.post(
            f"/api/admin/support/tickets/{custom_ticket['id']}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={
                "quantity": 150,
                "amount": 22.5,
                "note": "Bonus 30 emails included",
                "replyMessage": "Credited 150 emails for this month.",
                "resolveTicket": False,
            },
        )
        assert custom_credit_res.status_code == 201, custom_credit_res.text
        cb = custom_credit_res.json()
        assert cb["credit"]["quantity"] == 150
        assert cb["credit"]["amount"] == 22.5
        assert cb["quotaUsage"]["email"]["topupCredited"] == 150
        assert cb["ticket"]["status"] == "replied"
        assert cb["ticket"]["topupRequest"]["status"] == "credited"
        assert cb["ticket"]["topupRequest"]["creditedQuantity"] == 150

        # 5. Non-top-up clinic ticket cannot be credited via this endpoint
        regular_ticket_res = clinic_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "categoryKey": "onboarding_billing",
                "subject": "Invoice copy needed",
                "description": "Please share last month GST invoice copy.",
            },
        )
        assert regular_ticket_res.status_code == 201, regular_ticket_res.text
        reg_ticket = regular_ticket_res.json()["ticket"]
        assert reg_ticket["topupRequest"] is None

        non_topup_res = admin_client.post(
            f"/api/admin/support/tickets/{reg_ticket['id']}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={"resolveTicket": True},
        )
        assert non_topup_res.status_code == 400, non_topup_res.text
        assert non_topup_res.json()["code"] == "NOT_A_TOPUP_TICKET"


def test_super_admin_pending_topup_filter_and_summary_count():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} PendingFilter",
        sms_quota=10,
        email_quota=15,
        sms_unit_rate=0.30,
        email_unit_rate=0.15,
    )
    clinic_id, clinic_client = _create_clinic_and_session("33003")
    clinic_csrf = clinic_client.cookies.get("digiq_clinic_csrf_token")
    assert clinic_csrf

    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text

    sms_pack = next(p for p in plan["topupPacks"] if p["channel"] == "sms")
    month = current_usage_month_ist()

    baseline_res = admin_client.get("/api/admin/support/tickets?pageSize=100")
    assert baseline_res.status_code == 200, baseline_res.text
    baseline_pending = baseline_res.json()["summary"]["pendingTopups"]
    baseline_credited = baseline_res.json()["summary"]["creditedTopups"]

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
        # Create two top-up requests (SMS + Email) and one general onboarding/billing inquiry
        sms_tkt = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "sms", "topupPackId": sms_pack["id"], "usageMonth": month},
        )
        assert sms_tkt.status_code == 201, sms_tkt.text
        sms_ticket_id = sms_tkt.json()["ticket"]["id"]

        email_tkt = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "email", "quantity": 100, "usageMonth": month},
        )
        assert email_tkt.status_code == 201, email_tkt.text
        email_ticket_id = email_tkt.json()["ticket"]["id"]

        regular_tkt = clinic_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "categoryKey": "onboarding_billing",
                "subject": "General billing query",
                "description": "Need updated GST billing address on invoice.",
            },
        )
        assert regular_tkt.status_code == 201, regular_tkt.text
        regular_ticket_id = regular_tkt.json()["ticket"]["id"]

        # Super Admin notifications for pending top-up requests link directly to Pending Top-Ups & ticket
        notif_res = admin_client.get("/api/admin/notifications?pageSize=50")
        assert notif_res.status_code == 200, notif_res.text
        notifs = notif_res.json()["items"]
        sms_notif = next(
            (n for n in notifs if (n.get("metadata") or {}).get("ticketId") == sms_ticket_id and n["eventType"] == "support_ticket_created"),
            None,
        )
        email_notif = next(
            (n for n in notifs if (n.get("metadata") or {}).get("ticketId") == email_ticket_id and n["eventType"] == "support_ticket_created"),
            None,
        )
        regular_notif = next(
            (n for n in notifs if (n.get("metadata") or {}).get("ticketId") == regular_ticket_id and n["eventType"] == "support_ticket_created"),
            None,
        )
        assert sms_notif is not None
        assert sms_notif["metadata"]["linkTarget"] == f"/support-tickets?topup=pending&ticket={sms_ticket_id}"
        assert email_notif is not None
        assert email_notif["metadata"]["linkTarget"] == f"/support-tickets?topup=pending&ticket={email_ticket_id}"
        assert regular_notif is not None
        assert regular_notif["metadata"]["linkTarget"] == f"/support-tickets?ticket={regular_ticket_id}"

        # Clinic follow-up reply on a pending top-up ticket also links to Pending Top-Ups & ticket
        clinic_reply_res = clinic_client.post(
            f"/api/clinic-portal/support/tickets/{sms_ticket_id}/replies",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"message": "Payment transfer completed, please credit urgently."},
        )
        assert clinic_reply_res.status_code == 201, clinic_reply_res.text
        reply_notifs = admin_client.get("/api/admin/notifications?pageSize=50").json()["items"]
        clinic_reply_notif = next(
            (n for n in reply_notifs if (n.get("metadata") or {}).get("ticketId") == sms_ticket_id and n["eventType"] == "support_ticket_replied"),
            None,
        )
        assert clinic_reply_notif is not None
        assert clinic_reply_notif["metadata"]["linkTarget"] == f"/support-tickets?topup=pending&ticket={sms_ticket_id}"

        # Summary reports +2 pending top-ups and topup=pending isolates them from regular billing tickets
        pending_res = admin_client.get("/api/admin/support/tickets?topup=pending&pageSize=100")
        assert pending_res.status_code == 200, pending_res.text
        pending_body = pending_res.json()
        assert pending_body["summary"]["pendingTopups"] == baseline_pending + 2
        pending_ids = {t["id"] for t in pending_body["items"]}
        assert sms_ticket_id in pending_ids
        assert email_ticket_id in pending_ids
        assert regular_ticket_id not in pending_ids
        assert all(
            t["topupRequest"] is not None and t["topupRequest"]["status"] == "pending" and t["status"] != "resolved"
            for t in pending_body["items"]
        )

        # Replying to a pending top-up without crediting keeps it in pending top-ups
        reply_res = admin_client.post(
            f"/api/admin/support/tickets/{sms_ticket_id}/replies",
            headers={"X-CSRF-Token": admin_csrf},
            json={"message": "Checking payment reference before crediting."},
        )
        assert reply_res.status_code == 201, reply_res.text
        still_pending = admin_client.get("/api/admin/support/tickets?topup=pending&pageSize=100").json()
        assert still_pending["summary"]["pendingTopups"] == baseline_pending + 2
        assert sms_ticket_id in {t["id"] for t in still_pending["items"]}

        # Crediting SMS top-up (without resolving) removes it from topup=pending and moves it to topup=credited
        credit_res = admin_client.post(
            f"/api/admin/support/tickets/{sms_ticket_id}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={"resolveTicket": False, "replyMessage": "Credited."},
        )
        assert credit_res.status_code == 201, credit_res.text

        after_credit = admin_client.get("/api/admin/support/tickets?topup=pending&pageSize=100").json()
        assert after_credit["summary"]["pendingTopups"] == baseline_pending + 1
        after_credit_ids = {t["id"] for t in after_credit["items"]}
        assert sms_ticket_id not in after_credit_ids
        assert email_ticket_id in after_credit_ids

        credited_res = admin_client.get("/api/admin/support/tickets?topup=credited&pageSize=100").json()
        assert credited_res["summary"]["creditedTopups"] == baseline_credited + 1
        assert sms_ticket_id in {t["id"] for t in credited_res["items"]}
        assert email_ticket_id not in {t["id"] for t in credited_res["items"]}

        # Resolving the Email top-up ticket without crediting also removes it from pending top-ups
        resolve_res = admin_client.post(
            f"/api/admin/support/tickets/{email_ticket_id}/resolve",
            headers={"X-CSRF-Token": admin_csrf},
        )
        assert resolve_res.status_code == 200, resolve_res.text

        after_resolve = admin_client.get("/api/admin/support/tickets?topup=pending&pageSize=100").json()
        assert after_resolve["summary"]["pendingTopups"] == baseline_pending
        assert after_resolve["summary"]["creditedTopups"] == baseline_credited + 1
        assert email_ticket_id not in {t["id"] for t in after_resolve["items"]}


def test_clinic_topup_request_history_filters_by_status_and_channel():
    admin_client, admin_csrf = _login_superadmin()
    plan = _create_fixed_monthly_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} HistoryFilter",
        sms_quota=10,
        email_quota=15,
        sms_unit_rate=0.30,
        email_unit_rate=0.15,
    )
    clinic_id, clinic_client = _create_clinic_and_session("33004")
    clinic_csrf = clinic_client.cookies.get("digiq_clinic_csrf_token")
    assert clinic_csrf

    assign_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan["id"]},
    )
    assert assign_res.status_code == 200, assign_res.text

    sms_pack = next(p for p in plan["topupPacks"] if p["channel"] == "sms")
    target_month = "2026-11"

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
        # 1. Pending SMS request
        pending_sms = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "sms", "topupPackId": sms_pack["id"], "usageMonth": target_month},
        )
        assert pending_sms.status_code == 201, pending_sms.text
        pending_sms_id = pending_sms.json()["ticket"]["id"]

        # 2. Credited Email request
        credited_email = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "email", "quantity": 250, "usageMonth": target_month},
        )
        assert credited_email.status_code == 201, credited_email.text
        credited_email_id = credited_email.json()["ticket"]["id"]

        credit_res = admin_client.post(
            f"/api/admin/support/tickets/{credited_email_id}/credit-topup",
            headers={"X-CSRF-Token": admin_csrf},
            json={"resolveTicket": True, "replyMessage": "Credited email pack."},
        )
        assert credit_res.status_code == 201, credit_res.text

        # 3. Closed SMS request (resolved without crediting)
        closed_sms = clinic_client.post(
            "/api/clinic-portal/quota-usage/topup-request",
            headers={"X-CSRF-Token": clinic_csrf},
            json={"channel": "sms", "quantity": 100, "usageMonth": target_month},
        )
        assert closed_sms.status_code == 201, closed_sms.text
        closed_sms_id = closed_sms.json()["ticket"]["id"]

        resolve_res = admin_client.post(
            f"/api/admin/support/tickets/{closed_sms_id}/resolve",
            headers={"X-CSRF-Token": admin_csrf},
        )
        assert resolve_res.status_code == 200, resolve_res.text

    # Unfiltered returns all 3 requests and preserves selected month
    all_res = clinic_client.get(f"/api/clinic-portal/quota-usage?month={target_month}")
    assert all_res.status_code == 200, all_res.text
    all_body = all_res.json()
    assert all_body["usageMonth"] == target_month
    assert {r["ticketId"] for r in all_body["topupRequests"]} == {
        pending_sms_id,
        credited_email_id,
        closed_sms_id,
    }

    # Filter by status preserves selected month
    for status_val, expected_id in (
        ("pending", pending_sms_id),
        ("credited", credited_email_id),
        ("closed", closed_sms_id),
    ):
        res = clinic_client.get(
            f"/api/clinic-portal/quota-usage?month={target_month}&topupStatus={status_val}"
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["usageMonth"] == target_month
        assert [r["ticketId"] for r in body["topupRequests"]] == [expected_id]

    # Filter by channel preserves selected month
    sms_res = clinic_client.get(
        f"/api/clinic-portal/quota-usage?month={target_month}&topupChannel=sms"
    )
    assert sms_res.status_code == 200, sms_res.text
    assert sms_res.json()["usageMonth"] == target_month
    assert {r["ticketId"] for r in sms_res.json()["topupRequests"]} == {
        pending_sms_id,
        closed_sms_id,
    }

    email_res = clinic_client.get(
        f"/api/clinic-portal/quota-usage?month={target_month}&topupChannel=email"
    )
    assert email_res.status_code == 200, email_res.text
    assert email_res.json()["usageMonth"] == target_month
    assert [r["ticketId"] for r in email_res.json()["topupRequests"]] == [credited_email_id]

    # Combined status + channel filter on Super Admin endpoint
    combo_res = admin_client.get(
        f"/api/clinics/{clinic_id}/quota-usage?month={target_month}&topupStatus=closed&topupChannel=sms"
    )
    assert combo_res.status_code == 200, combo_res.text
    assert combo_res.json()["usageMonth"] == target_month
    assert [r["ticketId"] for r in combo_res.json()["topupRequests"]] == [closed_sms_id]

    # Invalid filter returns 400
    bad_status = clinic_client.get(
        f"/api/clinic-portal/quota-usage?month={target_month}&topupStatus=bogus"
    )
    assert bad_status.status_code == 400
    assert bad_status.json()["code"] == "INVALID_TOPUP_STATUS_FILTER"

    bad_channel = clinic_client.get(
        f"/api/clinic-portal/quota-usage?month={target_month}&topupChannel=whatsapp"
    )
    assert bad_channel.status_code == 400
    assert bad_channel.json()["code"] == "INVALID_TOPUP_CHANNEL_FILTER"


