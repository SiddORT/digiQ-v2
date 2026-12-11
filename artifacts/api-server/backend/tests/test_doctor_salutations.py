"""Backend tests for doctor salutations across Admin, Clinic Portal, and Doctor Portal."""

import secrets
import sys
import uuid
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
    ClinicDoctor,
    ClinicRegistration,
    ClinicSession,
    CommunicationLog,
    DoctorAccount,
    DoctorAuthChallenge,
    DoctorSession,
    DoctorSpecialization,
)
from app.security import (  # noqa: E402
    clinic_login_rate_limiter,
    doctor_login_rate_limiter,
    hash_password,
    login_rate_limiter,
)
from app.services import doctor_auth_service  # noqa: E402
from app.services.doctor_name_service import (  # noqa: E402
    ALLOWED_SALUTATIONS,
    extract_leading_salutation,
    format_doctor_name,
    normalize_salutation,
    split_and_normalize_doctor_name,
)
from app.services.messaging_service import DeliveryResult, render_template_text  # noqa: E402

TEST_TAG = f"saltest-{secrets.token_hex(3)}"
TEST_CLINIC_PHONE_PREFIX = "+9199974"
TEST_DOC_PHONE_PREFIX = "+9198874"
STRONG_PW = "SalutationTest#2026!"


def _cleanup() -> None:
    with SessionLocal() as db:
        clinic_ids = [
            row[0]
            for row in db.query(ClinicRegistration.id)
            .filter(ClinicRegistration.phone.like(f"{TEST_CLINIC_PHONE_PREFIX}%"))
            .all()
        ]
        doc_acct_ids = [
            row[0]
            for row in db.query(DoctorAccount.id)
            .filter(DoctorAccount.phone.like(f"{TEST_DOC_PHONE_PREFIX}%"))
            .all()
        ]
        admin_doc_ids = [
            row[0]
            for row in db.query(ClinicDoctor.id)
            .filter(ClinicDoctor.email.like(f"%@{TEST_TAG}.digiq.in"))
            .all()
        ]
        all_doc_ids = set(admin_doc_ids)
        if clinic_ids:
            clinic_doc_ids = [
                row[0]
                for row in db.query(ClinicDoctor.id)
                .filter(ClinicDoctor.clinic_id.in_(clinic_ids))
                .all()
            ]
            all_doc_ids.update(clinic_doc_ids)
        if all_doc_ids:
            db.execute(delete(DoctorAuthChallenge).where(DoctorAuthChallenge.clinic_doctor_id.in_(all_doc_ids)))
            db.execute(delete(ClinicDoctor).where(ClinicDoctor.id.in_(all_doc_ids)))
        if doc_acct_ids:
            db.execute(delete(DoctorAuthChallenge).where(DoctorAuthChallenge.doctor_account_id.in_(doc_acct_ids)))
            db.execute(delete(DoctorSession).where(DoctorSession.doctor_account_id.in_(doc_acct_ids)))
            db.execute(delete(DoctorAccount).where(DoctorAccount.id.in_(doc_acct_ids)))
        if clinic_ids:
            db.execute(delete(ClinicSession).where(ClinicSession.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"{TEST_DOC_PHONE_PREFIX}%")
                | CommunicationLog.recipient.like(f"%@{TEST_TAG}.digiq.in")
            )
        )
        db.commit()


@pytest.fixture(autouse=True)
def _isolate_and_cleanup(monkeypatch):
    from app.services import messaging_service, notification_jobs
    from app.services.messaging_service import ChannelReadiness

    clinic_login_rate_limiter.reset()
    doctor_login_rate_limiter.reset()
    login_rate_limiter.reset()
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_sms_ready",
        lambda *args, **kwargs: ChannelReadiness(ready=False, reason="test-isolated"),
    )
    monkeypatch.setattr(
        doctor_auth_service,
        "check_template_email_ready",
        lambda *args, **kwargs: ChannelReadiness(ready=False, reason="test-isolated"),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_sms",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="test-isolated"),
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_email",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="test-isolated"),
    )
    _cleanup()
    yield
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    _cleanup()


def test_salutation_normalization_extraction_and_formatting():
    for sal in ALLOWED_SALUTATIONS:
        assert normalize_salutation(sal) == sal
    assert normalize_salutation("dr") == "Dr."
    assert normalize_salutation("prof dr") == "Prof. Dr."
    assert normalize_salutation("  mrs ") == "Mrs."
    assert normalize_salutation("") is None
    assert normalize_salutation(None) is None
    assert normalize_salutation("none") is None

    with pytest.raises(ValueError):
        normalize_salutation("Sir")

    assert extract_leading_salutation("Dr. Ananya Sharma") == ("Dr.", "Ananya Sharma")
    assert extract_leading_salutation("Dr. Dr. Ananya Sharma") == ("Dr.", "Ananya Sharma")
    assert extract_leading_salutation("Prof. Dr. Vikram Rao") == ("Prof. Dr.", "Vikram Rao")
    assert extract_leading_salutation("Prof. Dr. Dr. Vikram Rao") == ("Prof. Dr.", "Vikram Rao")
    assert extract_leading_salutation("Ananya Sharma") == (None, "Ananya Sharma")
    assert extract_leading_salutation("Dr.") == (None, "Dr.")

    # Saving with salutation selected strips duplicate leading title from full_name
    assert split_and_normalize_doctor_name(
        "Dr. Ananya Sharma", "Dr.", salutation_provided=True
    ) == ("Dr.", "Ananya Sharma")
    assert split_and_normalize_doctor_name(
        "Dr. Vikram Rao", "Prof. Dr.", salutation_provided=True
    ) == ("Prof. Dr.", "Vikram Rao")
    assert split_and_normalize_doctor_name(
        "Ananya Sharma", None, salutation_provided=True
    ) == (None, "Ananya Sharma")

    # Legacy caller omitting salutation extracts leading title automatically
    assert split_and_normalize_doctor_name(
        "Prof. Meera Nair", None, salutation_provided=False
    ) == ("Prof.", "Meera Nair")

    # Display formatter never produces double prefixes
    assert format_doctor_name("Ananya Sharma", "Dr.") == "Dr. Ananya Sharma"
    assert format_doctor_name("Dr. Ananya Sharma", "Dr.") == "Dr. Ananya Sharma"
    assert format_doctor_name("Ananya Sharma", None) == "Ananya Sharma"

    # Legacy custom template with hardcoded "Dr. {{doctor_name}}" does not double-prefix
    assert (
        render_template_text("Hello Dr. {{doctor_name}}, welcome!", {"doctor_name": "Dr. Ananya Sharma"})
        == "Hello Dr. Ananya Sharma, welcome!"
    )
    assert (
        render_template_text("Hello Dr. {{doctor_name}}, welcome!", {"doctor_name": "Prof. Dr. Vikram Rao"})
        == "Hello Prof. Dr. Vikram Rao, welcome!"
    )
    assert (
        render_template_text("Hello {{doctor_name}}, welcome!", {"doctor_name": "Ananya Sharma"})
        == "Hello Ananya Sharma, welcome!"
    )


def test_admin_doctor_master_salutation_crud():
    sa_pw = f"SuperAdmin#{secrets.token_hex(4)}99!"
    provision_superadmin(password=sa_pw)
    with SessionLocal() as db:
        sa = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
        assert sa is not None
        sa.password_hash = hash_password(sa_pw)
        sa.status = "active"
        sa.failed_login_count = 0
        sa.locked_until = None
        spec = db.scalar(select(DoctorSpecialization).where(DoctorSpecialization.status == "active"))
        assert spec is not None
        spec_id = str(spec.id)
        db.commit()

    client = TestClient(app)
    login_res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": sa_pw, "rememberMe": False},
    )
    assert login_res.status_code == 200, login_res.text
    headers = {"X-CSRF-Token": login_res.json()["csrfToken"]}

    # Reject invalid salutation
    bad_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "salutation": "Lord",
            "fullName": "Vikram Rao",
            "email": f"bad@{TEST_TAG}.digiq.in",
            "phoneCountryCode": "+91",
            "phone": "9887400001",
            "specializationId": spec_id,
            "clinicDays": ["Mon", "Wed"],
            "clinicStartTime": "09:00",
            "clinicEndTime": "17:00",
            "status": "active",
        },
    )
    assert bad_res.status_code == 400
    assert bad_res.json()["code"] == "INVALID_SALUTATION"

    # Create with Prof. Dr. + redundant leading "Dr. " in fullName -> no double prefix
    create_res = client.post(
        "/api/doctors",
        headers=headers,
        json={
            "salutation": "Prof. Dr.",
            "fullName": "Dr. Vikram Rao",
            "email": f"vikram@{TEST_TAG}.digiq.in",
            "phoneCountryCode": "+91",
            "phone": "9887400002",
            "specializationId": spec_id,
            "clinicDays": ["Mon", "Wed", "Fri"],
            "clinicStartTime": "09:00",
            "clinicEndTime": "17:00",
            "status": "active",
        },
    )
    assert create_res.status_code == 201, create_res.text
    doc = create_res.json()["doctor"]
    assert doc["salutation"] == "Prof. Dr."
    assert doc["fullName"] == "Vikram Rao"
    assert doc["displayName"] == "Prof. Dr. Vikram Rao"
    doc_id = doc["id"]

    # Search by formatted salutation + name
    search_res = client.get("/api/doctors?search=Prof.+Dr.+Vikram")
    assert search_res.status_code == 200
    assert any(item["id"] == doc_id for item in search_res.json()["items"])

    # Update to no salutation (None)
    update_res = client.put(
        f"/api/doctors/{doc_id}",
        headers=headers,
        json={
            "salutation": None,
            "fullName": "Vikram S. Rao",
            "email": f"vikram@{TEST_TAG}.digiq.in",
            "phoneCountryCode": "+91",
            "phone": "9887400002",
            "specializationId": spec_id,
            "clinicDays": ["Mon", "Wed", "Fri"],
            "clinicStartTime": "09:00",
            "clinicEndTime": "17:00",
            "status": "active",
        },
    )
    assert update_res.status_code == 200, update_res.text
    updated = update_res.json()["doctor"]
    assert updated["salutation"] is None
    assert updated["fullName"] == "Vikram S. Rao"
    assert updated["displayName"] == "Vikram S. Rao"


def test_clinic_portal_and_doctor_portal_salutation_sync():
    clinic_phone = f"{TEST_CLINIC_PHONE_PREFIX}00001"
    clinic_email = f"clinic1@{TEST_TAG}.digiq.in"
    clinic_slug = f"sal-clinic-{TEST_TAG}"
    clinic2_phone = f"{TEST_CLINIC_PHONE_PREFIX}00002"
    clinic2_email = f"clinic2@{TEST_TAG}.digiq.in"
    clinic2_slug = f"sal-clinic2-{TEST_TAG}"
    doc_phone_local = "9887400010"
    doc_phone_e164 = f"+91{doc_phone_local}"

    with SessionLocal() as db:
        c1 = ClinicRegistration(
            id=uuid.uuid4(),
            phone=clinic_phone,
            email=clinic_email,
            clinic_name="Salutation Care Clinic",
            slug=clinic_slug,
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        c2 = ClinicRegistration(
            id=uuid.uuid4(),
            phone=clinic2_phone,
            email=clinic2_email,
            clinic_name="Pending Invite Clinic",
            slug=clinic2_slug,
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add_all([c1, c2])
        db.commit()
        c2_id = c2.id

    clinic_client = TestClient(app)
    login_res = clinic_client.post(
        "/api/clinic-portal/auth/login",
        json={"identifier": clinic_email, "password": STRONG_PW},
    )
    assert login_res.status_code == 200, login_res.text
    clinic_headers = {"X-CSRF-Token": login_res.json()["csrfToken"]}

    # Create doctor with salutation + redundant "Dr. " in fullName
    create_res = clinic_client.post(
        "/api/clinic-portal/doctors",
        headers=clinic_headers,
        json={
            "salutation": "Dr.",
            "fullName": "Dr. Ananya Sharma",
            "specialization": "Cardiology",
            "phone": doc_phone_local,
            "email": f"ananya@{TEST_TAG}.digiq.in",
            "status": "active",
        },
    )
    assert create_res.status_code == 201, create_res.text
    doc = create_res.json()["doctor"]
    assert doc["salutation"] == "Dr."
    assert doc["fullName"] == "Ananya Sharma"
    assert doc["displayName"] == "Dr. Ananya Sharma"
    doc_id = doc["id"]

    # Update salutation to Ms.
    edit_res = clinic_client.put(
        f"/api/clinic-portal/doctors/{doc_id}",
        headers=clinic_headers,
        json={
            "salutation": "Ms.",
            "fullName": "Ananya Sharma",
            "specialization": "Cardiology",
            "phone": doc_phone_local,
            "email": f"ananya@{TEST_TAG}.digiq.in",
            "status": "active",
        },
    )
    assert edit_res.status_code == 200, edit_res.text
    assert edit_res.json()["doctor"]["salutation"] == "Ms."
    assert edit_res.json()["doctor"]["displayName"] == "Ms. Ananya Sharma"

    # Public clinic and public doctor endpoints expose salutation + displayName
    pub_clinic = clinic_client.get(f"/api/clinic-portal/public/{clinic_slug}")
    assert pub_clinic.status_code == 200
    pub_doc = pub_clinic.json()["doctors"][0]
    assert pub_doc["salutation"] == "Ms."
    assert pub_doc["fullName"] == "Ananya Sharma"
    assert pub_doc["displayName"] == "Ms. Ananya Sharma"

    pub_detail = clinic_client.get(f"/api/clinic-portal/public/{clinic_slug}/doctors/{doc_id}")
    assert pub_detail.status_code == 200
    assert pub_detail.json()["doctor"]["salutation"] == "Ms."
    assert pub_detail.json()["doctor"]["displayName"] == "Ms. Ananya Sharma"

    # Invite doctor to Doctor Portal -> DoctorAccount inherits salutation
    invite_res = clinic_client.post(
        f"/api/clinic-portal/doctors/{doc_id}/invite",
        headers=clinic_headers,
    )
    assert invite_res.status_code == 200, invite_res.text

    with SessionLocal() as db:
        acct = db.scalar(select(DoctorAccount).where(DoctorAccount.phone == doc_phone_e164))
        assert acct is not None
        assert acct.salutation == "Ms."
        assert acct.full_name == "Ananya Sharma"

        # Activate account and accept clinic 1, while keeping clinic 2 pending_acceptance
        acct.password_hash = hash_password(STRONG_PW)
        acct.status = "active"
        cd1 = db.get(ClinicDoctor, uuid.UUID(doc_id))
        assert cd1 is not None
        cd1.portal_link_status = "accepted"

        cd2_pending = ClinicDoctor(
            id=uuid.uuid4(),
            clinic_id=c2_id,
            doctor_account_id=acct.id,
            portal_link_status="pending_acceptance",
            salutation="Dr.",
            full_name="Ananya Old",
            specialization="Cardiology",
            phone=doc_phone_e164,
            status="active",
        )
        db.add(cd2_pending)
        db.commit()
        cd2_id = cd2_pending.id

    # Sign in to Doctor Portal
    doc_client = TestClient(app)
    doc_login = doc_client.post(
        "/api/doctor-auth/login",
        json={"phone": doc_phone_e164, "password": STRONG_PW},
    )
    assert doc_login.status_code == 200, doc_login.text
    doc_headers = {"X-CSRF-Token": doc_login.json()["csrfToken"]}

    # Verify /doctor-auth/me returns salutation + displayName
    me_res = doc_client.get("/api/doctor-auth/me")
    assert me_res.status_code == 200
    assert me_res.json()["doctor"]["salutation"] == "Ms."
    assert me_res.json()["doctor"]["displayName"] == "Ms. Ananya Sharma"

    # Reject invalid salutation on /doctor-portal/profile
    bad_prof = doc_client.patch(
        "/api/doctor-portal/profile",
        headers=doc_headers,
        json={"salutation": "Captain", "fullName": "Ananya Deshmukh"},
    )
    assert bad_prof.status_code == 400
    assert bad_prof.json()["code"] == "INVALID_SALUTATION"

    # Update profile via Doctor Portal -> syncs to accepted clinic_doctor, NOT pending_acceptance
    prof_res = doc_client.patch(
        "/api/doctor-portal/profile",
        headers=doc_headers,
        json={"salutation": "Prof. Dr.", "fullName": "Dr. Ananya Deshmukh"},
    )
    assert prof_res.status_code == 200, prof_res.text
    prof_body = prof_res.json()
    assert prof_body["doctor"]["salutation"] == "Prof. Dr."
    assert prof_body["doctor"]["fullName"] == "Ananya Deshmukh"
    assert prof_body["doctor"]["displayName"] == "Prof. Dr. Ananya Deshmukh"
    assert prof_body["syncedClinicCount"] == 1

    # Verify /doctor-portal/overview reflects the updated name
    ov_res = doc_client.get("/api/doctor-portal/overview")
    assert ov_res.status_code == 200
    assert ov_res.json()["doctor"]["displayName"] == "Prof. Dr. Ananya Deshmukh"
    assert ov_res.json()["clinics"][0]["doctorName"] == "Prof. Dr. Ananya Deshmukh"

    # Verify DB sync: accepted clinic doctor updated, pending record untouched
    with SessionLocal() as db:
        cd1_refreshed = db.get(ClinicDoctor, uuid.UUID(doc_id))
        cd2_refreshed = db.get(ClinicDoctor, cd2_id)
        assert cd1_refreshed is not None
        assert cd1_refreshed.salutation == "Prof. Dr."
        assert cd1_refreshed.full_name == "Ananya Deshmukh"
        assert cd2_refreshed is not None
        assert cd2_refreshed.salutation == "Dr."
        assert cd2_refreshed.full_name == "Ananya Old"
