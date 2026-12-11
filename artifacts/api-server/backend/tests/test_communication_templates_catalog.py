"""
Tests for Task #91:
- Full SMS and Email template catalog idempotent seeding & sample preview data coverage
- Quick status toggle endpoint (PATCH /api/communication-templates/{id}/status) + audit logging
- Active-gated event dispatch enforcement (inactive templates skip cleanly without failing events;
  active templates send and record in Communication Logs)
"""

import secrets
import sys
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
    AdminAuditLog,
    AdminUser,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
)
from app.security import hash_password, login_rate_limiter  # noqa: E402
from app.services import notification_service  # noqa: E402
from app.services.messaging_service import (  # noqa: E402
    DEFAULT_TEMPLATES,
    SAMPLE_TEMPLATE_DATA,
    DeliveryResult,
    deduplicate_doctor_salutation,
    ensure_default_templates,
    render_sms_template_text,
    render_template_text,
    send_template_email,
    send_template_sms,
)

SUPERADMIN_TEST_PASSWORD = f"SuperAdmin#{secrets.token_hex(4)}99!"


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


def test_full_catalog_idempotent_seeding_and_sample_variables(superadmin_client):
    res_email = superadmin_client.get("/api/communication-templates?channel=email")
    res_sms = superadmin_client.get("/api/communication-templates?channel=sms")
    assert res_email.status_code == 200
    assert res_sms.status_code == 200

    email_items = res_email.json()["items"]
    sms_items = res_sms.json()["items"]

    email_keys = {item["templateKey"] for item in email_items}
    sms_keys = {item["templateKey"] for item in sms_items}

    expected_email_keys = {spec["template_key"] for spec in DEFAULT_TEMPLATES if spec["channel"] == "email"}
    expected_sms_keys = {spec["template_key"] for spec in DEFAULT_TEMPLATES if spec["channel"] == "sms"}

    assert expected_email_keys.issubset(email_keys)
    assert expected_sms_keys.issubset(sms_keys)

    # Every variable across every seeded template must have a realistic sample value
    for spec in DEFAULT_TEMPLATES:
        for var in spec["variables"]:
            assert var in SAMPLE_TEMPLATE_DATA, f"Missing sample value for variable '{var}' in {spec['template_key']}"
        rendered_body = render_template_text(spec["body"], SAMPLE_TEMPLATE_DATA)
        assert "{{" not in rendered_body, f"Unresolved placeholder in {spec['channel']}:{spec['template_key']}"
        if spec["subject"]:
            rendered_subj = render_template_text(spec["subject"], SAMPLE_TEMPLATE_DATA)
            assert "{{" not in rendered_subj, f"Unresolved subject placeholder in {spec['template_key']}"

    # Verify idempotency: customized template body and active state are preserved on re-seed
    with SessionLocal() as db:
        row = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "token_called",
            )
        )
        assert row is not None
        orig_body = row.body
        orig_active = row.is_active
        try:
            row.body = "Custom clinic token called SMS {{token_code}}"
            row.is_active = False
            db.commit()

            ensure_default_templates(db)
            db.refresh(row)
            assert row.body == "Custom clinic token called SMS {{token_code}}"
            assert row.is_active is False
        finally:
            row.body = orig_body
            row.is_active = orig_active
            db.commit()


def test_status_toggle_endpoint_persists_and_audits(superadmin_client):
    res = superadmin_client.get("/api/communication-templates?channel=email")
    assert res.status_code == 200
    target = next(item for item in res.json()["items"] if item["templateKey"] == "appointment_booked_patient")
    original_active = target["isActive"]

    try:
        # Toggle off
        off_res = superadmin_client.patch(
            f"/api/communication-templates/{target['id']}/status",
            json={"isActive": False},
        )
        assert off_res.status_code == 200, off_res.text
        assert off_res.json()["template"]["isActive"] is False

        # Verify persisted in GET
        check_off = superadmin_client.get("/api/communication-templates?channel=email")
        found_off = next(i for i in check_off.json()["items"] if i["id"] == target["id"])
        assert found_off["isActive"] is False

        # Verify send_template_email skips cleanly when inactive
        with SessionLocal() as db:
            skip_res = send_template_email(
                db,
                template_key="appointment_booked_patient",
                to_email="patient@example.com",
                variables=SAMPLE_TEMPLATE_DATA,
            )
            assert skip_res.attempted is False
            assert skip_res.sent is False
            assert "not active" in (skip_res.reason or "").lower()

        # Toggle on
        on_res = superadmin_client.patch(
            f"/api/communication-templates/{target['id']}/status",
            json={"isActive": True},
        )
        assert on_res.status_code == 200, on_res.text
        assert on_res.json()["template"]["isActive"] is True

        # Verify audit log recorded
        with SessionLocal() as db:
            audit = db.scalar(
                select(AdminAuditLog)
                .where(AdminAuditLog.action == "COMMUNICATION_TEMPLATE_STATUS_UPDATED")
                .order_by(AdminAuditLog.created_at.desc())
                .limit(1)
            )
            assert audit is not None
            assert "appointment_booked_patient" in (audit.description or "")
    finally:
        superadmin_client.patch(
            f"/api/communication-templates/{target['id']}/status",
            json={"isActive": original_active},
        )


def test_doctor_password_reset_email_template_unlocked_for_otp(superadmin_client):
    res = superadmin_client.get("/api/communication-templates?channel=email")
    assert res.status_code == 200, res.text
    target = next(
        item for item in res.json()["items"] if item["templateKey"] == "doctor_password_reset_link"
    )
    assert target["eventAvailable"] is True
    assert target["eventUnavailableReason"] is None
    assert target["isActive"] is True
    assert target["variables"] == ["doctor_name", "otp", "expiry_minutes"]
    assert "{{otp}}" in target["body"]
    assert "{{reset_url}}" not in target["body"]

    original_active = target["isActive"]
    try:
        for desired in (True, False, True):
            toggle = superadmin_client.patch(
                f"/api/communication-templates/{target['id']}/status",
                json={"isActive": desired},
            )
            assert toggle.status_code == 200, toggle.text
            assert toggle.json()["template"]["isActive"] is desired
    finally:
        superadmin_client.patch(
            f"/api/communication-templates/{target['id']}/status",
            json={"isActive": original_active},
        )


def test_future_templates_cannot_be_activated_but_remain_editable(superadmin_client):
    for channel in ("email", "sms"):
        items = superadmin_client.get(f"/api/communication-templates?channel={channel}").json()["items"]
        future_items = [item for item in items if not item["eventAvailable"]]
        assert future_items
        for item in future_items:
            assert item["eventUnavailableReason"]
            res = superadmin_client.patch(
                f"/api/communication-templates/{item['id']}/status", json={"isActive": True}
            )
            assert res.status_code == 409
            assert res.json()["code"] == "TEMPLATE_EVENT_UNAVAILABLE"
            # Saving content with its existing inactive state still works.
            if not item["isActive"]:
                payload = {key: item[key] for key in (
                    "name", "description", "subject", "body", "dltTemplateId", "isActive"
                )}
                assert superadmin_client.put(
                    f"/api/communication-templates/{item['id']}", json=payload
                ).status_code == 200
                payload["isActive"] = True
                assert superadmin_client.put(
                    f"/api/communication-templates/{item['id']}", json=payload
                ).status_code == 409


def test_queue_status_enqueues_only_real_transitions(monkeypatch):
    from datetime import date
    from types import SimpleNamespace
    from unittest.mock import MagicMock
    import uuid
    from app.services import clinic_queue_service as queue

    slot = SimpleNamespace(
        id=uuid.uuid4(), day_of_week=queue.VALID_DAYS[date.today().weekday()],
        start_time="10:00", end_time="12:00",
    )
    doctor = SimpleNamespace(id=uuid.uuid4(), full_name="Test Doctor")
    clinic = SimpleNamespace(id=uuid.uuid4(), clinic_name="Test Clinic")
    session = SimpleNamespace(status="active", started_at=None)
    booking = SimpleNamespace(
        id=uuid.uuid4(), patient_id=None, patient_name="Test Patient", patient_phone="+919800000001",
        patient_email=None, token_code="T-01", status="booked",
    )
    db = MagicMock()
    db.get.return_value = SimpleNamespace(email="patient@example.com")
    db.scalar.return_value = SimpleNamespace(email="patient@example.com")
    monkeypatch.setattr(queue, "_resolve_clinic_doctor_and_branch", lambda *a, **kw: (doctor, None, None))
    monkeypatch.setattr(queue, "_get_doctor_slots_for_scope", lambda *a: [slot])
    monkeypatch.setattr(queue, "_fetch_queue_session", lambda *a, **kw: session)
    monkeypatch.setattr(queue, "_fetch_slot_bookings", lambda *a, **kw: [booking])
    monkeypatch.setattr(queue, "serialize_queue_session", lambda s, **_kw: {"status": s.status})
    enqueue = MagicMock(return_value=True)
    send = MagicMock(side_effect=AssertionError("Request must not send external notifications"))
    monkeypatch.setattr(queue, "enqueue_template_notifications", enqueue)
    monkeypatch.setattr(queue, "dispatch_template_notifications", send, raising=False)
    args = dict(
        clinic=clinic, scoped_branch=None, doctor_id=str(doctor.id),
        branch_id_raw=None, booking_date_raw=date.today().isoformat(),
        slot_id_raw=str(slot.id), action="pause", reason="Urgent hospital call",
    )
    assert queue.update_queue_session_status(db, **args)["session"]["status"] == "paused"
    enqueue.assert_called_once()
    batch = enqueue.call_args.args[0]
    assert batch[0]["template_key"] == "opd_session_status_changed"
    assert batch[0]["variables"]["session_status"] == "Paused"
    assert batch[0]["to_email"] == "patient@example.com"
    assert "db" not in batch[0]
    send.assert_not_called()
    enqueue.reset_mock()
    queue.update_queue_session_status(db, **args)
    enqueue.assert_not_called()


def test_slow_background_delivery_does_not_block_enqueue(monkeypatch):
    from threading import Event
    from unittest.mock import MagicMock
    from app.services import notification_jobs

    started, release, finished = Event(), Event(), Event()
    db = MagicMock()
    monkeypatch.setattr(notification_jobs, "SessionLocal", lambda: db)

    def slow_gateway(*args, **kwargs):
        started.set()
        release.wait(timeout=3)
        finished.set()

    monkeypatch.setattr(notification_service, "dispatch_template_notifications", slow_gateway)
    try:
        assert notification_jobs.enqueue_template_notifications([{"template_key": "opd_session_status_changed"}])
        assert started.wait(timeout=1)
        # enqueue has returned while the gateway is still blocked.
        assert not finished.is_set()
        db.__enter__.assert_called_once()
    finally:
        release.set()
        assert finished.wait(timeout=1)


def test_event_dispatch_respects_active_toggle(superadmin_client, monkeypatch):
    suffix = secrets.token_hex(4)
    test_email = f"toggle-clinic-{suffix}@example.com"
    test_phone = f"+9199{secrets.randbelow(90000000) + 10000000}"

    sent_emails: list[dict] = []
    sent_sms: list[dict] = []

    def fake_send_email(db, *, template_key: str, to_email: str, variables: dict):
        sent_emails.append({"template_key": template_key, "to_email": to_email, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    def fake_send_sms(db, *, template_key: str, to_phone: str, variables: dict):
        sent_sms.append({"template_key": template_key, "to_phone": to_phone, "variables": variables})
        return DeliveryResult(attempted=True, sent=True)

    monkeypatch.setattr(notification_service, "send_template_email", fake_send_email)
    monkeypatch.setattr(notification_service, "send_template_sms", fake_send_sms)

    with SessionLocal() as db:
        ensure_default_templates(db)
        smtp_row = db.get(CommunicationChannelSetting, "smtp")
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_smtp_enabled = smtp_row.enabled if smtp_row else None
        prev_sms_enabled = sms_row.enabled if sms_row else None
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

        clinic = ClinicRegistration(
            clinic_name=f"Toggle Test Clinic {suffix}",
            slug=f"toggle-test-{suffix}",
            clinic_type="individual",
            phone=test_phone,
            email=test_email,
            city="Bengaluru",
            state="Karnataka",
            pincode="560038",
            status="active",
            password_hash=hash_password("Clinic#Pass123!"),
        )
        db.add(clinic)
        db.commit()
        clinic_id = str(clinic.id)

        email_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "email",
                CommunicationTemplate.template_key == "clinic_account_suspended",
            )
        )
        sms_tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "clinic_account_suspended",
            )
        )
        assert email_tpl is not None and sms_tpl is not None
        email_tpl_id = str(email_tpl.id)
        sms_tpl_id = str(sms_tpl.id)
        orig_email_active = email_tpl.is_active
        orig_sms_active = sms_tpl.is_active

    try:
        # 1. Turn both clinic_account_suspended templates INACTIVE
        assert superadmin_client.patch(
            f"/api/communication-templates/{email_tpl_id}/status",
            json={"isActive": False},
        ).status_code == 200
        assert superadmin_client.patch(
            f"/api/communication-templates/{sms_tpl_id}/status",
            json={"isActive": False},
        ).status_code == 200

        # Suspend clinic -> underlying action succeeds, zero emails/SMS sent
        res1 = superadmin_client.patch(
            f"/api/clinics/{clinic_id}/status",
            json={"status": "suspended", "reason": "Routine compliance check"},
        )
        assert res1.status_code == 200, res1.text
        from app.services import notification_jobs

        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 0
        assert len(sent_sms) == 0

        # Verify send_template_sms also skips cleanly when inactive
        with SessionLocal() as db:
            sms_skip = send_template_sms(
                db,
                template_key="clinic_account_suspended",
                to_phone=test_phone,
                variables=SAMPLE_TEMPLATE_DATA,
            )
            assert sms_skip.attempted is False
            assert sms_skip.sent is False

        # Re-activate clinic first so we can suspend again
        assert superadmin_client.patch(
            f"/api/clinics/{clinic_id}/status",
            json={"status": "active", "reason": "Restored"},
        ).status_code == 200
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        sent_emails.clear()
        sent_sms.clear()

        # 2. Turn both clinic_account_suspended templates ACTIVE
        assert superadmin_client.patch(
            f"/api/communication-templates/{email_tpl_id}/status",
            json={"isActive": True},
        ).status_code == 200
        assert superadmin_client.patch(
            f"/api/communication-templates/{sms_tpl_id}/status",
            json={"isActive": True},
        ).status_code == 200

        # Suspend clinic again -> both Email and SMS dispatch and record in CommunicationLog
        res2 = superadmin_client.patch(
            f"/api/clinics/{clinic_id}/status",
            json={"status": "suspended", "reason": "Policy review"},
        )
        assert res2.status_code == 200, res2.text
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert len(sent_emails) == 1
        assert sent_emails[0]["template_key"] == "clinic_account_suspended"
        assert sent_emails[0]["to_email"] == test_email
        assert len(sent_sms) == 1
        assert sent_sms[0]["template_key"] == "clinic_account_suspended"
        assert sent_sms[0]["to_phone"] == test_phone

        with SessionLocal() as db:
            logs = db.scalars(
                select(CommunicationLog).where(
                    CommunicationLog.template_key == "clinic_account_suspended",
                    CommunicationLog.recipient.in_([test_email, test_phone]),
                )
            ).all()
            assert len(logs) == 2
            assert {log.channel for log in logs} == {"email", "sms"}
            assert all(log.status == "sent" for log in logs)
    finally:
        # Restore template states, channel settings, and clean up test clinic & logs
        superadmin_client.patch(
            f"/api/communication-templates/{email_tpl_id}/status",
            json={"isActive": orig_email_active},
        )
        superadmin_client.patch(
            f"/api/communication-templates/{sms_tpl_id}/status",
            json={"isActive": orig_sms_active},
        )
        with SessionLocal() as db:
            if prev_smtp_enabled is not None:
                row = db.get(CommunicationChannelSetting, "smtp")
                if row:
                    row.enabled = prev_smtp_enabled
            if prev_sms_enabled is not None:
                row = db.get(CommunicationChannelSetting, "sms")
                if row:
                    row.enabled = prev_sms_enabled
            db.execute(
                delete(CommunicationLog).where(
                    CommunicationLog.recipient.in_([test_email, test_phone])
                )
            )
            c = db.get(ClinicRegistration, clinic_id)
            if c is not None:
                db.delete(c)
            db.commit()


def test_render_sms_template_text_strips_duplicate_dr_salutation():
    cases = [
        ("Dr Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("Dr. Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("DR. Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("dr.   Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("Dr.Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("Dr. Dr Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("DR dr.  Dr. Rishabh Momaya", "Dr. Rishabh Momaya"),
        ("Prof. Dr. Vikram Rao", "Prof. Dr. Vikram Rao"),
        ("Prof. Dr. Dr. Vikram Rao", "Prof. Dr. Vikram Rao"),
        ("Ananya Sharma", "Ananya Sharma"),
        ("Drew Patel", "Drew Patel"),
        ("Dr", "Dr"),
        ("Dr.", "Dr."),
        ("  Dr. Dr.  ", "Dr. Dr."),
    ]
    for raw_name, expected in cases:
        assert deduplicate_doctor_salutation(raw_name) == expected

    original_vars = {"doctor_name": "Dr Rishabh Momaya", "clinic_name": "Care Clinic"}
    # Current {{doctor_name}} template preserves single canonical salutation.
    assert (
        render_sms_template_text("Confirmed with {{doctor_name}} at {{clinic_name}}.", original_vars)
        == "Confirmed with Dr. Rishabh Momaya at Care Clinic."
    )
    # Legacy custom templates with "Dr. {{doctor_name}}" or "Dr {{doctor_name}}" also deduplicate.
    assert (
        render_sms_template_text("Confirmed with Dr. {{doctor_name}} at {{clinic_name}}.", original_vars)
        == "Confirmed with Dr. Rishabh Momaya at Care Clinic."
    )
    assert (
        render_sms_template_text("Confirmed with Dr {{doctor_name}} at {{clinic_name}}.", original_vars)
        == "Confirmed with Dr. Rishabh Momaya at Care Clinic."
    )
    assert (
        render_sms_template_text(
            "Confirmed with Dr. {{doctor_name}}.",
            {"doctor_name": "Dr.Rishabh Momaya"},
        )
        == "Confirmed with Dr. Rishabh Momaya."
    )
    assert (
        render_sms_template_text(
            "Confirmed with Dr. {{doctor_name}}.",
            {"doctor_name": "Prof. Dr. Vikram Rao"},
        )
        == "Confirmed with Prof. Dr. Vikram Rao."
    )
    assert (
        render_sms_template_text(
            "Confirmed with Dr. {{doctor_name}}.",
            {"doctor_name": "Ananya Sharma"},
        )
        == "Confirmed with Dr. Ananya Sharma."
    )
    assert (
        render_template_text("Confirmed with Dr {{doctor_name}}.", original_vars)
        == "Confirmed with Dr Rishabh Momaya."
    )
    # Original variables dict is not mutated.
    assert original_vars["doctor_name"] == "Dr Rishabh Momaya"

    # Every default SMS template with {{doctor_name}} renders a single salutation.
    sms_with_doctor = [
        spec for spec in DEFAULT_TEMPLATES
        if spec["channel"] == "sms" and "{{doctor_name}}" in (spec["body"] or "")
    ]
    assert sms_with_doctor
    for spec in sms_with_doctor:
        for input_name, expected in [
            ("Dr Rishabh Momaya", "Dr. Rishabh Momaya"),
            ("Dr. Dr. Rishabh Momaya", "Dr. Rishabh Momaya"),
            ("Prof. Dr. Vikram Rao", "Prof. Dr. Vikram Rao"),
            ("Ananya Sharma", "Ananya Sharma"),
        ]:
            sample = {**SAMPLE_TEMPLATE_DATA, "doctor_name": input_name}
            body = render_sms_template_text(spec["body"], sample)
            assert expected in body, f"Missing '{expected}' in {spec['template_key']}: {body}"
            assert "Dr. Dr" not in body, f"Duplicate salutation in {spec['template_key']}: {body}"


def test_send_template_sms_and_log_preview_strip_dr_salutation(monkeypatch):
    import json
    from app.services import messaging_service

    captured_payloads: list[dict] = []

    class FakeResponse:
        status_code = 200
        text = '{"Success": true}'

        def json(self):
            return {"Success": True}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url, json=None, headers=None):
            captured_payloads.append({"url": url, "json": json})
            return FakeResponse()

    monkeypatch.setattr(messaging_service.httpx, "Client", FakeClient)

    test_phone = f"+9199{secrets.randbelow(90000000) + 10000000}"

    with SessionLocal() as db:
        ensure_default_templates(db)
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_sms_state = (
            (sms_row.enabled, sms_row.config_json, sms_row.secret_json)
            if sms_row is not None
            else None
        )
        if sms_row is None:
            sms_row = CommunicationChannelSetting(channel="sms")
            db.add(sms_row)
        sms_row.enabled = True
        sms_row.config_json = json.dumps({
            "apiBaseUrl": "https://kit.example.test/SendSMS",
            "senderId": "DIGIQT",
        })
        sms_row.secret_json = json.dumps({
            "bearerToken": "test-bearer",
            "clientKey": "test-client",
            "apiKey": "test-api-key",
        })

        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_booked_patient",
            )
        )
        assert tpl is not None
        orig_tpl_active = tpl.is_active
        orig_tpl_body = tpl.body
        tpl.is_active = True
        db.commit()

    try:
        with SessionLocal() as db:
            # 1. Current {{doctor_name}} template preserves single salutation and collapses duplicates.
            for doctor_input, expected_fragment in [
                ("Dr Rishabh Momaya", "Dr. Rishabh Momaya"),
                ("Dr. Rishabh Momaya", "Dr. Rishabh Momaya"),
                ("DR. Dr. Rishabh Momaya", "Dr. Rishabh Momaya"),
                ("Dr.Rishabh Momaya", "Dr. Rishabh Momaya"),
                ("Prof. Dr. Vikram Rao", "Prof. Dr. Vikram Rao"),
                ("Ananya Sharma", "Ananya Sharma"),
            ]:
                captured_payloads.clear()
                res = send_template_sms(
                    db,
                    template_key="appointment_booked_patient",
                    to_phone=test_phone,
                    variables={**SAMPLE_TEMPLATE_DATA, "doctor_name": doctor_input},
                )
                assert res.attempted is True
                assert res.sent is True
                assert len(captured_payloads) == 1
                msg = captured_payloads[0]["json"]["message"]
                assert expected_fragment in msg
                assert "Dr. Dr" not in msg

            # Template body itself must remain untouched.
            tpl_after = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "appointment_booked_patient",
                )
            )
            assert tpl_after is not None
            assert tpl_after.body == orig_tpl_body

            # 2. Notification dispatch sends single-salutation SMS and logs matching preview.
            captured_payloads.clear()
            notification_service.dispatch_template_notifications(
                db,
                template_key="appointment_booked_patient",
                to_email=None,
                to_phone=test_phone,
                owner_name="Test Patient",
                owner_type="patient",
                variables={**SAMPLE_TEMPLATE_DATA, "doctor_name": "Dr. Dr Rishabh Momaya"},
            )
            assert len(captured_payloads) == 1
            sent_msg = captured_payloads[0]["json"]["message"]
            assert "Dr. Rishabh Momaya" in sent_msg
            assert "Dr. Dr" not in sent_msg

            log = db.scalar(
                select(CommunicationLog)
                .where(
                    CommunicationLog.channel == "sms",
                    CommunicationLog.recipient == test_phone,
                    CommunicationLog.template_key == "appointment_booked_patient",
                )
                .order_by(CommunicationLog.created_at.desc())
                .limit(1)
            )
            assert log is not None
            assert log.message_preview == sent_msg[:400]
            assert "Dr. Rishabh Momaya" in (log.message_preview or "")
            assert "Dr. Dr" not in (log.message_preview or "")

            # 3. Legacy custom template with "Dr. {{doctor_name}}" or "Dr {{doctor_name}}" also deduplicates.
            for legacy_body in (
                "Confirmed: Token {{token_code}} with Dr. {{doctor_name}} at {{clinic_name}}.",
                "Confirmed: Token {{token_code}} with Dr {{doctor_name}} at {{clinic_name}}.",
            ):
                tpl_after.body = legacy_body
                db.commit()
                captured_payloads.clear()
                res = send_template_sms(
                    db,
                    template_key="appointment_booked_patient",
                    to_phone=test_phone,
                    variables={**SAMPLE_TEMPLATE_DATA, "doctor_name": "Dr Rishabh Momaya"},
                )
                assert res.attempted is True and res.sent is True
                msg = captured_payloads[0]["json"]["message"]
                assert "Dr. Rishabh Momaya" in msg
                assert "Dr. Dr" not in msg
                assert "Dr Dr" not in msg
    finally:
        with SessionLocal() as db:
            db.execute(delete(CommunicationLog).where(CommunicationLog.recipient == test_phone))
            tpl_row = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "appointment_booked_patient",
                )
            )
            if tpl_row is not None:
                tpl_row.is_active = orig_tpl_active
                tpl_row.body = orig_tpl_body
            row = db.get(CommunicationChannelSetting, "sms")
            if prev_sms_state is None:
                if row is not None:
                    db.delete(row)
            elif row is not None:
                row.enabled, row.config_json, row.secret_json = prev_sms_state
            db.commit()


def test_admin_test_sms_endpoint_strips_dr_salutation(superadmin_client, monkeypatch):
    import json
    from app.routers import communication_templates as comm_router

    captured_requests: list[dict] = []

    class FakeUrllibResponse:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def read(self):
            return b'{"Success": true}'

    def fake_urlopen(req, timeout=45):
        captured_requests.append(json.loads(req.data.decode("utf-8")))
        return FakeUrllibResponse()

    monkeypatch.setattr(comm_router.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(
        comm_router,
        "SAMPLE_TEMPLATE_DATA",
        {**SAMPLE_TEMPLATE_DATA, "doctor_name": "Dr. Dr Rishabh Momaya"},
    )

    test_phone = f"+9199{secrets.randbelow(90000000) + 10000000}"

    with SessionLocal() as db:
        ensure_default_templates(db)
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_sms_state = (
            (sms_row.enabled, sms_row.config_json, sms_row.secret_json)
            if sms_row is not None
            else None
        )
        if sms_row is None:
            sms_row = CommunicationChannelSetting(channel="sms")
            db.add(sms_row)
        sms_row.enabled = True
        sms_row.config_json = json.dumps({
            "apiBaseUrl": "https://kit.example.test/SendSMS",
            "senderId": "DIGIQT",
        })
        sms_row.secret_json = json.dumps({
            "bearerToken": "test-bearer",
            "clientKey": "test-client",
            "apiKey": "test-api-key",
        })
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_booked_patient",
            )
        )
        assert tpl is not None
        tpl_id = str(tpl.id)
        db.commit()

    try:
        # 1. Default stored template ({{doctor_name}})
        res = superadmin_client.post(
            f"/api/communication-templates/{tpl_id}/test-sms",
            json={"toPhone": test_phone},
        )
        assert res.status_code == 200, res.text
        assert len(captured_requests) == 1
        sent_msg = captured_requests[0]["message"]
        assert "Dr. Rishabh Momaya" in sent_msg
        assert "Dr. Dr" not in sent_msg

        with SessionLocal() as db:
            log = db.scalar(
                select(CommunicationLog)
                .where(
                    CommunicationLog.channel == "sms",
                    CommunicationLog.recipient == test_phone,
                    CommunicationLog.template_key == "appointment_booked_patient",
                )
                .order_by(CommunicationLog.created_at.desc())
                .limit(1)
            )
            assert log is not None
            assert log.message_preview == sent_msg
            assert "Dr. Dr" not in (log.message_preview or "")

        # 2. Legacy custom body override with "Dr. {{doctor_name}}" and "Dr {{doctor_name}}"
        for custom_body in (
            "Confirmed with Dr. {{doctor_name}} at {{clinic_name}}.",
            "Confirmed with Dr {{doctor_name}} at {{clinic_name}}.",
        ):
            captured_requests.clear()
            res2 = superadmin_client.post(
                f"/api/communication-templates/{tpl_id}/test-sms",
                json={"toPhone": test_phone, "body": custom_body},
            )
            assert res2.status_code == 200, res2.text
            assert len(captured_requests) == 1
            msg2 = captured_requests[0]["message"]
            assert msg2 == f"Confirmed with Dr. Rishabh Momaya at {SAMPLE_TEMPLATE_DATA['clinic_name']}."
    finally:
        with SessionLocal() as db:
            db.execute(delete(CommunicationLog).where(CommunicationLog.recipient == test_phone))
            row = db.get(CommunicationChannelSetting, "sms")
            if prev_sms_state is None:
                if row is not None:
                    db.delete(row)
            elif row is not None:
                row.enabled, row.config_json, row.secret_json = prev_sms_state
            db.commit()

