"""
Tests for inclusive plan expiry calculations, days-remaining math,
SMS/Email quota reset on plan changes, and plan usage history archiving.
"""

from __future__ import annotations

import secrets
import sys
import uuid
from datetime import datetime, timedelta, timezone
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
    ClinicPlanUsageHistory,
    ClinicRegistration,
    ClinicSession,
    CommunicationLog,
    InAppNotification,
    SubscriptionPlan,
    SupportTicket,
    utcnow,
)
from app.security import hash_password, hash_session_token, login_rate_limiter  # noqa: E402
from app.services.clinic_quota_service import (  # noqa: E402
    IST,
    add_billing_cycle,
    compute_clinic_plan_expiry_info,
    format_date_ist,
)
from app.services.communication_log_service import record_communication_log  # noqa: E402
from app.services.messaging_service import DeliveryResult  # noqa: E402

TEST_PASSWORD = f"DigiQ#Reset!{secrets.token_hex(6)}A9"
TEST_PLAN_PREFIX = "Test Plan Reset T560"
TEST_PHONE_PREFIX = "+9199956"
TEST_EMAIL_SUFFIX = "@test-reset-t560.digiq.in"
CLINIC_PW = "ClinicReset#2026!"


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
                delete(SupportTicket).where(SupportTicket.requester_clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(CommunicationLog).where(CommunicationLog.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(ClinicPlanUsageHistory).where(
                    ClinicPlanUsageHistory.clinic_id.in_(clinic_ids)
                )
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
            delete(AdminAuditLog).where(
                AdminAuditLog.description.like(f"%{TEST_PLAN_PREFIX}%")
                | AdminAuditLog.description.like("%Reset Test Clinic T560%")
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


def _create_trial_clinic_and_session(suffix: str) -> tuple[uuid.UUID, TestClient]:
    db = SessionLocal()
    try:
        now = utcnow()
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}{suffix}",
            email=f"clinic{suffix}{TEST_EMAIL_SUFFIX}",
            clinic_name=f"Reset Test Clinic T560 {suffix}",
            slug=f"reset-test-t560-{suffix}-{secrets.token_hex(3)}",
            clinic_type="individual",
            password_hash=hash_password(CLINIC_PW),
            status="active",
            trial_started_at=now - timedelta(days=5),
            trial_ends_at=now + timedelta(days=25),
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
            expires_at=now + timedelta(hours=4),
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


def _create_plan(
    admin_client: TestClient,
    csrf: str,
    *,
    name: str,
    billing_cycle: str = "monthly",
    sms_quota: int = 10,
    email_quota: int = 5,
) -> dict:
    res = admin_client.post(
        "/api/plans",
        headers={"X-CSRF-Token": csrf},
        json={
            "name": name,
            "planCode": f"T560{secrets.token_hex(2).upper()}",
            "targetType": "both",
            "pricingModel": "fixed_monthly_quota",
            "billingCycle": billing_cycle,
            "baseAmount": 1499,
            "monthlySmsQuota": sms_quota,
            "monthlyEmailQuota": email_quota,
            "smsTopupPerUnitPrice": 0.25,
            "emailTopupPerUnitPrice": 0.10,
            "features": ["queue_token_management", "sms_notifications", "email_notifications"],
            "status": "active",
            "topupPacks": [],
        },
    )
    assert res.status_code == 201, res.text
    return res.json()["plan"]


def test_inclusive_billing_cycle_expiry_and_days_remaining():
    start_ist = datetime(2026, 12, 14, 11, 30, 0, tzinfo=IST)
    start_utc = start_ist.astimezone(timezone.utc)

    # Monthly: 14 Dec 2026 -> 13 Jan 2027 23:59:59 IST
    monthly_exp = add_billing_cycle(start_utc, "monthly")
    monthly_exp_ist = monthly_exp.astimezone(IST)
    assert (monthly_exp_ist.year, monthly_exp_ist.month, monthly_exp_ist.day) == (2027, 1, 13)
    assert (monthly_exp_ist.hour, monthly_exp_ist.minute, monthly_exp_ist.second) == (23, 59, 59)
    assert format_date_ist(monthly_exp) == "13 Jan 2027"

    # Quarterly: 14 Dec 2026 -> 13 Mar 2027 23:59:59 IST
    quarterly_exp = add_billing_cycle(start_utc, "quarterly")
    quarterly_exp_ist = quarterly_exp.astimezone(IST)
    assert (quarterly_exp_ist.year, quarterly_exp_ist.month, quarterly_exp_ist.day) == (2027, 3, 13)
    assert format_date_ist(quarterly_exp) == "13 Mar 2027"

    # Yearly: 14 Dec 2026 -> 13 Dec 2027 23:59:59 IST
    yearly_exp = add_billing_cycle(start_utc, "yearly")
    yearly_exp_ist = yearly_exp.astimezone(IST)
    assert (yearly_exp_ist.year, yearly_exp_ist.month, yearly_exp_ist.day) == (2027, 12, 13)
    assert format_date_ist(yearly_exp) == "13 Dec 2027"

    # Month-start boundary: 01 Jan 2027 -> 31 Jan 2027
    jan1_exp = add_billing_cycle(datetime(2027, 1, 1, 9, 0, 0, tzinfo=IST), "monthly")
    assert format_date_ist(jan1_exp) == "31 Jan 2027"

    # Month-end clamping: 31 Jan 2027 -> 27 Feb 2027
    jan31_exp = add_billing_cycle(datetime(2027, 1, 31, 9, 0, 0, tzinfo=IST), "monthly")
    assert format_date_ist(jan31_exp) == "27 Feb 2027"

    # Days remaining inclusive checks on 14 Dec 2026 -> 13 Jan 2027 plan
    dummy_plan_id = uuid.uuid4()
    plan = SubscriptionPlan(
        id=dummy_plan_id,
        name="Dummy Monthly",
        billing_cycle="monthly",
        pricing_model="fixed_monthly_quota",
        target_type="both",
        base_amount=1000,
        status="active",
    )
    clinic = ClinicRegistration(
        id=uuid.uuid4(),
        phone="+919995699999",
        clinic_name="Expiry Math Clinic",
        slug="expiry-math-clinic",
        subscription_plan_id=dummy_plan_id,
        plan_started_at=start_utc,
        plan_expires_at=monthly_exp,
    )

    # On 14 Dec 2026 (morning and late night) -> 31 days remaining
    for hour, minute in ((0, 5), (14, 30), (23, 59)):
        info = compute_clinic_plan_expiry_info(
            clinic,
            plan,
            now=datetime(2026, 12, 14, hour, minute, 0, tzinfo=IST).astimezone(timezone.utc),
        )
        assert info["daysRemaining"] == 31
        assert info["isExpired"] is False
        assert info["planStatus"] == "active"

    # On 09 Jan 2027 -> 5 days remaining (expiring_soon)
    info_5d = compute_clinic_plan_expiry_info(
        clinic,
        plan,
        now=datetime(2027, 1, 9, 10, 0, 0, tzinfo=IST).astimezone(timezone.utc),
    )
    assert info_5d["daysRemaining"] == 5
    assert info_5d["isExpiringSoon"] is True
    assert info_5d["planStatus"] == "expiring_soon"

    # On 13 Jan 2027 (final day) -> 1 day remaining
    info_last = compute_clinic_plan_expiry_info(
        clinic,
        plan,
        now=datetime(2027, 1, 13, 22, 0, 0, tzinfo=IST).astimezone(timezone.utc),
    )
    assert info_last["daysRemaining"] == 1
    assert info_last["isExpired"] is False
    assert info_last["isExpiringSoon"] is True

    # On 14 Jan 2027 00:00:00 IST (next day) -> Expired
    info_expired = compute_clinic_plan_expiry_info(
        clinic,
        plan,
        now=datetime(2027, 1, 14, 0, 0, 0, tzinfo=IST).astimezone(timezone.utc),
    )
    assert info_expired["daysRemaining"] == 0
    assert info_expired["isExpired"] is True
    assert info_expired["planStatus"] == "expired"


def test_quota_reset_and_usage_history_across_trial_upgrade_switch_renewal_and_removal():
    with patch(
        "app.services.notification_service.send_template_email",
        return_value=DeliveryResult(attempted=True, sent=True),
    ):
        _run_quota_reset_and_history_lifecycle()


def _run_quota_reset_and_history_lifecycle():
    admin_client, admin_csrf = _login_superadmin()
    plan_a = _create_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Starter",
        sms_quota=10,
        email_quota=5,
    )
    plan_b = _create_plan(
        admin_client,
        admin_csrf,
        name=f"{TEST_PLAN_PREFIX} Growth",
        sms_quota=25,
        email_quota=15,
    )
    clinic_id, clinic_client = _create_trial_clinic_and_session("20001")

    # 1. During Free Trial, send 6 SMS and 4 Emails
    db = SessionLocal()
    try:
        for i in range(6):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198560000{i:02d}",
                owner_name="Trial Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        for i in range(4):
            record_communication_log(
                db,
                channel="email",
                recipient=f"trial{i}{TEST_EMAIL_SUFFIX}",
                owner_name="Trial Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        db.commit()
    finally:
        db.close()

    trial_quota = clinic_client.get("/api/clinic-portal/quota-usage")
    assert trial_quota.status_code == 200
    tq = trial_quota.json()
    assert tq["sms"]["used"] == 6
    assert tq["email"]["used"] == 4
    assert tq["currentPeriod"]["planName"] == "Free Trial"
    assert tq["currentPeriod"]["isFreeTrial"] is True
    assert tq["planUsageHistory"] == []

    # 2. Upgrade from Free Trial -> Plan A (explicit start date 2026-12-14 to verify inclusive default expiry)
    upgrade_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan_a["id"], "planStartedAt": "2026-12-14"},
    )
    assert upgrade_res.status_code == 200, upgrade_res.text
    up_quota = upgrade_res.json()["quotaUsage"]
    assert up_quota["planExpiry"]["planStartDateDisplay"] == "14 Dec 2026"
    assert up_quota["planExpiry"]["planExpiryDateDisplay"] == "13 Jan 2027"
    assert up_quota["sms"]["used"] == 0
    assert up_quota["sms"]["remaining"] == 10
    assert up_quota["email"]["used"] == 0
    assert up_quota["email"]["remaining"] == 5
    assert up_quota["activeAlerts"] == []
    assert up_quota["currentPeriod"]["planName"] == plan_a["name"]
    assert up_quota["currentPeriod"]["smsUsed"] == 0
    assert up_quota["currentPeriod"]["emailUsed"] == 0

    assert len(up_quota["planUsageHistory"]) == 1
    trial_hist = up_quota["planUsageHistory"][0]
    assert trial_hist["planName"] == "Free Trial"
    assert trial_hist["isFreeTrial"] is True
    assert trial_hist["smsUsed"] == 6
    assert trial_hist["emailUsed"] == 4
    assert trial_hist["smsQuota"] is None
    assert trial_hist["emailQuota"] is None
    assert trial_hist["transitionReason"] == "trial_converted"
    assert trial_hist["transitionReasonLabel"] == "Upgraded from Trial"

    # Historical communication logs remain untouched
    db = SessionLocal()
    try:
        comm_count = len(
            db.scalars(
                select(CommunicationLog).where(CommunicationLog.clinic_id == clinic_id)
            ).all()
        )
        assert comm_count == 10
    finally:
        db.close()

    # 3. Exhaust Plan A SMS quota (10/10) and send 3 emails -> booking lock activates
    db = SessionLocal()
    try:
        for i in range(10):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198560100{i:02d}",
                owner_name="Plan A Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        for i in range(3):
            record_communication_log(
                db,
                channel="email",
                recipient=f"plana{i}{TEST_EMAIL_SUFFIX}",
                owner_name="Plan A Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        db.commit()
    finally:
        db.close()

    locked_res = admin_client.get(f"/api/clinics/{clinic_id}/quota-usage")
    assert locked_res.status_code == 200
    assert locked_res.json()["bookingLock"]["bookingLocked"] is True
    assert locked_res.json()["bookingLock"]["reason"] == "quota_exhausted"

    # 4. Switch Plan A -> Plan B: archives Plan A usage, resets counters & alert flags, unlocks bookings
    switch_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan_b["id"]},
    )
    assert switch_res.status_code == 200, switch_res.text
    sw_quota = switch_res.json()["quotaUsage"]
    assert sw_quota["sms"]["used"] == 0
    assert sw_quota["sms"]["remaining"] == 25
    assert sw_quota["sms"]["warningAlertSentAt"] is None
    assert sw_quota["sms"]["exceededAlertSentAt"] is None
    assert sw_quota["email"]["used"] == 0
    assert sw_quota["email"]["remaining"] == 15
    assert sw_quota["bookingLock"]["bookingLocked"] is False
    assert sw_quota["activeAlerts"] == []

    assert len(sw_quota["planUsageHistory"]) == 2
    plan_a_hist = sw_quota["planUsageHistory"][0]
    assert plan_a_hist["planName"] == plan_a["name"]
    assert plan_a_hist["isFreeTrial"] is False
    assert plan_a_hist["smsUsed"] == 10
    assert plan_a_hist["emailUsed"] == 3
    assert plan_a_hist["smsQuota"] == 10
    assert plan_a_hist["emailQuota"] == 5
    assert plan_a_hist["transitionReason"] == "plan_changed"
    assert plan_a_hist["transitionReasonLabel"] == "Plan Changed"

    # 5. Send 2 SMS & 1 Email on Plan B, then renew Plan B
    db = SessionLocal()
    try:
        for i in range(2):
            record_communication_log(
                db,
                channel="sms",
                recipient=f"+9198560200{i:02d}",
                owner_name="Plan B Patient",
                owner_type="patient",
                status="sent",
                template_key="appointment_booked_patient",
                clinic_id=clinic_id,
            )
        record_communication_log(
            db,
            channel="email",
            recipient=f"planb0{TEST_EMAIL_SUFFIX}",
            owner_name="Plan B Patient",
            owner_type="patient",
            status="sent",
            template_key="appointment_booked_patient",
            clinic_id=clinic_id,
        )
        db.commit()
    finally:
        db.close()

    renew_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": plan_b["id"]},
    )
    assert renew_res.status_code == 200, renew_res.text
    rn_quota = renew_res.json()["quotaUsage"]
    assert rn_quota["sms"]["used"] == 0
    assert rn_quota["email"]["used"] == 0
    assert len(rn_quota["planUsageHistory"]) == 3
    renew_hist = rn_quota["planUsageHistory"][0]
    assert renew_hist["planName"] == plan_b["name"]
    assert renew_hist["smsUsed"] == 2
    assert renew_hist["emailUsed"] == 1
    assert renew_hist["smsQuota"] == 25
    assert renew_hist["emailQuota"] == 15
    assert renew_hist["transitionReason"] == "plan_renewed"
    assert renew_hist["transitionReasonLabel"] == "Plan Renewed"

    # Clinic portal sees the same Plan & Usage History
    portal_res = clinic_client.get("/api/clinic-portal/quota-usage")
    assert portal_res.status_code == 200
    portal_body = portal_res.json()
    assert len(portal_body["planUsageHistory"]) == 3
    assert portal_body["currentPeriod"]["planName"] == plan_b["name"]
    assert portal_body["currentPeriod"]["smsUsed"] == 0

    # 6. Remove plan -> archives outgoing Plan B as plan_removed
    remove_res = admin_client.put(
        f"/api/clinics/{clinic_id}/plan",
        headers={"X-CSRF-Token": admin_csrf},
        json={"planId": None},
    )
    assert remove_res.status_code == 200, remove_res.text
    rm_quota = remove_res.json()["quotaUsage"]
    assert len(rm_quota["planUsageHistory"]) == 4
    assert rm_quota["planUsageHistory"][0]["transitionReason"] == "plan_removed"
    assert rm_quota["planUsageHistory"][0]["planName"] == plan_b["name"]


def test_support_ticket_assign_plan_archives_usage_resets_quota_and_sets_inclusive_expiry():
    with patch(
        "app.services.notification_service.send_template_email",
        return_value=DeliveryResult(attempted=True, sent=True),
    ):
        admin_client, admin_csrf = _login_superadmin()
        plan = _create_plan(
            admin_client,
            admin_csrf,
            name=f"{TEST_PLAN_PREFIX} Ticket Upgrade",
            sms_quota=10,
            email_quota=5,
        )
        clinic_id, clinic_client = _create_trial_clinic_and_session("20002")

        # Send 8 SMS and 5 Emails during Free Trial (would immediately trigger alerts if not reset)
        db = SessionLocal()
        try:
            for i in range(8):
                record_communication_log(
                    db,
                    channel="sms",
                    recipient=f"+9198560300{i:02d}",
                    owner_name="Ticket Trial Patient",
                    owner_type="patient",
                    status="sent",
                    template_key="appointment_booked_patient",
                    clinic_id=clinic_id,
                )
            for i in range(5):
                record_communication_log(
                    db,
                    channel="email",
                    recipient=f"tickettrial{i}{TEST_EMAIL_SUFFIX}",
                    owner_name="Ticket Trial Patient",
                    owner_type="patient",
                    status="sent",
                    template_key="appointment_booked_patient",
                    clinic_id=clinic_id,
                )
            db.commit()
        finally:
            db.close()

        # Clinic submits a plan-upgrade support ticket
        clinic_csrf = clinic_client.cookies.get("digiq_clinic_csrf_token")
        ticket_res = clinic_client.post(
            "/api/clinic-portal/support/system-tickets",
            headers={"X-CSRF-Token": clinic_csrf},
            json={
                "categoryKey": "onboarding_billing",
                "subject": f"Upgrade to {plan['name']}",
                "description": "Please activate our paid subscription plan.",
                "requestedPlanId": plan["id"],
                "planRequestType": "plan_enquiry",
            },
        )
        assert ticket_res.status_code == 201, ticket_res.text
        ticket_id = ticket_res.json()["ticket"]["id"]

        # Super Admin assigns the plan directly from the Support Ticket
        assign_res = admin_client.post(
            f"/api/admin/support/tickets/{ticket_id}/assign-plan",
            headers={"X-CSRF-Token": admin_csrf},
            json={
                "planId": plan["id"],
                "planStartedAt": "2026-12-14",
            },
        )
        assert assign_res.status_code == 200, assign_res.text
        quota = assign_res.json()["quotaUsage"]
        assert quota["planExpiry"]["planStartDateDisplay"] == "14 Dec 2026"
        assert quota["planExpiry"]["planExpiryDateDisplay"] == "13 Jan 2027"
        assert quota["sms"]["used"] == 0
        assert quota["sms"]["remaining"] == 10
        assert quota["email"]["used"] == 0
        assert quota["email"]["remaining"] == 5
        assert quota["activeAlerts"] == []
        assert quota["bookingLock"]["bookingLocked"] is False

        assert len(quota["planUsageHistory"]) == 1
        hist = quota["planUsageHistory"][0]
        assert hist["planName"] == "Free Trial"
        assert hist["isFreeTrial"] is True
        assert hist["smsUsed"] == 8
        assert hist["emailUsed"] == 5
        assert hist["transitionReason"] == "trial_converted"

