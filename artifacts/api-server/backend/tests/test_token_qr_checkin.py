"""Arrival capability, scope isolation, MIME, and issuance regression coverage."""

import json
import secrets
import sys
import uuid
from datetime import timedelta
from email import message_from_string
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.database import SessionLocal
from app.main import app
from app.models import (
    ClinicBranch, ClinicDoctor, ClinicDoctorBranchMapping, ClinicDoctorSlot, ClinicRegistration,
    CommunicationChannelSetting, QueueBooking,
)
from app.routers.clinic_portal import require_clinic_session
from app.routers.frontdesk_auth import require_front_desk_session
from app.services import clinic_queue_service as queue, patient_booking_service as patient
from app.services import messaging_service as messaging
from app.services.arrival_scan_service import scan_arrival
from app.services.token_qr_service import (
    extract_phone_last4, generate_check_in_code, generate_qr_png, parse_check_in_code,
    parse_token_code, qr_payload,
)


@pytest.fixture
def scope(monkeypatch):
    monkeypatch.setattr(queue, "enqueue_template_notifications", lambda *a, **kw: True)
    monkeypatch.setattr(patient, "enqueue_template_notifications", lambda *a, **kw: True)
    suffix = secrets.token_hex(6)
    with SessionLocal() as db:
        clinic = ClinicRegistration(
            phone=f"+91{secrets.randbelow(10**10):010d}", clinic_name="QR Test Clinic",
            slug=f"qr-test-{suffix}", clinic_type="group", status="active", password_hash="test-only",
        )
        db.add(clinic)
        db.flush()
        branch = ClinicBranch(
            clinic_id=clinic.id, branch_name="QR Test Branch", branch_code="QR",
            city="Test", state="Test", country="India", pincode="100001", address_line_1="Test",
            status="active",
        )
        db.add(branch)
        db.flush()
        doctor = ClinicDoctor(clinic_id=clinic.id, branch_id=branch.id,
                              full_name="QR Doctor", specialization="General", status="active")
        db.add(doctor)
        db.flush()
        db.add(ClinicDoctorBranchMapping(doctor_id=doctor.id, branch_id=branch.id, status="active"))
        db.flush()
        slot = ClinicDoctorSlot(
            doctor_id=doctor.id, branch_id=branch.id,
            day_of_week=patient.VALID_DAYS[patient.today_ist().weekday()],
            start_time="00:00", end_time="23:59",
        )
        db.add(slot)
        db.flush()

        def booking(**overrides):
            n = secrets.randbelow(100000)
            values = dict(
                clinic_id=clinic.id, branch_id=branch.id, doctor_id=doctor.id, slot_id=slot.id,
                booking_date=patient.today_ist(), slot_start_time="00:00", slot_end_time="23:59",
                token_number=n, token_code=f"QR-{n}", queue_position=1, booking_source="qr_guest",
                patient_name="QR Test Patient", patient_phone="+919999999999",
                tentative_time="12:00", recommended_arrival_time="11:50", status="booked",
            )
            values.update(overrides)
            token = QueueBooking(**values)
            db.add(token)
            db.commit()
            return token

        db.commit()
        yield SimpleNamespace(db=db, clinic=clinic, branch=branch, doctor=doctor, slot=slot, booking=booking)
        app.dependency_overrides.clear()
        db.rollback()
        db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic.id))
        db.commit()


def scan(scope, token, **kwargs):
    return scan_arrival(scope.db, clinic=scope.clinic, scoped_branch=None,
                        raw_code=qr_payload(token.check_in_code), **kwargs)


def test_random_codes_and_png():
    codes = {generate_check_in_code() for _ in range(1000)}
    assert len(codes) == 1000
    for code in codes:
        assert len(code) == 43
        assert parse_check_in_code(qr_payload(code)) == code
    assert parse_check_in_code("QR-123") is None
    assert parse_check_in_code("https://example.com/" + generate_check_in_code()) is None
    assert generate_qr_png(qr_payload(next(iter(codes)))).startswith(b"\x89PNG\r\n\x1a\n")


@pytest.mark.parametrize("status", ["booked", "missed"])
def test_scan_arrives_idempotently_and_serializes(scope, status):
    token = scope.booking(status=status)
    assert patient.serialize_booking(token)["checkInQrPayload"] == qr_payload(token.check_in_code)
    assert queue.serialize_clinic_queue_token(token)["checkInQrPayload"] == qr_payload(token.check_in_code)
    result = scan(scope, token)
    assert result["arrival"]["status"] == "checked_in"
    assert not result["alreadyArrived"]
    first_arrival = token.checked_in_at
    assert first_arrival is not None
    second = scan(scope, token)
    assert second["alreadyArrived"]
    assert token.checked_in_at == first_arrival
    assert set(second["arrival"]) == {
        "patientName", "tokenCode", "doctorName", "roomName", "bookingDate", "status"
    }


@pytest.mark.parametrize("status", ["cancelled", "completed", "no_show", "in_consultation"])
def test_reject_terminal_or_consultation(scope, status):
    token = scope.booking(status=status)
    with pytest.raises(queue.ClinicQueueError, match="cannot check in") as exc:
        scan(scope, token)
    assert exc.value.code == "INVALID_TRANSITION"
    assert token.status == status


@pytest.mark.parametrize("offset", [-1, 1])
def test_reject_wrong_ist_date(scope, offset):
    token = scope.booking(booking_date=patient.today_ist() + timedelta(days=offset))
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan(scope, token)
    assert exc.value.code == "WRONG_DATE"
    assert token.status == "booked"


def test_scope_authorization_and_malformed_codes(scope):
    token = scope.booking()
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan_arrival(scope.db, clinic=SimpleNamespace(id=uuid.uuid4()), scoped_branch=None,
                     raw_code=token.check_in_code)
    assert exc.value.code == "TOKEN_NOT_FOUND"
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan_arrival(scope.db, clinic=scope.clinic, scoped_branch=SimpleNamespace(id=uuid.uuid4()),
                     raw_code=token.check_in_code)
    assert exc.value.code == "BRANCH_FORBIDDEN"
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan(scope, token, allowed_doctor_ids=set())
    assert exc.value.code == "DOCTOR_NOT_ASSIGNED"
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan(scope, token, selected_branch_id=str(uuid.uuid4()))
    assert exc.value.code == "BRANCH_FORBIDDEN"
    with pytest.raises(queue.ClinicQueueError) as exc:
        scan_arrival(scope.db, clinic=scope.clinic, scoped_branch=None, raw_code="BAD")
    assert exc.value.code == "INVALID_QR"
    assert token.status == "booked"


def test_endpoints_enforce_staff_scope_and_kiosk_branch(scope):
    token = scope.booking()
    body = {"code": qr_payload(token.check_in_code)}
    with TestClient(app) as client:
        assert client.post("/api/clinic-portal/queue/scan", json=body).status_code == 401
        assert client.post("/api/frontdesk-portal/queue/scan", json=body).status_code == 401
        ctx = SimpleNamespace(clinic=scope.clinic, branch=scope.branch, assigned_doctor_ids=set())
        app.dependency_overrides[require_front_desk_session] = lambda: ctx
        denied = client.post("/api/frontdesk-portal/queue/scan", json=body)
        assert denied.status_code == 403 and denied.json()["code"] == "DOCTOR_NOT_ASSIGNED"
        ctx.assigned_doctor_ids = {scope.doctor.id}
        success = client.post("/api/frontdesk-portal/queue/scan", json=body)
        assert success.status_code == 200 and success.json()["arrival"]["status"] == "checked_in"
        ctx.branch = SimpleNamespace(id=uuid.uuid4())
        assert client.post("/api/frontdesk-portal/queue/scan", json=body).status_code == 403
        ctx.branch = scope.branch
        app.dependency_overrides[require_clinic_session] = lambda: ctx
        assert client.post("/api/clinic-portal/queue/scan", json=body).json()["alreadyArrived"]
        base = f"/api/patient/public/{scope.clinic.slug}/kiosk"
        kiosk_default = client.get(base)
        assert kiosk_default.status_code == 200
        assert kiosk_default.json()["clinicName"] == "QR Test Clinic"
        assert kiosk_default.json()["successResetSeconds"] == 8
        assert kiosk_default.json()["errorResetSeconds"] == 6
        assert client.get(base + "?branch=invalid").status_code == 400
        assert client.post(base + "/scan", json={**body, "branchId": str(uuid.uuid4())}).status_code == 404
        result = client.post(base + "/scan", json={**body, "branchId": str(scope.branch.id)})
        assert result.status_code == 200 and result.json()["alreadyArrived"]
        assert "patientPhone" not in result.text and token.check_in_code not in result.text


def test_kiosk_auto_reset_settings_validation_and_persistence(scope):
    from fastapi import Depends
    from sqlalchemy.orm import Session
    from app.database import get_db

    with TestClient(app) as client:
        kiosk_url = f"/api/patient/public/{scope.clinic.slug}/kiosk"

        # Defaults on a freshly created clinic
        initial = client.get(kiosk_url)
        assert initial.status_code == 200
        assert initial.json()["successResetSeconds"] == 8
        assert initial.json()["errorResetSeconds"] == 6

        # Branch-scoped sessions update only their own branch override, not the clinic default
        def _branch_ctx(db: Session = Depends(get_db)):
            return SimpleNamespace(
                clinic=db.get(ClinicRegistration, scope.clinic.id),
                branch=db.get(ClinicBranch, scope.branch.id),
            )

        app.dependency_overrides[require_clinic_session] = _branch_ctx
        branch_updated = client.patch(
            "/api/clinic-portal/profile",
            json={"kioskSuccessResetSeconds": 12, "kioskErrorResetSeconds": 10},
        )
        assert branch_updated.status_code == 200
        branch_body = branch_updated.json()
        assert branch_body["clinic"]["kioskSuccessResetSeconds"] == 8
        assert branch_body["clinic"]["kioskErrorResetSeconds"] == 6
        assert branch_body["branch"]["kioskSuccessResetSeconds"] == 12
        assert branch_body["branch"]["kioskErrorResetSeconds"] == 10
        assert branch_body["branch"]["effectiveKioskSuccessResetSeconds"] == 12
        assert branch_body["branch"]["effectiveKioskErrorResetSeconds"] == 10

        # Public kiosk without branch param still uses clinic default; with branch param uses override
        assert client.get(kiosk_url).json()["successResetSeconds"] == 8
        assert client.get(kiosk_url).json()["errorResetSeconds"] == 6
        branch_kiosk = client.get(f"{kiosk_url}?branch={scope.branch.id}")
        assert branch_kiosk.status_code == 200
        assert branch_kiosk.json()["successResetSeconds"] == 12
        assert branch_kiosk.json()["errorResetSeconds"] == 10

        # Branch session can clear its override back to clinic default
        branch_reset = client.patch(
            "/api/clinic-portal/profile",
            json={"kioskSuccessResetSeconds": None, "kioskErrorResetSeconds": None},
        )
        assert branch_reset.status_code == 200
        assert branch_reset.json()["branch"]["kioskSuccessResetSeconds"] is None
        assert branch_reset.json()["branch"]["kioskErrorResetSeconds"] is None
        assert branch_reset.json()["branch"]["effectiveKioskSuccessResetSeconds"] == 8
        assert branch_reset.json()["branch"]["effectiveKioskErrorResetSeconds"] == 6
        assert client.get(f"{kiosk_url}?branch={scope.branch.id}").json()["successResetSeconds"] == 8

        # Clinic admin can update wait times within bounds (2..60)
        def _admin_ctx(db: Session = Depends(get_db)):
            return SimpleNamespace(
                clinic=db.get(ClinicRegistration, scope.clinic.id),
                branch=None,
            )

        app.dependency_overrides[require_clinic_session] = _admin_ctx

        assert client.patch("/api/clinic-portal/profile", json={"kioskSuccessResetSeconds": 1}).status_code == 400
        assert client.patch("/api/clinic-portal/profile", json={"kioskSuccessResetSeconds": 61}).status_code == 400
        assert client.patch("/api/clinic-portal/profile", json={"kioskErrorResetSeconds": 0}).status_code == 400
        assert client.patch("/api/clinic-portal/profile", json={"kioskErrorResetSeconds": 120}).status_code == 400

        updated = client.patch(
            "/api/clinic-portal/profile",
            json={"kioskSuccessResetSeconds": 15, "kioskErrorResetSeconds": 10},
        )
        assert updated.status_code == 200
        body = updated.json()
        assert body["message"] == "Check-In Kiosk auto-reset wait times updated."
        assert body["clinic"]["kioskSuccessResetSeconds"] == 15
        assert body["clinic"]["kioskErrorResetSeconds"] == 10
        assert body["clinic"]["defaultKioskSuccessResetSeconds"] == 8
        assert body["clinic"]["defaultKioskErrorResetSeconds"] == 6

        # Public kiosk endpoint immediately serves the updated clinic values
        refreshed = client.get(kiosk_url)
        assert refreshed.status_code == 200
        assert refreshed.json()["successResetSeconds"] == 15
        assert refreshed.json()["errorResetSeconds"] == 10

        # Passing null restores the defaults
        restored = client.patch(
            "/api/clinic-portal/profile",
            json={"kioskSuccessResetSeconds": None, "kioskErrorResetSeconds": None},
        )
        assert restored.status_code == 200
        assert restored.json()["clinic"]["kioskSuccessResetSeconds"] == 8
        assert restored.json()["clinic"]["kioskErrorResetSeconds"] == 6
        after_restore = client.get(kiosk_url)
        assert after_restore.json()["successResetSeconds"] == 8
        assert after_restore.json()["errorResetSeconds"] == 6


def test_group_branch_kiosk_auto_reset_overrides_and_fallback(scope):
    from fastapi import Depends
    from sqlalchemy.orm import Session
    from app.database import get_db

    # Convert test clinic into a multi-branch group with a second branch
    scope.clinic.clinic_type = "group"
    branch2 = ClinicBranch(
        clinic_id=scope.clinic.id,
        branch_name="Specialty Wing",
        branch_code="SW2",
        city="Test",
        state="Test",
        country="India",
        pincode="100004",
        address_line_1="Specialty Road",
        status="active",
    )
    scope.db.add(branch2)
    scope.db.commit()

    def _admin_ctx(db: Session = Depends(get_db)):
        return SimpleNamespace(
            clinic=db.get(ClinicRegistration, scope.clinic.id),
            branch=None,
            is_branch_scoped=False,
        )

    def _branch1_ctx(db: Session = Depends(get_db)):
        return SimpleNamespace(
            clinic=db.get(ClinicRegistration, scope.clinic.id),
            branch=db.get(ClinicBranch, scope.branch.id),
            is_branch_scoped=True,
        )

    kiosk_url = f"/api/patient/public/{scope.clinic.slug}/kiosk"

    with TestClient(app) as client:
        # Branch session cannot edit another branch's preferences via the Group Admin endpoint
        app.dependency_overrides[require_clinic_session] = _branch1_ctx
        forbidden = client.patch(
            f"/api/clinic-portal/branches/{branch2.id}/preferences",
            json={"kioskSuccessResetSeconds": 4, "kioskErrorResetSeconds": 4},
        )
        assert forbidden.status_code == 403

        # Group Admin sets clinic default to 10s / 8s
        app.dependency_overrides[require_clinic_session] = _admin_ctx
        clinic_update = client.patch(
            "/api/clinic-portal/profile",
            json={"kioskSuccessResetSeconds": 10, "kioskErrorResetSeconds": 8},
        )
        assert clinic_update.status_code == 200

        # Both branches inherit clinic default when unset
        b1_kiosk = client.get(f"{kiosk_url}?branch={scope.branch.id}")
        b2_kiosk = client.get(f"{kiosk_url}?branch={branch2.id}")
        assert b1_kiosk.json()["successResetSeconds"] == 10
        assert b1_kiosk.json()["errorResetSeconds"] == 8
        assert b2_kiosk.json()["successResetSeconds"] == 10
        assert b2_kiosk.json()["errorResetSeconds"] == 8

        # Validation bounds enforced on branch preferences endpoint
        assert client.patch(
            f"/api/clinic-portal/branches/{scope.branch.id}/preferences",
            json={"kioskSuccessResetSeconds": 1},
        ).status_code == 400
        assert client.patch(
            f"/api/clinic-portal/branches/{scope.branch.id}/preferences",
            json={"kioskErrorResetSeconds": 61},
        ).status_code == 400

        # Express branch overrides both; Specialty branch overrides only confirmation wait
        express_res = client.patch(
            f"/api/clinic-portal/branches/{scope.branch.id}/preferences",
            json={"kioskSuccessResetSeconds": 4, "kioskErrorResetSeconds": 4},
        )
        assert express_res.status_code == 200
        assert express_res.json()["branch"]["kioskSuccessResetSeconds"] == 4
        assert express_res.json()["branch"]["kioskErrorResetSeconds"] == 4
        assert express_res.json()["branch"]["effectiveKioskSuccessResetSeconds"] == 4
        assert express_res.json()["branch"]["effectiveKioskErrorResetSeconds"] == 4

        partial_res = client.patch(
            f"/api/clinic-portal/branches/{branch2.id}/preferences",
            json={"kioskSuccessResetSeconds": 20},
        )
        assert partial_res.status_code == 200
        assert partial_res.json()["branch"]["kioskSuccessResetSeconds"] == 20
        assert partial_res.json()["branch"]["kioskErrorResetSeconds"] is None
        assert partial_res.json()["branch"]["effectiveKioskSuccessResetSeconds"] == 20
        assert partial_res.json()["branch"]["effectiveKioskErrorResetSeconds"] == 8

        # Public kiosk resolves each branch independently while unscoped returns clinic default
        assert client.get(kiosk_url).json()["successResetSeconds"] == 10
        assert client.get(kiosk_url).json()["errorResetSeconds"] == 8

        b1_overridden = client.get(f"{kiosk_url}?branch={scope.branch.id}").json()
        assert b1_overridden["successResetSeconds"] == 4
        assert b1_overridden["errorResetSeconds"] == 4

        b2_partial = client.get(f"{kiosk_url}?branch={branch2.id}").json()
        assert b2_partial["successResetSeconds"] == 20
        assert b2_partial["errorResetSeconds"] == 8

        # List branches returns serialized overrides and effective values
        listed = client.get("/api/clinic-portal/branches")
        assert listed.status_code == 200
        by_id = {b["id"]: b for b in listed.json()["branches"]}
        assert by_id[str(scope.branch.id)]["kioskSuccessResetSeconds"] == 4
        assert by_id[str(branch2.id)]["effectiveKioskSuccessResetSeconds"] == 20
        assert by_id[str(branch2.id)]["effectiveKioskErrorResetSeconds"] == 8

        # Clearing branch override falls back to clinic default again
        cleared = client.patch(
            f"/api/clinic-portal/branches/{scope.branch.id}/preferences",
            json={"kioskSuccessResetSeconds": None, "kioskErrorResetSeconds": None},
        )
        assert cleared.status_code == 200
        assert cleared.json()["branch"]["kioskSuccessResetSeconds"] is None
        assert cleared.json()["branch"]["effectiveKioskSuccessResetSeconds"] == 10
        assert cleared.json()["branch"]["effectiveKioskErrorResetSeconds"] == 8
        b1_fallback = client.get(f"{kiosk_url}?branch={scope.branch.id}").json()
        assert b1_fallback["successResetSeconds"] == 10
        assert b1_fallback["errorResetSeconds"] == 8


def test_manual_issuance_includes_qr_email_variables(scope, monkeypatch):
    batches = []
    monkeypatch.setattr(queue, "enqueue_template_notifications", lambda batch: batches.extend(batch))
    result = queue.create_manual_queue_token(
        scope.db, clinic=scope.clinic, scoped_branch=scope.branch,
        doctor_id=str(scope.doctor.id), branch_id_raw=str(scope.branch.id),
        booking_date_raw=patient.today_ist().isoformat(),
        slot_id_raw=str(scope.slot.id), booking_source="phone",
        patient_name_raw="QR New Patient", patient_phone_raw="+919876543211",
        patient_email_raw="qr-test@example.com", patient_age=None, patient_gender=None,
        notes=None, mark_arrived=False,
    )
    assert parse_check_in_code(result["checkInQrPayload"])
    notification = next(n for n in batches if n["template_key"] == "appointment_booked_patient")
    assert notification["to_email"] == "qr-test@example.com"
    assert notification["email_variables"]["check_in_qr_payload"] == result["checkInQrPayload"]
    assert "check_in_qr_payload" not in notification["variables"]


def test_patient_self_booking_includes_qr_and_email_variables(scope, monkeypatch):
    from app.models import PatientAccount
    from app.security import ClientMetadata

    batches = []
    monkeypatch.setattr(patient, "enqueue_template_notifications", lambda batch: batches.extend(batch))
    acct = PatientAccount(
        phone=f"+91{secrets.randbelow(10**10):010d}",
        full_name="Self Book Patient",
        email="selfbook-qr@example.com",
        status="active",
    )
    scope.db.add(acct)
    scope.db.commit()
    try:
        serialized, *_ = patient.create_slot_booking(
            scope.db,
            slug=scope.clinic.slug,
            doctor_id=str(scope.doctor.id),
            branch_id_raw=str(scope.branch.id),
            booking_date_raw=patient.today_ist().isoformat(),
            slot_id_raw=str(scope.slot.id),
            patient_name_raw="Self Book Patient",
            patient_phone_raw=acct.phone,
            patient_email_raw=None,
            patient_age=32,
            patient_gender="Female",
            notes=None,
            guest_verification_token=None,
            signed_in_patient=acct,
            booking_source_hint="qr_patient",
            consent_accepted=True,
            metadata=ClientMetadata(
                ip_address="127.0.0.1",
                user_agent="pytest",
                device_name="Test",
                browser="Test",
                operating_system="Test",
            ),
        )
        assert parse_check_in_code(serialized["checkInQrPayload"])
        notification = next(n for n in batches if n["template_key"] == "appointment_booked_patient")
        assert notification["to_email"] == "selfbook-qr@example.com"
        assert notification["email_variables"]["check_in_qr_payload"] == serialized["checkInQrPayload"]
        assert "check_in_qr_payload" not in notification["variables"]
    finally:
        scope.db.execute(delete(PatientAccount).where(PatientAccount.id == acct.id))
        scope.db.commit()


def test_email_mime_and_existing_custom_template(monkeypatch):
    payload = qr_payload(generate_check_in_code())
    captured = []
    smtp = SimpleNamespace(
        enabled=True, config_json=json.dumps({"host": "test.invalid", "fromEmail": "test@example.com",
                                              "encryption": "none"}), secret_json="{}",
    )
    template = SimpleNamespace(is_active=True, subject="Token {{token_code}}",
                               body="<html><body>Custom confirmation {{token_code}}</body></html>")
    class FakeDB:
        def get(self, *args):
            return smtp
        def query(self, *args):
            return self
        def filter(self, *args):
            return self
        def first(self):
            return template
    class FakeSMTP:
        def __init__(self, *a, **kw):
            pass
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def ehlo(self):
            pass
        def sendmail(self, sender, recipients, message):
            captured.append(message_from_string(message))
    monkeypatch.setattr(messaging, "ensure_default_templates", lambda db: None)
    monkeypatch.setattr(messaging.smtplib, "SMTP", FakeSMTP)
    result = messaging.send_template_email(
        FakeDB(), template_key="appointment_booked_patient", to_email="qr-test@example.com",
        variables={"token_code": "QR-01", "check_in_qr_payload": payload},
    )
    assert result.sent
    msg = captured[0]
    assert msg.get_content_type() == "multipart/mixed"
    pngs = [p for p in msg.walk() if p.get_content_type() == "image/png"]
    assert len(pngs) == 2
    assert {p.get_content_disposition() for p in pngs} == {"inline", "attachment"}
    assert pngs[0]["Content-ID"] == "<digiq-check-in>"
    assert all(p.get_payload(decode=True) == generate_qr_png(payload) for p in pngs)
    html = next(p for p in msg.walk() if p.get_content_type() == "text/html").get_payload(decode=True).decode()
    assert "Custom confirmation QR-01" in html and "cid:digiq-check-in" in html
    assert html.index("cid:digiq-check-in") < html.index("</body>")
    assert template.body == "<html><body>Custom confirmation {{token_code}}</body></html>"
    assert messaging.build_email_body("No QR").get_content_type() == "multipart/alternative"


def test_booking_email_qr_placement_for_default_and_legacy_branded_templates(monkeypatch):
    payload = qr_payload(generate_check_in_code())
    smtp = SimpleNamespace(
        enabled=True,
        config_json=json.dumps({
            "host": "test.invalid",
            "fromEmail": "test@example.com",
            "encryption": "none",
        }),
        secret_json="{}",
    )
    footer_marker = "DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult."

    def render_with_template(body_html: str) -> tuple[str, SimpleNamespace]:
        captured = []
        template = SimpleNamespace(
            is_active=True,
            subject="Appointment Confirmed — Token {{token_code}}",
            body=body_html,
        )

        class FakeDB:
            def get(self, *args):
                return smtp

            def query(self, *args):
                return self

            def filter(self, *args):
                return self

            def first(self):
                return template

        class FakeSMTP:
            def __init__(self, *a, **kw):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def ehlo(self):
                pass

            def sendmail(self, sender, recipients, message):
                captured.append(message_from_string(message))

        monkeypatch.setattr(messaging, "ensure_default_templates", lambda db: None)
        monkeypatch.setattr(messaging.smtplib, "SMTP", FakeSMTP)
        result = messaging.send_template_email(
            FakeDB(),
            template_key="appointment_booked_patient",
            to_email="qr-placement@example.com",
            variables={
                "patient_name": "Asha Rao",
                "doctor_name": "Dr. Meera Nair",
                "clinic_name": "Sunrise Clinic",
                "branch_name": "Main Branch",
                "token_code": "T-104",
                "booking_date": "2026-12-14",
                "slot_time": "10:00 AM",
                "tentative_time": "10:15 AM",
                "arrival_time": "10:05 AM",
                "portal_url": "https://example.com/patient",
                "check_in_qr_payload": payload,
            },
        )
        assert result.sent
        msg = captured[0]
        html = next(
            p for p in msg.walk() if p.get_content_type() == "text/html"
        ).get_payload(decode=True).decode()
        return html, template

    # 1. Default template with {{check_in_qr_html}} placeholder
    default_html, _ = render_with_template(messaging.DEFAULT_APPOINTMENT_BOOKED_PATIENT_EMAIL_HTML)
    assert default_html.count("cid:digiq-check-in") == 1
    assert "Check-In QR Pass" in default_html
    assert default_html.index("cid:digiq-check-in") < default_html.index("Track Live Queue")
    assert default_html.index("Track Live Queue") < default_html.index(footer_marker)

    # 2. Legacy branded template predating {{check_in_qr_html}} placeholder
    legacy_branded_body = messaging.DEFAULT_APPOINTMENT_BOOKED_PATIENT_EMAIL_HTML.replace(
        "{{check_in_qr_html}}", ""
    )
    assert "{{check_in_qr_html}}" not in legacy_branded_body
    legacy_html, legacy_template = render_with_template(legacy_branded_body)
    assert legacy_html.count("cid:digiq-check-in") == 1
    assert "Check-In QR Pass" in legacy_html
    # QR must be injected inside the white card body above the footer, not after the footer.
    qr_index = legacy_html.index("cid:digiq-check-in")
    footer_index = legacy_html.index(footer_marker)
    assert legacy_html.index("Track Live Queue") < qr_index < footer_index
    assert "</td>" in legacy_html[qr_index:footer_index]
    assert legacy_template.body == legacy_branded_body

    # 3. Custom non-branded HTML fragment without </body>
    fragment_body = "<div>Custom plain confirmation {{token_code}}</div>"
    fragment_html, fragment_template = render_with_template(fragment_body)
    assert fragment_html.count("cid:digiq-check-in") == 1
    assert "Custom plain confirmation T-104" in fragment_html
    assert fragment_template.body == fragment_body


def test_parse_token_code_and_phone_last4():
    assert parse_token_code("T2") == "T2"
    assert parse_token_code("  r1-1 ") == "R1-1"
    assert parse_token_code("a1") == "A1"
    assert parse_token_code("BAD") is None
    assert parse_token_code("digiq-checkin:T2") is None
    assert parse_token_code("   ") is None
    assert extract_phone_last4("+91 98765-43210") == "3210"
    assert extract_phone_last4("123") is None


def test_kiosk_short_token_phone_verification_and_case_insensitivity(scope):
    token = scope.booking(
        token_code="T2",
        patient_name="Priya Sharma",
        patient_phone="+919876543210",
    )
    tomorrow = scope.booking(
        token_code="T9",
        booking_date=patient.today_ist() + timedelta(days=1),
        patient_phone="+919876543210",
    )
    base = f"/api/patient/public/{scope.clinic.slug}/kiosk/scan"
    with TestClient(app) as client:
        missing = client.post(base, json={"code": "T2"})
        assert missing.status_code == 400
        assert missing.json()["code"] == "PHONE_VERIFICATION_REQUIRED"
        assert "Priya" not in missing.text

        invalid = client.post(base, json={"code": "T2", "phoneLast4": "12"})
        assert invalid.status_code == 400
        assert invalid.json()["code"] == "INVALID_PHONE_LAST4"

        mismatch = client.post(base, json={"code": "T2", "phoneLast4": "0000"})
        assert mismatch.status_code == 400
        assert mismatch.json()["code"] == "PHONE_MISMATCH"
        assert "Priya" not in mismatch.text and "3210" not in mismatch.text
        scope.db.refresh(token)
        assert token.status == "booked"

        # Case-insensitive short token + matching last 4 digits succeeds
        ok = client.post(base, json={"code": "  t2 ", "phoneLast4": "3210"})
        assert ok.status_code == 200
        data = ok.json()
        assert not data["alreadyArrived"]
        assert data["arrival"]["tokenCode"] == "T2"
        assert data["arrival"]["status"] == "checked_in"
        assert "patientPhone" not in ok.text and token.check_in_code not in ok.text

        # Repeat short-token check-in is idempotent
        repeat = client.post(base, json={"code": "T2", "phoneLast4": "3210"})
        assert repeat.status_code == 200 and repeat.json()["alreadyArrived"]

        # Full QR payload still works in one step without phoneLast4
        qr_res = client.post(base, json={"code": qr_payload(token.check_in_code)})
        assert qr_res.status_code == 200 and qr_res.json()["alreadyArrived"]

        # Future booking is not matched by short token code
        future_res = client.post(base, json={"code": tomorrow.token_code, "phoneLast4": "3210"})
        assert future_res.status_code == 404 and future_res.json()["code"] == "TOKEN_NOT_FOUND"


def test_kiosk_short_token_duplicate_code_disambiguation_and_ambiguity(scope):
    branch2 = ClinicBranch(
        clinic_id=scope.clinic.id, branch_name="Second Branch", branch_code="QR2",
        city="Test", state="Test", country="India", pincode="100002", address_line_1="Test 2",
        status="active",
    )
    scope.db.add(branch2)
    scope.db.flush()
    doctor2 = ClinicDoctor(
        clinic_id=scope.clinic.id, branch_id=branch2.id,
        full_name="Second QR Doctor", specialization="General", status="active",
    )
    scope.db.add(doctor2)
    scope.db.flush()
    scope.db.add(ClinicDoctorBranchMapping(doctor_id=doctor2.id, branch_id=branch2.id, status="active"))
    slot2 = ClinicDoctorSlot(
        doctor_id=doctor2.id, branch_id=branch2.id,
        day_of_week=patient.VALID_DAYS[patient.today_ist().weekday()],
        start_time="00:00", end_time="23:59",
    )
    scope.db.add(slot2)
    scope.db.commit()

    # Duplicate code "A1" across branches with distinct phones -> disambiguated by last-4
    b1 = scope.booking(token_code="A1", patient_name="Branch One Patient", patient_phone="+919876501111")
    b2 = scope.booking(
        branch_id=branch2.id, doctor_id=doctor2.id, slot_id=slot2.id,
        token_code="A1", patient_name="Branch Two Patient", patient_phone="+919876502222",
    )
    # Duplicate code "R1-1" across branches with identical last-4 -> ambiguous on unscoped kiosk,
    # resolved when branchId is provided
    scope.booking(token_code="R1-1", patient_name="Ambiguous Alpha", patient_phone="+919876504444")
    b4 = scope.booking(
        branch_id=branch2.id, doctor_id=doctor2.id, slot_id=slot2.id,
        token_code="R1-1", patient_name="Ambiguous Beta", patient_phone="+919876504444",
    )

    base = f"/api/patient/public/{scope.clinic.slug}/kiosk/scan"
    with TestClient(app) as client:
        disambiguated = client.post(base, json={"code": "a1", "phoneLast4": "2222"})
        assert disambiguated.status_code == 200
        assert disambiguated.json()["arrival"]["patientName"] == "Branch Two Patient"
        scope.db.refresh(b1)
        scope.db.refresh(b2)
        assert b1.status == "booked" and b2.status == "checked_in"

        ambiguous = client.post(base, json={"code": "R1-1", "phoneLast4": "4444"})
        assert ambiguous.status_code == 409
        assert ambiguous.json()["code"] == "AMBIGUOUS_TOKEN"
        assert "front desk" in ambiguous.json()["error"].lower()
        assert "Ambiguous Alpha" not in ambiguous.text and "Ambiguous Beta" not in ambiguous.text

        scoped = client.post(base, json={"code": "r1-1", "phoneLast4": "4444", "branchId": str(branch2.id)})
        assert scoped.status_code == 200
        assert scoped.json()["arrival"]["patientName"] == "Ambiguous Beta"
        scope.db.refresh(b4)
        assert b4.status == "checked_in"


def test_staff_endpoints_direct_short_token_with_branch_and_doctor_scope(scope):
    branch2 = ClinicBranch(
        clinic_id=scope.clinic.id, branch_name="Staff Second Branch", branch_code="SB2",
        city="Test", state="Test", country="India", pincode="100003", address_line_1="Test 3",
        status="active",
    )
    scope.db.add(branch2)
    scope.db.flush()
    doctor2 = ClinicDoctor(
        clinic_id=scope.clinic.id, branch_id=branch2.id,
        full_name="Staff Second Doctor", specialization="General", status="active",
    )
    scope.db.add(doctor2)
    scope.db.flush()
    scope.db.add(ClinicDoctorBranchMapping(doctor_id=doctor2.id, branch_id=branch2.id, status="active"))
    slot2 = ClinicDoctorSlot(
        doctor_id=doctor2.id, branch_id=branch2.id,
        day_of_week=patient.VALID_DAYS[patient.today_ist().weekday()],
        start_time="00:00", end_time="23:59",
    )
    scope.db.add(slot2)
    scope.db.commit()

    b1 = scope.booking(token_code="T5", patient_name="Doctor One Patient", patient_phone="+919876505555")
    b2 = scope.booking(
        branch_id=branch2.id, doctor_id=doctor2.id, slot_id=slot2.id,
        token_code="T5", patient_name="Doctor Two Patient", patient_phone="+919876506666",
    )
    b_only_b2 = scope.booking(
        branch_id=branch2.id, doctor_id=doctor2.id, slot_id=slot2.id,
        token_code="T8", patient_name="Only Branch Two", patient_phone="+919876508888",
    )
    scope.booking(
        token_code="T77",
        booking_date=patient.today_ist() - timedelta(days=1),
        patient_phone="+919876507777",
    )

    with TestClient(app) as client:
        fd_ctx = SimpleNamespace(clinic=scope.clinic, branch=scope.branch, assigned_doctor_ids=set())
        app.dependency_overrides[require_front_desk_session] = lambda: fd_ctx

        # Unassigned doctor blocked
        denied_doc = client.post("/api/frontdesk-portal/queue/scan", json={"code": "t5"})
        assert denied_doc.status_code == 403 and denied_doc.json()["code"] == "DOCTOR_NOT_ASSIGNED"

        # Assigned doctor checks in directly without phoneLast4
        fd_ctx.assigned_doctor_ids = {scope.doctor.id}
        fd_ok = client.post("/api/frontdesk-portal/queue/scan", json={"code": "t5"})
        assert fd_ok.status_code == 200
        assert fd_ok.json()["arrival"]["patientName"] == "Doctor One Patient"
        assert fd_ok.json()["arrival"]["status"] == "checked_in"
        scope.db.refresh(b1)
        assert b1.status == "checked_in"

        # Token in another branch blocked for branch-scoped front desk
        denied_branch = client.post("/api/frontdesk-portal/queue/scan", json={"code": b_only_b2.token_code})
        assert denied_branch.status_code == 403 and denied_branch.json()["code"] == "BRANCH_FORBIDDEN"

        # Clinic portal (group-level, branch=None)
        clinic_ctx = SimpleNamespace(clinic=scope.clinic, branch=None)
        app.dependency_overrides[require_clinic_session] = lambda: clinic_ctx

        # Duplicate T5 across two branches without branchId -> 409 AMBIGUOUS_TOKEN
        amb = client.post("/api/clinic-portal/queue/scan", json={"code": "T5"})
        assert amb.status_code == 409 and amb.json()["code"] == "AMBIGUOUS_TOKEN"

        # Selecting branch2 disambiguates T5 directly without phoneLast4
        clinic_ok = client.post(
            "/api/clinic-portal/queue/scan",
            json={"code": "t5", "branchId": str(branch2.id)},
        )
        assert clinic_ok.status_code == 200
        assert clinic_ok.json()["arrival"]["patientName"] == "Doctor Two Patient"
        scope.db.refresh(b2)
        assert b2.status == "checked_in"

        # Yesterday's token is not matched by short token code
        past = client.post("/api/clinic-portal/queue/scan", json={"code": "T77"})
        assert past.status_code == 404 and past.json()["code"] == "TOKEN_NOT_FOUND"
