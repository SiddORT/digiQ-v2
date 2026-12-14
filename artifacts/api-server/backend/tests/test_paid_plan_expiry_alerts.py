"""
Backend tests for automated paid plan expiry alerts (5, 3, and 1 days before expiry + day-0 expiration).

Covers:
1. Default email templates (`clinic_plan_expiry_reminder`, `admin_clinic_plan_expiry_alert`,
   `clinic_plan_expired`, `admin_clinic_plan_expired_alert`) are seeded & active
2. 5, 3, and 1-day milestone sweep dispatches in-app + email reminders to both Clinic Admin and Super Admins
3. Expired paid plans (day-0) dispatch deduplicated expiration in-app + email alerts to Clinic Admin and Super Admins
4. Non-milestone days, inactive/suspended clinics, and free-trial clinics are skipped
5. Deduplication prevents duplicate pre-expiry and day-0 alerts within the same billing cycle (even on later sweeps)
6. Crossing `plan_expires_at` after a 1-day reminder fires day-0 once, and renewing to a new billing cycle
   (`plan_expires_at` updated) allows milestones and day-0 expiration to fire once again while preserving prior history
7. System expiry alert emails do not consume the clinic's monthly email quota
"""

import sys
import uuid
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    ClinicMonthlyMessagingUsage,
    ClinicPlanExpiryMilestoneDispatch,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    SubscriptionPlan,
    utcnow,
)
from app.security import hash_password  # noqa: E402
from app.services.clinic_quota_service import (  # noqa: E402
    ADMIN_PLAN_EXPIRED_TEMPLATE_KEY,
    ADMIN_PLAN_EXPIRY_TEMPLATE_KEY,
    CLINIC_PLAN_EXPIRED_TEMPLATE_KEY,
    CLINIC_PLAN_EXPIRY_TEMPLATE_KEY,
    PLAN_EXPIRED_MILESTONE_DAYS,
    current_usage_month_ist,
    process_plan_expiry_alerts,
)
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.notification_service import (  # noqa: E402
    EVENT_ADMIN_CLINIC_PLAN_EXPIRED,
    EVENT_ADMIN_CLINIC_PLAN_EXPIRING,
    EVENT_CLINIC_PLAN_EXPIRED,
    EVENT_CLINIC_PLAN_EXPIRING,
    SCOPE_CLINIC,
    SCOPE_SUPER_ADMIN,
)

TEST_PHONE_PREFIX = "+9199996"
TEST_EMAIL_SUFFIX = "@test-plan-expiry-alerts.digiq.in"
TEST_PLAN_CODE_PREFIX = "TEST_PLAN_EXP_ALERT_"
STRONG_PW = "ClinicPass#2026!"


def _cleanup_test_records() -> None:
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
                delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids))
            )
            db.execute(
                delete(ClinicPlanExpiryMilestoneDispatch).where(
                    ClinicPlanExpiryMilestoneDispatch.clinic_id.in_(clinic_ids)
                )
            )
            db.execute(
                delete(ClinicMonthlyMessagingUsage).where(
                    ClinicMonthlyMessagingUsage.clinic_id.in_(clinic_ids)
                )
            )
            db.execute(
                delete(CommunicationLog).where(CommunicationLog.clinic_id.in_(clinic_ids))
            )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.execute(
            delete(SubscriptionPlan).where(
                SubscriptionPlan.plan_code.like(f"{TEST_PLAN_CODE_PREFIX}%")
            )
        )
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"%{TEST_EMAIL_SUFFIX}")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_plan_expiry_alert_data():
    _cleanup_test_records()
    yield
    _cleanup_test_records()


def _create_plan(db, *, name: str, billing_cycle: str) -> SubscriptionPlan:
    plan = SubscriptionPlan(
        name=name,
        plan_code=f"{TEST_PLAN_CODE_PREFIX}{uuid.uuid4().hex[:8].upper()}",
        target_type="individual",
        pricing_model="fixed_monthly_quota",
        billing_cycle=billing_cycle,
        currency="INR",
        base_amount=Decimal("2499.00"),
        monthly_sms_quota=500,
        monthly_email_quota=1000,
        status="active",
    )
    db.add(plan)
    db.flush()
    return plan


def test_paid_plan_expiry_milestone_alerts_deduplication_and_renewal():
    db = SessionLocal()
    try:
        ensure_default_templates(db)
        clinic_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.template_key == CLINIC_PLAN_EXPIRY_TEMPLATE_KEY,
                CommunicationTemplate.channel == "email",
            )
        )
        admin_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.template_key == ADMIN_PLAN_EXPIRY_TEMPLATE_KEY,
                CommunicationTemplate.channel == "email",
            )
        )
        clinic_expired_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.template_key == CLINIC_PLAN_EXPIRED_TEMPLATE_KEY,
                CommunicationTemplate.channel == "email",
            )
        )
        admin_expired_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.template_key == ADMIN_PLAN_EXPIRED_TEMPLATE_KEY,
                CommunicationTemplate.channel == "email",
            )
        )
        assert clinic_tpl is not None and clinic_tpl.is_active is True
        assert admin_tpl is not None and admin_tpl.is_active is True
        assert clinic_expired_tpl is not None and clinic_expired_tpl.is_active is True
        assert admin_expired_tpl is not None and admin_expired_tpl.is_active is True

        now = utcnow()
        monthly_plan = _create_plan(db, name="Growth Monthly", billing_cycle="monthly")
        quarterly_plan = _create_plan(db, name="Clinic Pro Quarterly", billing_cycle="quarterly")
        yearly_plan = _create_plan(db, name="Enterprise Yearly", billing_cycle="yearly")

        c_5d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email=f"plan-5d{TEST_EMAIL_SUFFIX}",
            clinic_name="Alpha 5-Day Paid Clinic",
            slug=f"alpha-5d-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_status="converted",
            subscription_plan_id=monthly_plan.id,
            plan_assigned_at=now - timedelta(days=25),
            plan_started_at=now - timedelta(days=25),
            plan_expires_at=now + timedelta(days=4, hours=12),
        )
        c_3d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00002",
            email=f"plan-3d{TEST_EMAIL_SUFFIX}",
            clinic_name="Beta 3-Day Paid Clinic",
            slug=f"beta-3d-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_status="converted",
            subscription_plan_id=quarterly_plan.id,
            plan_assigned_at=now - timedelta(days=87),
            plan_started_at=now - timedelta(days=87),
            plan_expires_at=now + timedelta(days=2, hours=10),
        )
        c_1d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00003",
            email=f"plan-1d{TEST_EMAIL_SUFFIX}",
            clinic_name="Gamma 1-Day Paid Clinic",
            slug=f"gamma-1d-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_status="converted",
            subscription_plan_id=yearly_plan.id,
            plan_assigned_at=now - timedelta(days=364),
            plan_started_at=now - timedelta(days=364),
            plan_expires_at=now + timedelta(hours=8),
        )
        # Non-milestone (4 days remaining) -> should NOT trigger
        c_4d = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00004",
            email=f"plan-4d{TEST_EMAIL_SUFFIX}",
            clinic_name="Delta 4-Day Paid Clinic",
            slug=f"delta-4d-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_status="converted",
            subscription_plan_id=monthly_plan.id,
            plan_assigned_at=now - timedelta(days=26),
            plan_started_at=now - timedelta(days=26),
            plan_expires_at=now + timedelta(days=3, hours=12),
        )
        # Expired paid plan -> should trigger day-0 expiration alert (NOT pre-expiry reminder)
        c_expired = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00005",
            email=f"plan-exp{TEST_EMAIL_SUFFIX}",
            clinic_name="Epsilon Expired Paid Clinic",
            slug=f"eps-exp-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
            trial_status="converted",
            subscription_plan_id=monthly_plan.id,
            plan_assigned_at=now - timedelta(days=35),
            plan_started_at=now - timedelta(days=35),
            plan_expires_at=now - timedelta(hours=6),
        )
        # Suspended clinic at 1 day -> should NOT trigger
        c_inactive = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00006",
            email=f"plan-suspended{TEST_EMAIL_SUFFIX}",
            clinic_name="Zeta Suspended Paid Clinic",
            slug=f"zeta-susp-paid-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="suspended",
            trial_status="converted",
            subscription_plan_id=monthly_plan.id,
            plan_assigned_at=now - timedelta(days=29),
            plan_started_at=now - timedelta(days=29),
            plan_expires_at=now + timedelta(hours=8),
        )
        # Suspended expired clinic -> should NOT trigger day-0 alert
        c_inactive_expired = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00007",
            email=f"plan-suspended-exp{TEST_EMAIL_SUFFIX}",
            clinic_name="Eta Suspended Expired Clinic",
            slug=f"eta-susp-exp-{uuid.uuid4().hex[:6]}",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="suspended",
            trial_status="converted",
            subscription_plan_id=monthly_plan.id,
            plan_assigned_at=now - timedelta(days=35),
            plan_started_at=now - timedelta(days=35),
            plan_expires_at=now - timedelta(hours=4),
        )

        db.add_all([c_5d, c_3d, c_1d, c_4d, c_expired, c_inactive, c_inactive_expired])
        db.commit()

        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        prev_smtp_enabled = smtp_row.enabled if smtp_row else None
        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}")
            db.add(smtp_row)
        else:
            smtp_row.enabled = True
        db.commit()

        try:
            with patch(
                "app.services.notification_service.send_template_email",
                return_value=DeliveryResult(attempted=True, sent=True, reason=None),
            ) as mock_send_email:
                stats1 = process_plan_expiry_alerts(db, now=now)
                assert stats1["milestones_triggered"] >= 4
                assert stats1["expired_triggered"] >= 1
                assert stats1["clinic_emails_sent"] >= 4
                assert stats1["admin_emails_sent"] >= 4
                first_call_count = mock_send_email.call_count

                # Running sweep again at the same timestamp must NOT duplicate alerts
                stats2 = process_plan_expiry_alerts(db, now=now)
                assert stats2["milestones_triggered"] == 0
                assert stats2["expired_triggered"] == 0
                assert stats2["clinic_emails_sent"] == 0
                assert stats2["admin_emails_sent"] == 0
                assert mock_send_email.call_count == first_call_count

                # Running sweep again 2 hours later must STILL NOT duplicate c_expired's day-0 alert
                stats3 = process_plan_expiry_alerts(db, now=now + timedelta(hours=2))
                assert stats3["expired_triggered"] == 0

                # Verify dispatch records for 5d, 3d, 1d, and day-0 expired clinics
                dispatches = db.scalars(
                    select(ClinicPlanExpiryMilestoneDispatch).where(
                        ClinicPlanExpiryMilestoneDispatch.clinic_id.in_(
                            [
                                c_5d.id,
                                c_3d.id,
                                c_1d.id,
                                c_4d.id,
                                c_expired.id,
                                c_inactive.id,
                                c_inactive_expired.id,
                            ]
                        )
                    )
                ).all()
                assert len(dispatches) == 4
                by_clinic = {d.clinic_id: d for d in dispatches}
                assert by_clinic[c_5d.id].milestone_days == 5
                assert by_clinic[c_3d.id].milestone_days == 3
                assert by_clinic[c_1d.id].milestone_days == 1
                assert by_clinic[c_expired.id].milestone_days == PLAN_EXPIRED_MILESTONE_DAYS
                for d in dispatches:
                    assert d.clinic_in_app_sent_at is not None
                    assert d.clinic_email_sent_at is not None
                    assert d.admin_in_app_sent_at is not None
                    assert d.admin_email_sent_at is not None

                # Verify pre-expiry in-app notifications for 5d, 3d, 1d clinics
                clinic_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id.in_([c_5d.id, c_3d.id, c_1d.id]),
                        InAppNotification.recipient_scope == SCOPE_CLINIC,
                        InAppNotification.event_type == EVENT_CLINIC_PLAN_EXPIRING,
                    )
                ).all()
                admin_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id.in_([c_5d.id, c_3d.id, c_1d.id]),
                        InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                        InAppNotification.event_type == EVENT_ADMIN_CLINIC_PLAN_EXPIRING,
                    )
                ).all()
                assert len(clinic_notifs) == 3
                assert len(admin_notifs) == 3

                # Verify day-0 expired in-app notifications for c_expired (and zero pre-expiry reminders)
                expired_clinic_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == c_expired.id,
                        InAppNotification.recipient_scope == SCOPE_CLINIC,
                        InAppNotification.event_type == EVENT_CLINIC_PLAN_EXPIRED,
                    )
                ).all()
                expired_admin_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == c_expired.id,
                        InAppNotification.recipient_scope == SCOPE_SUPER_ADMIN,
                        InAppNotification.event_type == EVENT_ADMIN_CLINIC_PLAN_EXPIRED,
                    )
                ).all()
                expired_pre_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == c_expired.id,
                        InAppNotification.event_type.in_(
                            [EVENT_CLINIC_PLAN_EXPIRING, EVENT_ADMIN_CLINIC_PLAN_EXPIRING]
                        ),
                    )
                ).all()
                assert len(expired_clinic_notifs) == 1
                assert len(expired_admin_notifs) == 1
                assert len(expired_pre_notifs) == 0
                assert expired_clinic_notifs[0].metadata_json.get("bookingLocked") is True
                assert expired_admin_notifs[0].metadata_json.get("bookingLocked") is True

                # Verify day-0 expired communication logs used the expired template keys
                expired_clinic_logs = db.scalars(
                    select(CommunicationLog).where(
                        CommunicationLog.clinic_id == c_expired.id,
                        CommunicationLog.template_key == CLINIC_PLAN_EXPIRED_TEMPLATE_KEY,
                    )
                ).all()
                assert len(expired_clinic_logs) == 1
                assert expired_clinic_logs[0].status == "sent"

                # Verify skipped clinics got zero notifications
                skipped_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id.in_(
                            [c_4d.id, c_inactive.id, c_inactive_expired.id]
                        )
                    )
                ).all()
                assert len(skipped_notifs) == 0

                # Verify expiry alert emails (both pre-expiry and day-0) did NOT consume monthly email quota
                curr_month = current_usage_month_ist(now)
                usage_rows = db.scalars(
                    select(ClinicMonthlyMessagingUsage).where(
                        ClinicMonthlyMessagingUsage.clinic_id.in_(
                            [c_5d.id, c_3d.id, c_1d.id, c_expired.id]
                        ),
                        ClinicMonthlyMessagingUsage.usage_month == curr_month,
                    )
                ).all()
                assert all(row.email_sent_count == 0 for row in usage_rows)

                # Crossing plan_expires_at for c_1d triggers day-0 once in the same billing cycle
                c1d_crossed_now = c_1d.plan_expires_at + timedelta(minutes=15)
                stats_crossed = process_plan_expiry_alerts(db, now=c1d_crossed_now)
                assert stats_crossed["expired_triggered"] >= 1
                c1d_day0_dispatches = db.scalars(
                    select(ClinicPlanExpiryMilestoneDispatch).where(
                        ClinicPlanExpiryMilestoneDispatch.clinic_id == c_1d.id,
                        ClinicPlanExpiryMilestoneDispatch.milestone_days == PLAN_EXPIRED_MILESTONE_DAYS,
                    )
                ).all()
                assert len(c1d_day0_dispatches) == 1

                # Subsequent sweep after crossing must NOT duplicate c_1d's day-0 alert
                stats_crossed_dup = process_plan_expiry_alerts(
                    db, now=c1d_crossed_now + timedelta(hours=1)
                )
                assert stats_crossed_dup["expired_triggered"] == 0

                # Simulate renewing c_1d for a new billing cycle (+30 days)
                new_cycle_expiry = c1d_crossed_now + timedelta(days=30)
                c_1d.plan_started_at = c1d_crossed_now
                c_1d.plan_expires_at = new_cycle_expiry
                db.commit()

                # At 1 day before the new billing cycle's expiry, milestone 1 must fire again!
                future_1d_now = new_cycle_expiry - timedelta(hours=10)
                calls_before_renewal_sweep = mock_send_email.call_count
                stats_renewed = process_plan_expiry_alerts(db, now=future_1d_now)
                assert stats_renewed["milestones_triggered"] >= 1
                assert stats_renewed["clinic_emails_sent"] >= 1
                assert stats_renewed["admin_emails_sent"] >= 1
                assert mock_send_email.call_count > calls_before_renewal_sweep

                # And running again at future_1d_now must NOT duplicate for the new cycle
                calls_after_renewal_sweep = mock_send_email.call_count
                stats_renewed_dup = process_plan_expiry_alerts(db, now=future_1d_now)
                assert stats_renewed_dup["milestones_triggered"] == 0
                assert mock_send_email.call_count == calls_after_renewal_sweep

                # And when the renewed billing cycle also expires, day-0 fires once for the new cycle
                future_expired_now = new_cycle_expiry + timedelta(minutes=30)
                stats_renewed_expired = process_plan_expiry_alerts(db, now=future_expired_now)
                assert stats_renewed_expired["expired_triggered"] >= 1
                stats_renewed_expired_dup = process_plan_expiry_alerts(
                    db, now=future_expired_now + timedelta(hours=2)
                )
                assert stats_renewed_expired_dup["expired_triggered"] == 0

                # Prior billing cycle dispatch history is preserved alongside new cycle dispatches
                c1d_dispatches = db.scalars(
                    select(ClinicPlanExpiryMilestoneDispatch)
                    .where(ClinicPlanExpiryMilestoneDispatch.clinic_id == c_1d.id)
                    .order_by(
                        ClinicPlanExpiryMilestoneDispatch.plan_expires_at.asc(),
                        ClinicPlanExpiryMilestoneDispatch.milestone_days.desc(),
                    )
                ).all()
                assert len(c1d_dispatches) == 4
                assert [(d.milestone_days, d.plan_expires_at) for d in c1d_dispatches[:2]] == [
                    (1, c1d_dispatches[0].plan_expires_at),
                    (0, c1d_dispatches[0].plan_expires_at),
                ]
                assert [(d.milestone_days, d.plan_expires_at) for d in c1d_dispatches[2:]] == [
                    (1, c1d_dispatches[2].plan_expires_at),
                    (0, c1d_dispatches[2].plan_expires_at),
                ]
                assert c1d_dispatches[0].plan_expires_at != c1d_dispatches[2].plan_expires_at
        finally:
            if prev_smtp_enabled is not None:
                smtp_row = db.get(CommunicationChannelSetting, "smtp")
                if smtp_row:
                    smtp_row.enabled = prev_smtp_enabled
                    db.commit()
    finally:
        db.close()


def test_super_admin_paid_plans_list_filters_sorting_and_dispatches():
    from fastapi.testclient import TestClient
    from app.main import app
    from app.models import AdminRole, AdminSession, AdminUser
    from app.security import ClientMetadata
    from app.services.session_service import create_session

    db = SessionLocal()
    created_session_id = None
    try:
        now = utcnow()
        monthly_plan = _create_plan(db, name="Growth Monthly ListTest", billing_cycle="monthly")
        yearly_plan = _create_plan(db, name="Enterprise Yearly ListTest", billing_cycle="yearly")

        def _make_clinic(
            *,
            name: str,
            suffix: str,
            clinic_type: str,
            plan_id,
            plan_expires_at,
        ) -> ClinicRegistration:
            row = ClinicRegistration(
                clinic_name=name,
                slug=f"paid-list-{suffix}-{uuid.uuid4().hex[:6]}",
                clinic_type=clinic_type,
                phone=f"{TEST_PHONE_PREFIX}{suffix}",
                email=f"paidlist-{suffix}{TEST_EMAIL_SUFFIX}",
                password_hash=hash_password(STRONG_PW),
                pincode="560001",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="100 Test Road",
                status="active",
                phone_verified_at=now,
                email_verified_at=now,
                subscription_plan_id=plan_id,
                plan_assigned_at=now - timedelta(days=25) if plan_id else None,
                plan_started_at=now - timedelta(days=25) if plan_id else None,
                plan_expires_at=plan_expires_at,
                trial_status="converted" if plan_id else "active",
                trial_ends_at=now + timedelta(days=15) if not plan_id else None,
            )
            db.add(row)
            db.flush()
            return row

        c_1d = _make_clinic(
            name="ListTest 1-Day Clinic",
            suffix="80001",
            clinic_type="individual",
            plan_id=monthly_plan.id,
            plan_expires_at=now + timedelta(hours=12),
        )
        c_4d = _make_clinic(
            name="ListTest 4-Day Group",
            suffix="80002",
            clinic_type="group",
            plan_id=yearly_plan.id,
            plan_expires_at=now + timedelta(days=3, hours=12),
        )
        c_active = _make_clinic(
            name="ListTest Active Clinic",
            suffix="80003",
            clinic_type="individual",
            plan_id=monthly_plan.id,
            plan_expires_at=now + timedelta(days=20),
        )
        c_expired = _make_clinic(
            name="ListTest Expired Clinic",
            suffix="80004",
            clinic_type="group",
            plan_id=yearly_plan.id,
            plan_expires_at=now - timedelta(days=2),
        )
        # Unassigned free-trial clinic must NOT appear in /paid-plans
        _make_clinic(
            name="ListTest Trial Only Clinic",
            suffix="80005",
            clinic_type="individual",
            plan_id=None,
            plan_expires_at=None,
        )

        # Record 5d and 1d milestone dispatches for c_1d's current billing cycle
        d5_ts = now - timedelta(days=4)
        d1_ts = now - timedelta(hours=2)
        db.add(
            ClinicPlanExpiryMilestoneDispatch(
                clinic_id=c_1d.id,
                subscription_plan_id=monthly_plan.id,
                plan_expires_at=c_1d.plan_expires_at,
                milestone_days=5,
                clinic_in_app_sent_at=d5_ts,
                clinic_email_sent_at=d5_ts,
                admin_in_app_sent_at=d5_ts,
                admin_email_sent_at=d5_ts,
            )
        )
        db.add(
            ClinicPlanExpiryMilestoneDispatch(
                clinic_id=c_1d.id,
                subscription_plan_id=monthly_plan.id,
                plan_expires_at=c_1d.plan_expires_at,
                milestone_days=1,
                clinic_in_app_sent_at=d1_ts,
                admin_in_app_sent_at=d1_ts,
            )
        )
        # Record a prior-cycle 3d dispatch for c_1d that must NOT appear for the current cycle
        db.add(
            ClinicPlanExpiryMilestoneDispatch(
                clinic_id=c_1d.id,
                subscription_plan_id=monthly_plan.id,
                plan_expires_at=c_1d.plan_expires_at - timedelta(days=30),
                milestone_days=3,
                clinic_in_app_sent_at=now - timedelta(days=33),
            )
        )
        db.commit()

        admin = db.scalar(
            select(AdminUser)
            .join(AdminRole, AdminRole.id == AdminUser.role_id)
            .where(
                AdminUser.status == "active",
                (AdminRole.role_name.in_(("Super Admin", "SUPER_ADMIN")))
                | (AdminRole.is_system.is_(True)),
            )
        )
        assert admin is not None, "Expected seeded Super Admin"

        sess, raw_token, _csrf = create_session(
            db,
            user=admin,
            metadata=ClientMetadata(
                ip_address="127.0.0.1",
                user_agent="pytest",
                device_name="pytest",
                browser="pytest",
                operating_system="Linux",
            ),
            remember_me=False,
        )
        created_session_id = sess.id
        db.commit()

        client = TestClient(app)
        client.cookies.set("digiq_session", raw_token)

        # 1. All ListTest paid clinics sorted soonest expiring first, then expired; trial clinic excluded
        resp_all = client.get("/api/clinics/paid-plans?search=ListTest")
        assert resp_all.status_code == 200, resp_all.text
        body = resp_all.json()
        names = [item["clinicName"] for item in body["items"]]
        assert "ListTest Trial Only Clinic" not in names
        assert names == [
            "ListTest 1-Day Clinic",
            "ListTest 4-Day Group",
            "ListTest Active Clinic",
            "ListTest Expired Clinic",
        ]

        # Verify summary counts include at least our created clinics
        assert body["summary"]["total"] >= 4
        assert body["summary"]["expiringSoon"] >= 2
        assert body["summary"]["active"] >= 1
        assert body["summary"]["expired"] >= 1

        # Verify plan info + current-cycle milestone dispatches on c_1d (prior-cycle 3d excluded)
        c1d_item = body["items"][0]
        assert c1d_item["plan"]["name"] == "Growth Monthly ListTest"
        assert c1d_item["plan"]["billingCycle"] == "monthly"
        assert c1d_item["planExpiry"]["planStatus"] == "expiring_soon"
        dispatches = c1d_item["reminderDispatches"]
        assert dispatches["5"]["dispatched"] is True
        assert dispatches["5"]["clinicEmailSentAt"] is not None
        assert dispatches["5"]["adminEmailSentAt"] is not None
        assert dispatches["3"]["dispatched"] is False
        assert dispatches["3"]["clinicInAppSentAt"] is None
        assert dispatches["1"]["dispatched"] is True
        assert dispatches["1"]["clinicInAppSentAt"] is not None
        assert dispatches["1"]["clinicEmailSentAt"] is None

        # 2. Status filters: expiring_soon, expired, active
        resp_exp_soon = client.get("/api/clinics/paid-plans?status=expiring_soon&search=ListTest")
        assert resp_exp_soon.status_code == 200
        assert [i["clinicName"] for i in resp_exp_soon.json()["items"]] == [
            "ListTest 1-Day Clinic",
            "ListTest 4-Day Group",
        ]

        resp_expired = client.get("/api/clinics/paid-plans?status=expired&search=ListTest")
        assert resp_expired.status_code == 200
        assert [i["clinicName"] for i in resp_expired.json()["items"]] == [
            "ListTest Expired Clinic",
        ]

        resp_active = client.get("/api/clinics/paid-plans?status=active&search=ListTest")
        assert resp_active.status_code == 200
        assert [i["clinicName"] for i in resp_active.json()["items"]] == [
            "ListTest Active Clinic",
        ]

        # 3. Billing cycle and clinic type filters
        resp_yearly_group = client.get(
            "/api/clinics/paid-plans?billingCycle=yearly&clinicType=group&search=ListTest"
        )
        assert resp_yearly_group.status_code == 200
        assert [i["clinicName"] for i in resp_yearly_group.json()["items"]] == [
            "ListTest 4-Day Group",
            "ListTest Expired Clinic",
        ]
    finally:
        if created_session_id is not None:
            db.execute(delete(AdminSession).where(AdminSession.id == created_session_id))
            db.commit()
        db.close()


def test_super_admin_manual_renewal_reminder_dispatch_cooldown_and_audit_log():
    from fastapi.testclient import TestClient
    from app.main import app
    from app.models import AdminAuditLog, AdminRole, AdminSession, AdminUser
    from app.routers.clinics import manual_renewal_reminder_rate_limiter
    from app.security import ClientMetadata
    from app.services.session_service import create_session

    db = SessionLocal()
    created_session_id = None
    created_audit_ids: list = []
    manual_renewal_reminder_rate_limiter.reset()
    try:
        now = utcnow()
        ensure_default_templates(db, commit=True)

        # Ensure SMTP channel is enabled for this test (restore in finally)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        orig_email_enabled = smtp_row.enabled if smtp_row else None
        if smtp_row is None:
            smtp_row = CommunicationChannelSetting(channel="smtp", enabled=True, config_json="{}")
            db.add(smtp_row)
        else:
            smtp_row.enabled = True
        db.commit()

        plan = _create_plan(db, name="Manual Reminder Plan", billing_cycle="monthly")

        def _make_clinic(*, name: str, suffix: str, plan_id, plan_expires_at) -> ClinicRegistration:
            row = ClinicRegistration(
                clinic_name=name,
                slug=f"manual-rem-{suffix}-{uuid.uuid4().hex[:6]}",
                clinic_type="individual",
                phone=f"{TEST_PHONE_PREFIX}{suffix}",
                email=f"manualrem-{suffix}{TEST_EMAIL_SUFFIX}",
                password_hash=hash_password(STRONG_PW),
                pincode="560001",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="100 Test Road",
                status="active",
                phone_verified_at=now,
                email_verified_at=now,
                subscription_plan_id=plan_id,
                plan_assigned_at=now - timedelta(days=25) if plan_id else None,
                plan_started_at=now - timedelta(days=25) if plan_id else None,
                plan_expires_at=plan_expires_at,
                trial_status="converted" if plan_id else "active",
                trial_ends_at=now + timedelta(days=15) if not plan_id else None,
            )
            db.add(row)
            db.flush()
            return row

        c_expiring = _make_clinic(
            name="ManualRem Expiring Clinic",
            suffix="81001",
            plan_id=plan.id,
            plan_expires_at=now + timedelta(days=2, hours=12),
        )
        c_expired = _make_clinic(
            name="ManualRem Expired Clinic",
            suffix="81002",
            plan_id=plan.id,
            plan_expires_at=now - timedelta(days=1),
        )
        c_open_ended = _make_clinic(
            name="ManualRem OpenEnded Clinic",
            suffix="81003",
            plan_id=plan.id,
            plan_expires_at=None,
        )
        c_trial = _make_clinic(
            name="ManualRem Trial Clinic",
            suffix="81004",
            plan_id=None,
            plan_expires_at=None,
        )
        db.commit()

        admin = db.scalar(
            select(AdminUser)
            .join(AdminRole, AdminRole.id == AdminUser.role_id)
            .where(
                AdminUser.status == "active",
                (AdminRole.role_name.in_(("Super Admin", "SUPER_ADMIN")))
                | (AdminRole.is_system.is_(True)),
            )
        )
        assert admin is not None, "Expected seeded Super Admin"

        sess, raw_token, csrf_token = create_session(
            db,
            user=admin,
            metadata=ClientMetadata(
                ip_address="127.0.0.1",
                user_agent="pytest",
                device_name="pytest",
                browser="pytest",
                operating_system="Linux",
            ),
            remember_me=False,
        )
        created_session_id = sess.id
        db.commit()

        client = TestClient(app)
        client.cookies.set("digiq_session", raw_token)
        client.cookies.set("digiq_csrf_token", csrf_token)
        headers = {"X-CSRF-Token": csrf_token}

        with patch(
            "app.services.notification_service.send_template_email",
            return_value=DeliveryResult(attempted=True, sent=True, reason=None),
        ):
            # 1. Expiring paid clinic -> 200, in-app + email + audit log + cooldown
            resp1 = client.post(
                f"/api/clinics/{c_expiring.id}/send-renewal-reminder",
                headers=headers,
            )
            assert resp1.status_code == 200, resp1.text
            body1 = resp1.json()
            assert body1["inAppSent"] is True
            assert body1["emailSent"] is True
            assert body1["emailRecipient"] == c_expiring.email
            assert body1["manualReminder"]["isOnCooldown"] is True
            assert body1["manualReminder"]["cooldownRemainingSeconds"] > 0

            # Verify in-app notification created with manualReminder metadata
            db.expire_all()
            notifs = list(
                db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == c_expiring.id,
                        InAppNotification.recipient_scope == SCOPE_CLINIC,
                        InAppNotification.event_type == EVENT_CLINIC_PLAN_EXPIRING,
                    )
                ).all()
            )
            assert len(notifs) == 1
            assert notifs[0].metadata_json.get("manualReminder") is True

            # Verify CommunicationLog recorded for clinic_plan_expiry_reminder
            comm_logs = list(
                db.scalars(
                    select(CommunicationLog).where(
                        CommunicationLog.clinic_id == c_expiring.id,
                        CommunicationLog.template_key == CLINIC_PLAN_EXPIRY_TEMPLATE_KEY,
                    )
                ).all()
            )
            assert len(comm_logs) == 1

            # Verify audit log recorded
            audit_rows = list(
                db.scalars(
                    select(AdminAuditLog).where(
                        AdminAuditLog.action == "CLINIC_RENEWAL_REMINDER_SENT",
                        AdminAuditLog.description.ilike(f"%{c_expiring.slug}%"),
                    )
                ).all()
            )
            assert len(audit_rows) == 1
            created_audit_ids.extend([r.id for r in audit_rows])

            # Verify GET /api/clinics/paid-plans surfaces manualReminder cooldown state
            list_resp = client.get("/api/clinics/paid-plans?search=ManualRem")
            assert list_resp.status_code == 200, list_resp.text
            by_slug = {i["slug"]: i for i in list_resp.json()["items"]}
            assert by_slug[c_expiring.slug]["manualReminder"]["isOnCooldown"] is True
            assert by_slug[c_expiring.slug]["manualReminder"]["lastSentAt"] is not None
            assert by_slug[c_expired.slug]["manualReminder"]["isOnCooldown"] is False

            # 2. Immediate resend -> 429 cooldown protection
            resp_dup = client.post(
                f"/api/clinics/{c_expiring.id}/send-renewal-reminder",
                headers=headers,
            )
            assert resp_dup.status_code == 429, resp_dup.text
            dup_body = resp_dup.json()
            assert dup_body["code"] == "RENEWAL_REMINDER_COOLDOWN"
            assert dup_body["retryAfterSeconds"] > 0

            # 3. Expired paid clinic -> uses expired template & event
            resp_exp = client.post(
                f"/api/clinics/{c_expired.id}/send-renewal-reminder",
                headers=headers,
            )
            assert resp_exp.status_code == 200, resp_exp.text
            assert resp_exp.json()["planStatus"] == "expired"
            assert resp_exp.json()["inAppSent"] is True
            assert resp_exp.json()["emailSent"] is True

            db.expire_all()
            exp_notifs = list(
                db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id == c_expired.id,
                        InAppNotification.recipient_scope == SCOPE_CLINIC,
                        InAppNotification.event_type == EVENT_CLINIC_PLAN_EXPIRED,
                    )
                ).all()
            )
            assert len(exp_notifs) == 1
            assert exp_notifs[0].metadata_json.get("manualReminder") is True

            exp_audit_rows = list(
                db.scalars(
                    select(AdminAuditLog).where(
                        AdminAuditLog.action == "CLINIC_RENEWAL_REMINDER_SENT",
                        AdminAuditLog.description.ilike(f"%{c_expired.slug}%"),
                    )
                ).all()
            )
            assert len(exp_audit_rows) == 1
            created_audit_ids.extend([r.id for r in exp_audit_rows])

            # 4. Open-ended plan & free-trial clinic -> 400
            resp_open = client.post(
                f"/api/clinics/{c_open_ended.id}/send-renewal-reminder",
                headers=headers,
            )
            assert resp_open.status_code == 400
            assert resp_open.json()["code"] == "NO_PLAN_EXPIRY"

            resp_trial = client.post(
                f"/api/clinics/{c_trial.id}/send-renewal-reminder",
                headers=headers,
            )
            assert resp_trial.status_code == 400
            assert resp_trial.json()["code"] == "NO_PAID_PLAN"
    finally:
        if orig_email_enabled is not None:
            ch = db.get(CommunicationChannelSetting, "smtp")
            if ch is not None:
                ch.enabled = orig_email_enabled
        if created_audit_ids:
            db.execute(delete(AdminAuditLog).where(AdminAuditLog.id.in_(created_audit_ids)))
        if created_session_id is not None:
            db.execute(delete(AdminSession).where(AdminSession.id == created_session_id))
        db.commit()
        db.close()
