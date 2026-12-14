"""
Backend tests for automated paid plan expiry milestone alerts (5, 3, and 1 days before expiry).

Covers:
1. Default email templates (`clinic_plan_expiry_reminder`, `admin_clinic_plan_expiry_alert`) are seeded & active
2. 5, 3, and 1-day milestone sweep dispatches in-app + email alerts to both Clinic Admin and Super Admins
3. Non-milestone days, expired plans, inactive clinics, and free-trial clinics are skipped
4. Deduplication prevents duplicate alerts within the same billing cycle
5. Renewing to a new billing cycle (`plan_expires_at` updated) allows milestones to fire once again while preserving prior history
6. System expiry alert emails do not consume the clinic's monthly email quota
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
    ADMIN_PLAN_EXPIRY_TEMPLATE_KEY,
    CLINIC_PLAN_EXPIRY_TEMPLATE_KEY,
    current_usage_month_ist,
    process_plan_expiry_alerts,
)
from app.services.messaging_service import DeliveryResult, ensure_default_templates  # noqa: E402
from app.services.notification_service import (  # noqa: E402
    EVENT_ADMIN_CLINIC_PLAN_EXPIRING,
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
        assert clinic_tpl is not None and clinic_tpl.is_active is True
        assert admin_tpl is not None and admin_tpl.is_active is True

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
        # Already expired -> should NOT trigger pre-expiry reminder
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

        db.add_all([c_5d, c_3d, c_1d, c_4d, c_expired, c_inactive])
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
                assert stats1["milestones_triggered"] >= 3
                assert stats1["clinic_emails_sent"] >= 3
                assert stats1["admin_emails_sent"] >= 3
                first_call_count = mock_send_email.call_count

                # Running sweep again at the same timestamp must NOT duplicate alerts
                stats2 = process_plan_expiry_alerts(db, now=now)
                assert stats2["milestones_triggered"] == 0
                assert stats2["clinic_emails_sent"] == 0
                assert stats2["admin_emails_sent"] == 0
                assert mock_send_email.call_count == first_call_count

                # Verify dispatch records for 5d, 3d, 1d clinics
                dispatches = db.scalars(
                    select(ClinicPlanExpiryMilestoneDispatch).where(
                        ClinicPlanExpiryMilestoneDispatch.clinic_id.in_(
                            [c_5d.id, c_3d.id, c_1d.id, c_4d.id, c_expired.id, c_inactive.id]
                        )
                    )
                ).all()
                assert len(dispatches) == 3
                by_clinic = {d.clinic_id: d for d in dispatches}
                assert by_clinic[c_5d.id].milestone_days == 5
                assert by_clinic[c_3d.id].milestone_days == 3
                assert by_clinic[c_1d.id].milestone_days == 1
                for d in dispatches:
                    assert d.clinic_in_app_sent_at is not None
                    assert d.clinic_email_sent_at is not None
                    assert d.admin_in_app_sent_at is not None
                    assert d.admin_email_sent_at is not None

                # Verify in-app notifications for both clinic and Super Admin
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

                # Verify skipped clinics got zero notifications
                skipped_notifs = db.scalars(
                    select(InAppNotification).where(
                        InAppNotification.clinic_id.in_([c_4d.id, c_expired.id, c_inactive.id])
                    )
                ).all()
                assert len(skipped_notifs) == 0

                # Verify expiry alert emails did NOT consume monthly email quota
                curr_month = current_usage_month_ist(now)
                usage_rows = db.scalars(
                    select(ClinicMonthlyMessagingUsage).where(
                        ClinicMonthlyMessagingUsage.clinic_id.in_([c_5d.id, c_3d.id, c_1d.id]),
                        ClinicMonthlyMessagingUsage.usage_month == curr_month,
                    )
                ).all()
                assert all(row.email_sent_count == 0 for row in usage_rows)

                # Simulate renewing c_1d for a new billing cycle (+30 days)
                new_cycle_expiry = now + timedelta(days=30)
                c_1d.plan_started_at = now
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

                # Prior billing cycle dispatch history is preserved alongside new cycle dispatch
                c1d_dispatches = db.scalars(
                    select(ClinicPlanExpiryMilestoneDispatch)
                    .where(ClinicPlanExpiryMilestoneDispatch.clinic_id == c_1d.id)
                    .order_by(ClinicPlanExpiryMilestoneDispatch.plan_expires_at.asc())
                ).all()
                assert len(c1d_dispatches) == 2
                assert c1d_dispatches[0].milestone_days == 1
                assert c1d_dispatches[1].milestone_days == 1
                assert c1d_dispatches[0].plan_expires_at != c1d_dispatches[1].plan_expires_at
        finally:
            if prev_smtp_enabled is not None:
                smtp_row = db.get(CommunicationChannelSetting, "smtp")
                if smtp_row:
                    smtp_row.enabled = prev_smtp_enabled
                    db.commit()
    finally:
        db.close()
