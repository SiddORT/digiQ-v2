"""
Tests for Daily OPD & Token Summary Emails and Templates:
- Three seeded email templates (`clinic_daily_summary`, `clinic_group_daily_summary`,
  `doctor_daily_summary`) visible in Super Admin Email Templates, toggleable, with realistic
  sample data and test-email support.
- Individual clinic and group branch (with distinct email) daily summary aggregation:
  OPDs run, token status counts, doctors on duty, doctor-wise breakdown, and Communication Logs.
- Clinic group daily summary aggregation: active branches, OPDs run, aggregate token counts,
  active doctors, branch-wise breakdown, and Communication Logs (branch sharing group email
  does not receive a duplicate branch email).
- Doctor daily summary aggregation: multi-clinic doctor linked via DoctorAccount receives ONE
  deduplicated digest with clinic/branch breakdown, and standalone ClinicDoctor with email
  receives a digest.
- Idempotency via `daily_summary_dispatches`: repeated sweeps on the same date send 0 duplicates.
- IST dispatch hour gating, per-template active/inactive gating, SMTP disabled gating, and
  pytest scheduler guard.
"""

import secrets
import sys
import uuid
from datetime import date, datetime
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
    AdminUser,
    AdminAuditLog,
    ClinicBranch,
    ClinicDoctor,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    DailySummaryDispatch,
    DoctorAccount,
    QueueBooking,
    QueueSession,
)
from app.routers import communication_templates as comm_templates_router  # noqa: E402
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import notification_service  # noqa: E402
from app.services.daily_summary_service import (  # noqa: E402
    CLINIC_DAILY_SUMMARY_KEY,
    CLINIC_GROUP_DAILY_SUMMARY_KEY,
    DOCTOR_DAILY_SUMMARY_KEY,
    process_daily_summaries,
    should_run_daily_summary_scheduler,
)
from app.services.messaging_service import (  # noqa: E402
    SAMPLE_TEMPLATE_DATA,
    DeliveryResult,
    ensure_default_templates,
    render_template_text,
)
from app.services.patient_booking_service import IST  # noqa: E402

SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"
ALL_SUMMARY_KEYS = (
    CLINIC_DAILY_SUMMARY_KEY,
    CLINIC_GROUP_DAILY_SUMMARY_KEY,
    DOCTOR_DAILY_SUMMARY_KEY,
)


@pytest.fixture()
def superadmin_client():
    login_rate_limiter.reset()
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
    client.headers.update({"X-CSRF-Token": res.json()["csrfToken"]})
    return client


def _isolate_email_transport(monkeypatch):
    sent_emails: list[dict] = []

    def fake_send_template_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append(
            {
                "template_key": template_key,
                "to_email": to_email,
                "variables": dict(variables),
            }
        )
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_raw_email(
        db,
        *,
        to_email: str,
        subject: str,
        html_body: str,
        text_body: str | None = None,
        require_enabled: bool = True,
    ):
        sent_emails.append(
            {
                "template_key": "__raw__",
                "to_email": to_email,
                "subject": subject,
                "html_body": html_body,
                "text_body": text_body,
                "require_enabled": require_enabled,
            }
        )
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_template_email)
    monkeypatch.setattr(comm_templates_router, "send_raw_email", fake_send_raw_email)
    return sent_emails


def _save_and_set_summary_state(db, *, smtp_enabled: bool = True, active_keys: set[str] | None = None):
    ensure_default_templates(db)
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    prev: dict = {
        "smtp_existed": smtp_row is not None,
        "smtp_enabled": smtp_row.enabled if smtp_row else False,
        "templates": {},
    }
    if smtp_row is None:
        smtp_row = CommunicationChannelSetting(
            channel="smtp", enabled=smtp_enabled, config_json="{}", secret_json="{}"
        )
        db.add(smtp_row)
    else:
        smtp_row.enabled = smtp_enabled

    desired = set(ALL_SUMMARY_KEYS) if active_keys is None else set(active_keys)
    for key in ALL_SUMMARY_KEYS:
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == key,
            )
        )
        assert tpl is not None
        prev["templates"][key] = tpl.is_active
        tpl.is_active = key in desired
    db.commit()
    return prev


def _restore_summary_state(db, prev: dict):
    smtp_row = db.get(CommunicationChannelSetting, "smtp")
    if prev["smtp_existed"] and smtp_row is not None:
        smtp_row.enabled = prev["smtp_enabled"]
    elif not prev["smtp_existed"] and smtp_row is not None:
        db.delete(smtp_row)
    for key, was_active in prev["templates"].items():
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == key,
            )
        )
        if tpl is not None:
            tpl.is_active = was_active
    db.commit()


def _make_booking(
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    doctor_id: uuid.UUID,
    booking_date: date,
    slot_start: str,
    slot_end: str,
    token_num: int,
    status: str,
) -> QueueBooking:
    return QueueBooking(
        id=uuid.uuid4(),
        clinic_id=clinic_id,
        branch_id=branch_id,
        doctor_id=doctor_id,
        booking_date=booking_date,
        slot_start_time=slot_start,
        slot_end_time=slot_end,
        token_number=token_num,
        token_code=f"T-{token_num:02d}",
        queue_position=token_num,
        booking_source="qr_guest",
        patient_name=f"Patient {token_num}",
        patient_phone=f"+9199{secrets.randbelow(90000000) + 10000000}",
        tentative_time=slot_start,
        recommended_arrival_time=slot_start,
        status=status,
    )


def test_daily_summary_scheduler_guard_disables_in_pytest():
    assert should_run_daily_summary_scheduler() is False


def test_daily_summary_templates_listed_toggleable_and_test_email(superadmin_client, monkeypatch):
    sent = _isolate_email_transport(monkeypatch)
    res = superadmin_client.get("/api/communication-templates?channel=email")
    assert res.status_code == 200, res.text
    items_by_key = {item["templateKey"]: item for item in res.json()["items"]}

    with SessionLocal() as db:
        prev = _save_and_set_summary_state(db, smtp_enabled=True)

    try:
        for key in ALL_SUMMARY_KEYS:
            assert key in items_by_key, f"Missing seeded template {key}"
            item = items_by_key[key]
            assert item["eventAvailable"] is True
            assert item["eventUnavailableReason"] is None
            assert item["subject"]
            assert item["body"]

            # Sample rendering resolves every placeholder
            rendered_subj = render_template_text(item["subject"], SAMPLE_TEMPLATE_DATA)
            rendered_body = render_template_text(item["body"], SAMPLE_TEMPLATE_DATA)
            assert "{{" not in rendered_subj
            assert "{{" not in rendered_body

            # Toggle inactive -> active
            off_res = superadmin_client.patch(
                f"/api/communication-templates/{item['id']}/status",
                json={"isActive": False},
            )
            assert off_res.status_code == 200, off_res.text
            assert off_res.json()["template"]["isActive"] is False

            on_res = superadmin_client.patch(
                f"/api/communication-templates/{item['id']}/status",
                json={"isActive": True},
            )
            assert on_res.status_code == 200, on_res.text
            assert on_res.json()["template"]["isActive"] is True

            # Test email endpoint renders and sends via isolated transport
            test_recipient = f"test-{key}@example.com"
            test_res = superadmin_client.post(
                f"/api/communication-templates/{item['id']}/test-email",
                json={"toEmail": test_recipient},
            )
            assert test_res.status_code == 200, test_res.text

        raw_sent = [m for m in sent if m["template_key"] == "__raw__"]
        assert len(raw_sent) == 3
        for msg in raw_sent:
            assert "{{" not in msg["subject"]
            assert "{{" not in msg["html_body"]
    finally:
        with SessionLocal() as db:
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.like("test-%@example.com")
                )
            )
            db.commit()
            _restore_summary_state(db, prev)


def test_daily_summary_aggregation_deduplication_and_idempotency(monkeypatch):
    sent = _isolate_email_transport(monkeypatch)
    tag = secrets.token_hex(4)
    summary_day = date(2026, 11, 24)
    created_clinic_ids: list[uuid.UUID] = []
    created_account_ids: list[uuid.UUID] = []
    created_emails: list[str] = []

    with SessionLocal() as db:
        prev = _save_and_set_summary_state(db, smtp_enabled=True)
        try:
            # 1. Individual clinic
            indiv_email = f"indiv-{tag}@example.com"
            created_emails.append(indiv_email)
            indiv_clinic = ClinicRegistration(
                id=uuid.uuid4(),
                phone=f"+9171{secrets.randbelow(90000000) + 10000000}",
                email=indiv_email,
                clinic_name=f"Sunrise Clinic {tag}",
                slug=f"sunrise-clinic-{tag}",
                clinic_type="individual",
                password_hash=hash_password("Clinic@12345!"),
                status="active",
            )
            db.add(indiv_clinic)
            created_clinic_ids.append(indiv_clinic.id)

            # 2. Clinic group with 2 branches:
            #    - Branch A has its own distinct email -> gets clinic_daily_summary
            #    - Branch B shares group email -> covered by group summary, no duplicate branch email
            group_email = f"group-{tag}@example.com"
            branch_a_email = f"branch-a-{tag}@example.com"
            created_emails.extend([group_email, branch_a_email])
            group_clinic = ClinicRegistration(
                id=uuid.uuid4(),
                phone=f"+9172{secrets.randbelow(90000000) + 10000000}",
                email=group_email,
                clinic_name=f"Metro Health Group {tag}",
                slug=f"metro-health-{tag}",
                clinic_type="group",
                password_hash=hash_password("Clinic@12345!"),
                status="active",
            )
            db.add(group_clinic)
            created_clinic_ids.append(group_clinic.id)

            branch_a = ClinicBranch(
                id=uuid.uuid4(),
                clinic_id=group_clinic.id,
                branch_name="North Wing",
                email=branch_a_email,
                pincode="560001",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="100 Main Rd",
                is_primary=True,
                status="active",
            )
            branch_b = ClinicBranch(
                id=uuid.uuid4(),
                clinic_id=group_clinic.id,
                branch_name="South Wing",
                email=group_email,
                pincode="560002",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="200 Ring Rd",
                is_primary=False,
                status="active",
            )
            db.add_all([branch_a, branch_b])

            # 3. Multi-clinic doctor linked via ONE DoctorAccount across Sunrise + Metro North Wing
            multi_doc_email = f"dr-multi-{tag}@example.com"
            created_emails.append(multi_doc_email)
            multi_account = DoctorAccount(
                id=uuid.uuid4(),
                phone=f"+9173{secrets.randbelow(90000000) + 10000000}",
                full_name="Dr. Meera Iyer",
                email=multi_doc_email,
                status="active",
            )
            db.add(multi_account)
            created_account_ids.append(multi_account.id)

            doc_at_indiv = ClinicDoctor(
                id=uuid.uuid4(),
                clinic_id=indiv_clinic.id,
                doctor_account_id=multi_account.id,
                full_name="Dr. Meera Iyer",
                specialization="General Medicine",
                status="active",
            )
            doc_at_group = ClinicDoctor(
                id=uuid.uuid4(),
                clinic_id=group_clinic.id,
                branch_id=branch_a.id,
                doctor_account_id=multi_account.id,
                full_name="Dr. Meera Iyer",
                specialization="General Medicine",
                status="active",
            )

            # 4. Standalone doctor at Metro South Wing with own email
            solo_doc_email = f"dr-solo-{tag}@example.com"
            created_emails.append(solo_doc_email)
            doc_solo = ClinicDoctor(
                id=uuid.uuid4(),
                clinic_id=group_clinic.id,
                branch_id=branch_b.id,
                full_name="Dr. Rohan Verma",
                specialization="Cardiology",
                email=solo_doc_email,
                status="active",
            )
            db.add_all([doc_at_indiv, doc_at_group, doc_solo])
            db.flush()

            # Activity on summary_day:
            # - Sunrise Clinic (doc_at_indiv):
            #   Slot 09:00-11:00 has 4 tokens: 2 completed, 1 checked_in (active), 1 missed
            #   Slot 16:00-18:00 has a QueueSession with 0 bookings -> total 2 OPDs
            db.add(
                QueueSession(
                    id=uuid.uuid4(),
                    clinic_id=indiv_clinic.id,
                    branch_id=None,
                    doctor_id=doc_at_indiv.id,
                    queue_date=summary_day,
                    slot_start_time="09:00",
                    slot_end_time="11:00",
                    status="ended",
                )
            )
            db.add(
                QueueSession(
                    id=uuid.uuid4(),
                    clinic_id=indiv_clinic.id,
                    branch_id=None,
                    doctor_id=doc_at_indiv.id,
                    queue_date=summary_day,
                    slot_start_time="16:00",
                    slot_end_time="18:00",
                    status="ended",
                )
            )
            db.add_all(
                [
                    _make_booking(
                        clinic_id=indiv_clinic.id,
                        branch_id=None,
                        doctor_id=doc_at_indiv.id,
                        booking_date=summary_day,
                        slot_start="09:00",
                        slot_end="11:00",
                        token_num=1,
                        status="completed",
                    ),
                    _make_booking(
                        clinic_id=indiv_clinic.id,
                        branch_id=None,
                        doctor_id=doc_at_indiv.id,
                        booking_date=summary_day,
                        slot_start="09:00",
                        slot_end="11:00",
                        token_num=2,
                        status="completed",
                    ),
                    _make_booking(
                        clinic_id=indiv_clinic.id,
                        branch_id=None,
                        doctor_id=doc_at_indiv.id,
                        booking_date=summary_day,
                        slot_start="09:00",
                        slot_end="11:00",
                        token_num=3,
                        status="checked_in",
                    ),
                    _make_booking(
                        clinic_id=indiv_clinic.id,
                        branch_id=None,
                        doctor_id=doc_at_indiv.id,
                        booking_date=summary_day,
                        slot_start="09:00",
                        slot_end="11:00",
                        token_num=4,
                        status="missed",
                    ),
                ]
            )

            # - Metro North Wing (doc_at_group): 1 OPD (11:00-13:00), 2 tokens: 1 completed, 1 cancelled
            db.add_all(
                [
                    _make_booking(
                        clinic_id=group_clinic.id,
                        branch_id=branch_a.id,
                        doctor_id=doc_at_group.id,
                        booking_date=summary_day,
                        slot_start="11:00",
                        slot_end="13:00",
                        token_num=1,
                        status="completed",
                    ),
                    _make_booking(
                        clinic_id=group_clinic.id,
                        branch_id=branch_a.id,
                        doctor_id=doc_at_group.id,
                        booking_date=summary_day,
                        slot_start="11:00",
                        slot_end="13:00",
                        token_num=2,
                        status="cancelled",
                    ),
                ]
            )

            # - Metro South Wing (doc_solo): 1 OPD (14:00-16:00), 2 tokens: 1 booked, 1 no_show
            db.add_all(
                [
                    _make_booking(
                        clinic_id=group_clinic.id,
                        branch_id=branch_b.id,
                        doctor_id=doc_solo.id,
                        booking_date=summary_day,
                        slot_start="14:00",
                        slot_end="16:00",
                        token_num=1,
                        status="booked",
                    ),
                    _make_booking(
                        clinic_id=group_clinic.id,
                        branch_id=branch_b.id,
                        doctor_id=doc_solo.id,
                        booking_date=summary_day,
                        slot_start="14:00",
                        slot_end="16:00",
                        token_num=2,
                        status="no_show",
                    ),
                ]
            )
            db.commit()

            # Run sweep for summary_day
            stats1 = process_daily_summaries(db, summary_date=summary_day)
            assert stats1["clinics_sent"] >= 1
            assert stats1["branches_sent"] >= 1
            assert stats1["groups_sent"] >= 1
            assert stats1["doctors_sent"] >= 2
            assert stats1["failed"] == 0

            # Filter sent emails to our test recipients
            ours = [m for m in sent if m["to_email"] in created_emails]
            by_email_and_tpl = {(m["to_email"], m["template_key"]): m["variables"] for m in ours}

            # Individual clinic summary assertions
            indiv_vars = by_email_and_tpl[(indiv_email, CLINIC_DAILY_SUMMARY_KEY)]
            assert indiv_vars["opds_run"] == "2"
            assert indiv_vars["doctors_on_duty"] == "1"
            assert indiv_vars["total_tokens"] == "4"
            assert indiv_vars["completed_tokens"] == "2"
            assert indiv_vars["active_tokens"] == "1"
            assert indiv_vars["missed_tokens"] == "1"
            assert indiv_vars["cancelled_tokens"] == "0"
            assert "Dr. Meera Iyer" in indiv_vars["doctor_breakdown_rows"]

            # Branch A (distinct email) summary assertions
            branch_a_vars = by_email_and_tpl[(branch_a_email, CLINIC_DAILY_SUMMARY_KEY)]
            assert "North Wing" in branch_a_vars["clinic_name"]
            assert branch_a_vars["opds_run"] == "1"
            assert branch_a_vars["total_tokens"] == "2"
            assert branch_a_vars["completed_tokens"] == "1"
            assert branch_a_vars["cancelled_tokens"] == "1"

            # Branch B shared group email -> no clinic_daily_summary sent to group_email
            assert (group_email, CLINIC_DAILY_SUMMARY_KEY) not in by_email_and_tpl

            # Clinic group summary assertions
            group_vars = by_email_and_tpl[(group_email, CLINIC_GROUP_DAILY_SUMMARY_KEY)]
            assert group_vars["active_branches"] == "2"
            assert group_vars["opds_run"] == "2"
            assert group_vars["active_doctors"] == "2"
            assert group_vars["total_tokens"] == "4"
            assert group_vars["completed_tokens"] == "1"
            assert group_vars["active_tokens"] == "1"
            assert group_vars["missed_tokens"] == "1"
            assert group_vars["cancelled_tokens"] == "1"
            assert "North Wing" in group_vars["branch_breakdown_rows"]
            assert "South Wing" in group_vars["branch_breakdown_rows"]

            # Multi-clinic doctor: deduplicated into ONE digest across Sunrise + Metro North Wing
            multi_msgs = [m for m in ours if m["to_email"] == multi_doc_email]
            assert len(multi_msgs) == 1
            multi_vars = multi_msgs[0]["variables"]
            assert multi_vars["doctor_name"] == "Meera Iyer"
            assert multi_vars["opds_run"] == "3"  # 2 at Sunrise + 1 at Metro North Wing
            assert multi_vars["clinics_count"] == "2"
            assert multi_vars["total_tokens"] == "6"  # 4 + 2
            assert multi_vars["completed_tokens"] == "3"  # 2 + 1
            assert multi_vars["active_tokens"] == "1"
            assert multi_vars["missed_tokens"] == "1"
            assert multi_vars["cancelled_tokens"] == "1"
            assert f"Sunrise Clinic {tag}" in multi_vars["clinic_breakdown_rows"]
            assert "North Wing" in multi_vars["clinic_breakdown_rows"]

            # Standalone doctor digest
            solo_vars = by_email_and_tpl[(solo_doc_email, DOCTOR_DAILY_SUMMARY_KEY)]
            assert solo_vars["doctor_name"] == "Rohan Verma"
            assert solo_vars["opds_run"] == "1"
            assert solo_vars["total_tokens"] == "2"
            assert solo_vars["active_tokens"] == "1"
            assert solo_vars["missed_tokens"] == "1"

            # Communication Logs recorded for all 5 deliveries
            logs = db.scalars(
                select(CommunicationLog).where(CommunicationLog.recipient.in_(created_emails))
            ).all()
            assert len(logs) == 5
            assert all(log.status == "sent" and log.channel == "email" for log in logs)

            # Idempotency: second sweep on the same date sends 0 duplicates
            count_before = len(sent)
            stats2 = process_daily_summaries(db, summary_date=summary_day)
            assert stats2["clinics_sent"] == 0
            assert stats2["branches_sent"] == 0
            assert stats2["groups_sent"] == 0
            assert stats2["doctors_sent"] == 0
            assert stats2["skipped_duplicate"] >= 5
            assert len(sent) == count_before
        finally:
            db.execute(
                delete(DailySummaryDispatch).where(DailySummaryDispatch.summary_date == summary_day)
            )
            db.execute(
                delete(CommunicationLog).where(CommunicationLog.recipient.in_(created_emails))
            )
            for cid in created_clinic_ids:
                db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == cid))
                db.execute(delete(QueueSession).where(QueueSession.clinic_id == cid))
                db.execute(delete(ClinicDoctor).where(ClinicDoctor.clinic_id == cid))
                db.execute(delete(ClinicBranch).where(ClinicBranch.clinic_id == cid))
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == cid))
            for aid in created_account_ids:
                db.execute(delete(DoctorAccount).where(DoctorAccount.id == aid))
            db.commit()
            _restore_summary_state(db, prev)


def test_daily_summary_time_and_template_active_gating(monkeypatch):
    sent = _isolate_email_transport(monkeypatch)
    tag = secrets.token_hex(4)
    summary_day = date(2026, 11, 25)
    clinic_email = f"gate-clinic-{tag}@example.com"
    clinic_id = uuid.uuid4()

    with SessionLocal() as db:
        prev = _save_and_set_summary_state(db, smtp_enabled=True, active_keys=set())
        try:
            db.add(
                ClinicRegistration(
                    id=clinic_id,
                    phone=f"+9174{secrets.randbelow(90000000) + 10000000}",
                    email=clinic_email,
                    clinic_name=f"Gated Clinic {tag}",
                    slug=f"gated-clinic-{tag}",
                    clinic_type="individual",
                    password_hash=hash_password("Clinic@12345!"),
                    status="active",
                )
            )
            db.commit()

            # 1. All templates inactive -> 0 sent and NO dispatch row claimed
            stats_inactive = process_daily_summaries(db, summary_date=summary_day)
            assert stats_inactive["clinics_sent"] == 0
            assert db.scalar(
                select(DailySummaryDispatch).where(
                    DailySummaryDispatch.summary_date == summary_day,
                    DailySummaryDispatch.recipient_id == str(clinic_id),
                )
            ) is None

            # 2. Activate clinic_daily_summary, but call BEFORE dispatch hour (e.g. 15:00 IST)
            tpl = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "email",
                    CommunicationTemplate.template_key == CLINIC_DAILY_SUMMARY_KEY,
                )
            )
            assert tpl is not None
            tpl.is_active = True
            db.commit()

            before_hour = datetime(2026, 11, 25, 15, 0, tzinfo=IST)
            stats_early = process_daily_summaries(db, now=before_hour, force=False)
            assert stats_early["clinics_sent"] == 0

            # 3. Disable SMTP at dispatch hour -> 0 sent and NO dispatch row claimed
            smtp_row = db.get(CommunicationChannelSetting, "smtp")
            assert smtp_row is not None
            smtp_row.enabled = False
            db.commit()

            at_hour = datetime(2026, 11, 25, 20, 5, tzinfo=IST)
            stats_no_smtp = process_daily_summaries(db, now=at_hour, force=False)
            assert stats_no_smtp["clinics_sent"] == 0

            # 4. Re-enable SMTP at dispatch hour -> now dispatches!
            smtp_row.enabled = True
            db.commit()

            stats_sent = process_daily_summaries(db, now=at_hour, force=False)
            assert stats_sent["clinics_sent"] >= 1
            assert any(
                m["to_email"] == clinic_email and m["template_key"] == CLINIC_DAILY_SUMMARY_KEY
                for m in sent
            )
        finally:
            db.execute(
                delete(DailySummaryDispatch).where(DailySummaryDispatch.summary_date == summary_day)
            )
            db.execute(
                delete(CommunicationLog).where(CommunicationLog.recipient == clinic_email)
            )
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
            db.commit()
            _restore_summary_state(db, prev)


def test_manual_daily_summary_dispatch_and_retry_without_duplicates(superadmin_client, monkeypatch):
    tag = secrets.token_hex(4)
    summary_day = date(2026, 11, 20)
    clinic_a_email = f"retry-a-{tag}@example.com"
    clinic_b_email = f"retry-b-{tag}@example.com"
    clinic_c_email = f"retry-c-{tag}@example.com"
    created_emails = [clinic_a_email, clinic_b_email, clinic_c_email]
    created_clinic_ids: list[uuid.UUID] = []

    failing_emails: set[str] = {clinic_a_email}
    sent_log: list[dict] = []

    def fake_send_template_email(db, *, template_key: str, to_email: str, variables: dict):
        if to_email in failing_emails:
            return DeliveryResult(attempted=True, sent=False, reason="Simulated SMTP 421 temporary failure")
        sent_log.append(
            {
                "template_key": template_key,
                "to_email": to_email,
                "variables": dict(variables),
            }
        )
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_template_email)

    with SessionLocal() as db:
        prev = _save_and_set_summary_state(
            db,
            smtp_enabled=True,
            active_keys={CLINIC_DAILY_SUMMARY_KEY},
        )
        try:
            clinic_a = ClinicRegistration(
                id=uuid.uuid4(),
                phone=f"+9175{secrets.randbelow(90000000) + 10000000}",
                email=clinic_a_email,
                clinic_name=f"Retry Clinic A {tag}",
                slug=f"retry-clinic-a-{tag}",
                clinic_type="individual",
                password_hash=hash_password("Clinic@12345!"),
                status="active",
            )
            clinic_b = ClinicRegistration(
                id=uuid.uuid4(),
                phone=f"+9176{secrets.randbelow(90000000) + 10000000}",
                email=clinic_b_email,
                clinic_name=f"Retry Clinic B {tag}",
                slug=f"retry-clinic-b-{tag}",
                clinic_type="individual",
                password_hash=hash_password("Clinic@12345!"),
                status="active",
            )
            db.add_all([clinic_a, clinic_b])
            created_clinic_ids.extend([clinic_a.id, clinic_b.id])
            db.commit()

            # 1. Initial scheduled sweep: Clinic A fails, Clinic B succeeds
            stats_initial = process_daily_summaries(db, summary_date=summary_day)
            assert stats_initial["failed"] >= 1
            assert stats_initial["clinics_sent"] >= 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_b_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_a_email) == 0

            # Status endpoint shows Clinic A in failedDispatches with its error message
            status_res = superadmin_client.get(
                f"/api/communication-templates/daily-summaries/status?summaryDate={summary_day.isoformat()}"
            )
            assert status_res.status_code == 200, status_res.text
            status_body = status_res.json()
            assert status_body["smtpEnabled"] is True
            assert status_body["ready"] is True
            assert status_body["counts"]["failed"] >= 1
            assert status_body["counts"]["sent"] >= 1
            assert any(
                item["recipientEmail"] == clinic_a_email
                and "Simulated SMTP 421" in item["errorMessage"]
                for item in status_body["failedDispatches"]
            )

            # 2. Automatic scheduler sweep (retry_failed=False) does NOT retry failed or duplicate sent
            failing_emails.clear()
            stats_auto_again = process_daily_summaries(db, summary_date=summary_day)
            assert stats_auto_again["clinics_sent"] == 0
            assert sum(1 for m in sent_log if m["to_email"] == clinic_a_email) == 0
            assert sum(1 for m in sent_log if m["to_email"] == clinic_b_email) == 1

            # Add Clinic C (unsent) before running retry_failed_only
            clinic_c = ClinicRegistration(
                id=uuid.uuid4(),
                phone=f"+9177{secrets.randbelow(90000000) + 10000000}",
                email=clinic_c_email,
                clinic_name=f"Retry Clinic C {tag}",
                slug=f"retry-clinic-c-{tag}",
                clinic_type="individual",
                password_hash=hash_password("Clinic@12345!"),
                status="active",
            )
            db.add(clinic_c)
            created_clinic_ids.append(clinic_c.id)
            db.commit()

            # 3. Manual "retry_failed_only": retries Clinic A ONLY; leaves Clinic C unsent and Clinic B unduplicated
            retry_only_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": summary_day.isoformat(), "mode": "retry_failed_only"},
            )
            assert retry_only_res.status_code == 200, retry_only_res.text
            retry_only_data = retry_only_res.json()
            assert retry_only_data["stats"]["clinicsSent"] == 1
            assert retry_only_data["stats"]["failed"] == 0
            assert retry_only_data["status"]["counts"]["failed"] == 0
            assert sum(1 for m in sent_log if m["to_email"] == clinic_a_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_b_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_c_email) == 0

            # 4. Manual "send_and_retry": sends to unsent Clinic C; never duplicates Clinic A or Clinic B
            send_all_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": summary_day.isoformat(), "mode": "send_and_retry"},
            )
            assert send_all_res.status_code == 200, send_all_res.text
            send_all_data = send_all_res.json()
            assert send_all_data["stats"]["clinicsSent"] == 1
            assert send_all_data["stats"]["failed"] == 0
            assert send_all_data["stats"]["skippedDuplicate"] >= 2
            assert sum(1 for m in sent_log if m["to_email"] == clinic_a_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_b_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_c_email) == 1

            # 5. Repeating "send_and_retry" sends 0 duplicates
            repeat_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": summary_day.isoformat(), "mode": "send_and_retry"},
            )
            assert repeat_res.status_code == 200, repeat_res.text
            assert repeat_res.json()["stats"]["totalSent"] == 0
            assert sum(1 for m in sent_log if m["to_email"] == clinic_a_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_b_email) == 1
            assert sum(1 for m in sent_log if m["to_email"] == clinic_c_email) == 1

            # Audit log recorded for manual dispatches
            audit_rows = db.scalars(
                select(AdminAuditLog).where(
                    AdminAuditLog.action == "DAILY_SUMMARY_MANUAL_DISPATCH",
                    AdminAuditLog.description.like(f"%{summary_day.isoformat()}%"),
                )
            ).all()
            assert len(audit_rows) >= 3
        finally:
            db.execute(
                delete(DailySummaryDispatch).where(DailySummaryDispatch.summary_date == summary_day)
            )
            db.execute(
                delete(CommunicationLog).where(CommunicationLog.recipient.in_(created_emails))
            )
            db.execute(
                delete(AdminAuditLog).where(
                    AdminAuditLog.action == "DAILY_SUMMARY_MANUAL_DISPATCH",
                    AdminAuditLog.description.like(f"%{summary_day.isoformat()}%"),
                )
            )
            for cid in created_clinic_ids:
                db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == cid))
            db.commit()
            _restore_summary_state(db, prev)


def test_manual_daily_summary_dispatch_validation_guards(superadmin_client):
    summary_day = date(2026, 11, 21)

    with SessionLocal() as db:
        prev = _save_and_set_summary_state(db, smtp_enabled=False, active_keys=set())
        try:
            # 1. Future date rejected
            future_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": "2099-01-01", "mode": "send_and_retry"},
            )
            assert future_res.status_code == 400
            assert future_res.json()["code"] == "VALIDATION_ERROR"

            # 2. SMTP disabled rejected
            smtp_off_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": summary_day.isoformat(), "mode": "send_and_retry"},
            )
            assert smtp_off_res.status_code == 400
            assert smtp_off_res.json()["code"] == "SMTP_DISABLED"

            # 3. SMTP enabled but all daily summary templates inactive rejected
            smtp_row = db.get(CommunicationChannelSetting, "smtp")
            assert smtp_row is not None
            smtp_row.enabled = True
            db.commit()

            no_tpl_res = superadmin_client.post(
                "/api/communication-templates/daily-summaries/dispatch",
                json={"summaryDate": summary_day.isoformat(), "mode": "send_and_retry"},
            )
            assert no_tpl_res.status_code == 400
            assert no_tpl_res.json()["code"] == "NO_ACTIVE_SUMMARY_TEMPLATES"
        finally:
            _restore_summary_state(db, prev)
