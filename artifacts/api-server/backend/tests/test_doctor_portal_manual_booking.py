"""
Backend tests for Doctor Portal manual & follow-up token booking (90-day horizon).
Covers doctor-scoped authorization, active clinic/branch mapping enforcement,
90-day availability calendar, doctor-scoped patient lookup, duplicate-phone and
capacity/overbook rules, and booking notifications.
"""

import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import (  # noqa: E402
    ClinicBranch,
    ClinicDoctor,
    ClinicDoctorBranchMapping,
    ClinicDoctorSlot,
    ClinicDoctorUnavailability,
    InAppNotification,
    ClinicRegistration,
    CommunicationLog,
    DoctorAccount,
    DoctorSession,
    QueueBooking,
    QueueSession,
)
from app.security import doctor_login_rate_limiter, hash_password  # noqa: E402
from app.services.patient_booking_service import VALID_DAYS, today_ist  # noqa: E402

TEST_CLINIC_PHONE_PREFIX = "+9199993"
TEST_DOC_PHONE_PREFIX = "+9198883"
TEST_PATIENT_PHONE_PREFIX = "+9197773"
STRONG_PW = "DoctorBook#2026!"


def _cleanup() -> None:
    db = SessionLocal()
    try:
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
        if clinic_ids:
            db.execute(delete(InAppNotification).where(InAppNotification.clinic_id.in_(clinic_ids)))
            db.execute(delete(QueueBooking).where(QueueBooking.clinic_id.in_(clinic_ids)))
            db.execute(delete(QueueSession).where(QueueSession.clinic_id.in_(clinic_ids)))
            doc_ids = [
                row[0]
                for row in db.query(ClinicDoctor.id)
                .filter(ClinicDoctor.clinic_id.in_(clinic_ids))
                .all()
            ]
            if doc_ids:
                db.execute(delete(ClinicDoctorUnavailability).where(ClinicDoctorUnavailability.doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctorBranchMapping).where(ClinicDoctorBranchMapping.doctor_id.in_(doc_ids)))
                db.execute(delete(ClinicDoctor).where(ClinicDoctor.id.in_(doc_ids)))
            db.execute(delete(ClinicBranch).where(ClinicBranch.clinic_id.in_(clinic_ids)))
            db.execute(delete(ClinicRegistration).where(ClinicRegistration.id.in_(clinic_ids)))
        if doc_acct_ids:
            db.execute(delete(DoctorSession).where(DoctorSession.doctor_account_id.in_(doc_acct_ids)))
            db.execute(delete(DoctorAccount).where(DoctorAccount.id.in_(doc_acct_ids)))
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"{TEST_PATIENT_PHONE_PREFIX}%")
                | CommunicationLog.recipient.like(f"{TEST_CLINIC_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    from app.services import messaging_service, notification_jobs
    from app.services.messaging_service import DeliveryResult

    # Isolate outbound SMTP and SMS transports so tests never hit live gateways.
    monkeypatch.setattr(
        messaging_service,
        "send_raw_email",
        lambda *args, **kwargs: DeliveryResult(attempted=False, sent=False, reason="Test SMTP isolated"),
    )
    class _FakeHttpxClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, *args, **kwargs):
            raise RuntimeError("Test SMS transport isolated")

    monkeypatch.setattr(messaging_service.httpx, "Client", _FakeHttpxClient)

    doctor_login_rate_limiter.reset()
    _cleanup()
    yield
    notification_jobs.wait_for_pending_notifications(timeout=5.0)
    _cleanup()
    doctor_login_rate_limiter.reset()


def _seed_doctor_account(phone: str, name: str) -> DoctorAccount:
    db = SessionLocal()
    try:
        acct = DoctorAccount(
            phone=phone,
            full_name=name,
            email=f"{phone.replace('+', '')}@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(acct)
        db.commit()
        db.refresh(acct)
        return acct
    finally:
        db.close()


def _login_doctor(client: TestClient, phone: str) -> str:
    res = client.post(
        "/api/doctor-auth/login",
        json={"phone": phone, "password": STRONG_PW, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    return res.json()["csrfToken"]


def _seed_individual_clinic_with_doctors():
    """Create an active individual clinic with Doctor A (accepted, active), Doctor B (accepted, active),
    and a pending clinic link for Doctor A."""
    db = SessionLocal()
    try:
        clinic_main = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0001",
            email="docbook-main@test.digiq.in",
            clinic_name="Sunrise Heart Clinic",
            slug="sunrise-heart-docbook",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="12 MG Road",
            status="active",
        )
        clinic_pending = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0002",
            email="docbook-pending@test.digiq.in",
            clinic_name="Pending Care Clinic",
            slug="pending-care-docbook",
            clinic_type="individual",
            password_hash=hash_password(STRONG_PW),
            pincode="560002",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="24 Residency Road",
            status="active",
        )
        db.add_all([clinic_main, clinic_pending])
        db.flush()

        acct_a = DoctorAccount(
            phone=f"{TEST_DOC_PHONE_PREFIX}0001",
            full_name="Dr. Meera Nair",
            email="meera@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        acct_b = DoctorAccount(
            phone=f"{TEST_DOC_PHONE_PREFIX}0002",
            full_name="Dr. Arjun Rao",
            email="arjun@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add_all([acct_a, acct_b])
        db.flush()

        doc_a = ClinicDoctor(
            clinic_id=clinic_main.id,
            doctor_account_id=acct_a.id,
            full_name="Dr. Meera Nair",
            specialization="Cardiology",
            phone=acct_a.phone,
            avg_consultation_minutes=30,
            status="active",
            portal_link_status="accepted",
        )
        doc_b = ClinicDoctor(
            clinic_id=clinic_main.id,
            doctor_account_id=acct_b.id,
            full_name="Dr. Arjun Rao",
            specialization="Orthopedics",
            phone=acct_b.phone,
            avg_consultation_minutes=30,
            status="active",
            portal_link_status="accepted",
        )
        doc_a_pending = ClinicDoctor(
            clinic_id=clinic_pending.id,
            doctor_account_id=acct_a.id,
            full_name="Dr. Meera Nair",
            specialization="Cardiology",
            phone=acct_a.phone,
            avg_consultation_minutes=30,
            status="active",
            portal_link_status="pending_acceptance",
        )
        db.add_all([doc_a, doc_b, doc_a_pending])
        db.flush()

        # Add a 1-hour slot (capacity = 2 with avg 30 mins) on every weekday for doc_a and doc_b
        doc_a_slots: dict[str, str] = {}
        doc_b_slots: dict[str, str] = {}
        for idx, dow in enumerate(VALID_DAYS):
            sa = ClinicDoctorSlot(
                doctor_id=doc_a.id,
                branch_id=None,
                day_of_week=dow,
                start_time="10:00",
                end_time="11:00",
                label="Morning OPD",
                display_order=idx,
            )
            sb = ClinicDoctorSlot(
                doctor_id=doc_b.id,
                branch_id=None,
                day_of_week=dow,
                start_time="10:00",
                end_time="11:00",
                label="Morning OPD",
                display_order=idx,
            )
            sp = ClinicDoctorSlot(
                doctor_id=doc_a_pending.id,
                branch_id=None,
                day_of_week=dow,
                start_time="10:00",
                end_time="11:00",
                label="Morning OPD",
                display_order=idx,
            )
            db.add_all([sa, sb, sp])
            db.flush()
            doc_a_slots[dow] = str(sa.id)
            doc_b_slots[dow] = str(sb.id)

        db.commit()
        return {
            "clinic_id": str(clinic_main.id),
            "doc_a_phone": acct_a.phone,
            "doc_b_phone": acct_b.phone,
            "doc_a_id": str(doc_a.id),
            "doc_b_id": str(doc_b.id),
            "doc_a_pending_id": str(doc_a_pending.id),
            "doc_a_slots": doc_a_slots,
            "doc_b_slots": doc_b_slots,
        }
    finally:
        db.close()


def test_doctor_portal_availability_horizon_and_manual_booking_rules(monkeypatch):
    from app.services import clinic_queue_service
    notification_batches = []
    monkeypatch.setattr(clinic_queue_service, "enqueue_template_notifications", notification_batches.append)
    seed = _seed_individual_clinic_with_doctors()
    today = today_ist()
    d_plus_7 = today + timedelta(days=7)
    d_plus_10 = today + timedelta(days=10)
    d_plus_90 = today + timedelta(days=90)
    d_plus_91 = today + timedelta(days=91)
    d_yesterday = today - timedelta(days=1)

    # Mark d_plus_10 as full-day leave for Doctor A
    db = SessionLocal()
    try:
        db.add(
            ClinicDoctorUnavailability(
                doctor_id=seed["doc_a_id"],
                branch_id=None,
                unavailable_date=d_plus_10,
                is_full_day=True,
                reason="Cardiology conference",
            )
        )
        db.commit()
    finally:
        db.close()

    client = TestClient(app)

    # 1. Unauthenticated requests rejected
    assert client.get(f"/api/doctor-portal/queue/availability?clinicDoctorId={seed['doc_a_id']}").status_code == 401
    assert client.get(f"/api/doctor-portal/queue/patient-lookup?phone={TEST_PATIENT_PHONE_PREFIX}0001").status_code == 401
    assert (
        client.post(
            "/api/doctor-portal/queue/tokens",
            json={
                "clinicDoctorId": seed["doc_a_id"],
                "bookingDate": d_plus_7.isoformat(),
                "slotId": seed["doc_a_slots"][VALID_DAYS[d_plus_7.weekday()]],
                "bookingSource": "phone",
                "patientName": "Unauth Patient",
                "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
            },
        ).status_code
        == 401
    )

    csrf_a = _login_doctor(client, seed["doc_a_phone"])
    headers_a = {"X-CSRF-Token": csrf_a}

    # 2. Doctor A gets 90-day availability calendar
    avail_res = client.get(
        f"/api/doctor-portal/queue/availability?clinicDoctorId={seed['doc_a_id']}&days=90"
    )
    assert avail_res.status_code == 200, avail_res.text
    avail_body = avail_res.json()
    assert avail_body["bookingWindow"]["minDate"] == today.isoformat()
    assert avail_body["bookingWindow"]["maxDate"] == d_plus_90.isoformat()
    assert avail_body["bookingWindow"]["maxAdvanceDays"] == 90
    assert len(avail_body["days"]) == 91
    days_by_iso = {d["date"]: d for d in avail_body["days"]}
    assert days_by_iso[d_plus_7.isoformat()]["status"] == "available"
    assert days_by_iso[d_plus_10.isoformat()]["status"] == "leave"
    assert days_by_iso[d_plus_10.isoformat()]["unavailabilityReason"] == "Cardiology conference"
    assert days_by_iso[d_plus_90.isoformat()]["status"] == "available"

    # 3. Doctor A CANNOT fetch availability or book for Doctor B or pending clinic link
    assert (
        client.get(
            f"/api/doctor-portal/queue/availability?clinicDoctorId={seed['doc_b_id']}"
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/doctor-portal/queue/tokens",
            headers=headers_a,
            json={
                "clinicDoctorId": seed["doc_b_id"],
                "bookingDate": d_plus_7.isoformat(),
                "slotId": seed["doc_b_slots"][VALID_DAYS[d_plus_7.weekday()]],
                "bookingSource": "phone",
                "patientName": "Wrong Doctor",
                "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0099",
            },
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/doctor-portal/queue/tokens",
            headers=headers_a,
            json={
                "clinicDoctorId": seed["doc_a_pending_id"],
                "bookingDate": d_plus_7.isoformat(),
                "slotId": seed["doc_a_slots"][VALID_DAYS[d_plus_7.weekday()]],
                "bookingSource": "phone",
                "patientName": "Pending Clinic",
                "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0098",
            },
        ).status_code
        == 404
    )

    # 4. 90-day horizon enforcement (d+91 rejected, yesterday rejected, d+90 accepted)
    past_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_yesterday.isoformat(),
            "slotId": seed["doc_a_slots"][VALID_DAYS[d_yesterday.weekday()]],
            "bookingSource": "phone",
            "patientName": "Past Date",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
        },
    )
    assert past_res.status_code == 400
    assert past_res.json()["code"] == "PAST_BOOKING_DATE"

    over_horizon_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_91.isoformat(),
            "slotId": seed["doc_a_slots"][VALID_DAYS[d_plus_91.weekday()]],
            "bookingSource": "phone",
            "patientName": "Too Far Ahead",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
        },
    )
    assert over_horizon_res.status_code == 400
    assert over_horizon_res.json()["code"] == "BOOKING_HORIZON_EXCEEDED"

    # Boundary: exactly +90 days succeeds and starts in "booked" even if markArrived=True
    slot_90 = seed["doc_a_slots"][VALID_DAYS[d_plus_90.weekday()]]
    res_90 = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_90.isoformat(),
            "slotId": slot_90,
            "bookingSource": "phone",
            "patientName": "Kavita Deshmukh",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
            "patientEmail": "kavita@example.com",
            "patientAge": 45,
            "patientGender": "Female",
            "notes": "3-month cardiology follow-up",
            "markArrived": True,
        },
    )
    assert res_90.status_code == 201, res_90.text
    tok_90 = res_90.json()["token"]
    assert tok_90["bookingDate"] == d_plus_90.isoformat()
    assert tok_90["status"] == "booked"
    assert tok_90["patientEmail"] == "kavita@example.com"
    assert len(notification_batches) == 1
    assert {job["template_key"] for job in notification_batches[0]} == {
        "appointment_booked_patient", "appointment_booked_clinic",
    }
    assert notification_batches[0][0]["to_email"] == "kavita@example.com"
    assert notification_batches[0][0]["variables"]["booking_date"] == d_plus_90.isoformat()
    with SessionLocal() as db:
        assert db.query(InAppNotification).filter(InAppNotification.clinic_id == seed["clinic_id"]).count() >= 1

    # 5. Duplicate phone in same slot rejected
    dup_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_90.isoformat(),
            "slotId": slot_90,
            "bookingSource": "phone",
            "patientName": "Kavita Deshmukh",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0001",
        },
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "DUPLICATE_BOOKING"

    # 6. Capacity & overbook override enforcement (slot capacity = 2)
    res_2 = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_90.isoformat(),
            "slotId": slot_90,
            "bookingSource": "walk_in",
            "patientName": "Rohan Verma",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0002",
        },
    )
    assert res_2.status_code == 201, res_2.text

    res_full = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_90.isoformat(),
            "slotId": slot_90,
            "bookingSource": "phone",
            "patientName": "Sunita Joshi",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0003",
            "confirmOverbook": False,
        },
    )
    assert res_full.status_code == 409
    assert res_full.json()["code"] == "SLOT_CAPACITY_REACHED"
    assert res_full.json()["requiresOverbookConfirm"] is True

    res_override = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers_a,
        json={
            "clinicDoctorId": seed["doc_a_id"],
            "bookingDate": d_plus_90.isoformat(),
            "slotId": slot_90,
            "bookingSource": "phone",
            "patientName": "Sunita Joshi",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0003",
            "confirmOverbook": True,
            "overbookReason": "Urgent post-op follow-up",
        },
    )
    assert res_override.status_code == 201, res_override.text
    assert res_override.json()["token"]["isOverbooked"] is True
    assert res_override.json()["token"]["overbookReason"] == "Urgent post-op follow-up"

    # 7. Doctor-scoped patient lookup: Doctor A sees Kavita; Doctor B does NOT see Kavita
    lookup_a = client.get(
        "/api/doctor-portal/queue/patient-lookup",
        params={"phone": f"{TEST_PATIENT_PHONE_PREFIX}0001", "clinicDoctorId": seed["doc_a_id"]},
    )
    assert lookup_a.status_code == 200, lookup_a.text
    assert lookup_a.json()["found"] is True
    assert lookup_a.json()["patient"]["fullName"] == "Kavita Deshmukh"
    assert lookup_a.json()["patient"]["email"] == "kavita@example.com"
    assert lookup_a.json()["patient"]["age"] == 45
    assert lookup_a.json()["patient"]["gender"] == "Female"

    # Doctor Patients list also exposes patientEmail for follow-up prefill
    patients_res = client.get("/api/doctor-portal/patients")
    assert patients_res.status_code == 200, patients_res.text
    kavita_row = next(
        (p for p in patients_res.json()["patients"] if p["patientPhone"] == f"{TEST_PATIENT_PHONE_PREFIX}0001"),
        None,
    )
    assert kavita_row is not None
    assert kavita_row["patientEmail"] == "kavita@example.com"

    # Sign in as Doctor B in a separate TestClient: lookup for Doctor A's patient must return found=False
    client_b = TestClient(app)
    _login_doctor(client_b, seed["doc_b_phone"])
    lookup_b = client_b.get(
        "/api/doctor-portal/queue/patient-lookup",
        params={"phone": f"{TEST_PATIENT_PHONE_PREFIX}0001", "clinicDoctorId": seed["doc_b_id"]},
    )
    assert lookup_b.status_code == 200, lookup_b.text
    assert lookup_b.json()["found"] is False
    assert lookup_b.json()["patient"] is None


def test_doctor_portal_booking_enforces_active_doctor_and_branch_mapping():
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_CLINIC_PHONE_PREFIX}0010",
            email="docbook-group@test.digiq.in",
            clinic_name="Metro Multi-Specialty Group",
            slug="metro-group-docbook",
            clinic_type="group",
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Indiranagar",
            status="active",
        )
        db.add(clinic)
        db.flush()

        branch_active = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Indiranagar Branch",
            branch_code="IND",
            country="India",
            city="Bengaluru",
            state="Karnataka",
            pincode="560038",
            address_line_1="100ft Rd",
            is_primary=True,
            status="active",
        )
        branch_inactive_map = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Whitefield Branch",
            branch_code="WHT",
            country="India",
            city="Bengaluru",
            state="Karnataka",
            pincode="560066",
            address_line_1="ITPL Rd",
            is_primary=False,
            status="active",
        )
        branch_unmapped = ClinicBranch(
            clinic_id=clinic.id,
            branch_name="Jayanagar Branch",
            branch_code="JAY",
            country="India",
            city="Bengaluru",
            state="Karnataka",
            pincode="560011",
            address_line_1="4th Block",
            is_primary=False,
            status="active",
        )
        db.add_all([branch_active, branch_inactive_map, branch_unmapped])
        db.flush()

        acct = DoctorAccount(
            phone=f"{TEST_DOC_PHONE_PREFIX}0010",
            full_name="Dr. Vikram Shetty",
            email="vikram@test.digiq.in",
            password_hash=hash_password(STRONG_PW),
            status="active",
        )
        db.add(acct)
        db.flush()

        doc = ClinicDoctor(
            clinic_id=clinic.id,
            doctor_account_id=acct.id,
            full_name="Dr. Vikram Shetty",
            specialization="General Medicine",
            phone=acct.phone,
            avg_consultation_minutes=15,
            status="active",
            portal_link_status="accepted",
        )
        db.add(doc)
        db.flush()

        db.add_all(
            [
                ClinicDoctorBranchMapping(
                    doctor_id=doc.id,
                    branch_id=branch_active.id,
                    status="active",
                ),
                ClinicDoctorBranchMapping(
                    doctor_id=doc.id,
                    branch_id=branch_inactive_map.id,
                    status="inactive",
                ),
            ]
        )
        db.flush()

        target_date = today_ist() + timedelta(days=5)
        target_dow = VALID_DAYS[target_date.weekday()]
        slot_active = ClinicDoctorSlot(
            doctor_id=doc.id,
            branch_id=branch_active.id,
            day_of_week=target_dow,
            start_time="09:00",
            end_time="10:00",
            label="Morning OPD",
            display_order=0,
        )
        slot_inactive_branch = ClinicDoctorSlot(
            doctor_id=doc.id,
            branch_id=branch_inactive_map.id,
            day_of_week=target_dow,
            start_time="11:00",
            end_time="12:00",
            label="Late Morning",
            display_order=1,
        )
        db.add_all([slot_active, slot_inactive_branch])
        db.commit()

        doc_id = str(doc.id)
        active_branch_id = str(branch_active.id)
        inactive_branch_id = str(branch_inactive_map.id)
        unmapped_branch_id = str(branch_unmapped.id)
        active_slot_id = str(slot_active.id)
        inactive_slot_id = str(slot_inactive_branch.id)
        doc_phone = acct.phone
    finally:
        db.close()

    client = TestClient(app)
    csrf = _login_doctor(client, doc_phone)
    headers = {"X-CSRF-Token": csrf}

    # Active branch succeeds
    ok_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers,
        json={
            "clinicDoctorId": doc_id,
            "branchId": active_branch_id,
            "bookingDate": target_date.isoformat(),
            "slotId": active_slot_id,
            "bookingSource": "phone",
            "patientName": "Ananya Iyer",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0010",
        },
    )
    assert ok_res.status_code == 201, ok_res.text

    # Inactive branch mapping rejected with 403
    inactive_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers,
        json={
            "clinicDoctorId": doc_id,
            "branchId": inactive_branch_id,
            "bookingDate": target_date.isoformat(),
            "slotId": inactive_slot_id,
            "bookingSource": "phone",
            "patientName": "Ananya Iyer",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0011",
        },
    )
    assert inactive_res.status_code == 403
    assert inactive_res.json()["code"] == "BRANCH_MAPPING_INACTIVE"

    # Unmapped branch rejected with 400
    unmapped_res = client.get(
        f"/api/doctor-portal/queue/availability?clinicDoctorId={doc_id}&branchId={unmapped_branch_id}"
    )
    assert unmapped_res.status_code == 400
    assert unmapped_res.json()["code"] == "BRANCH_NOT_MAPPED"

    # Deactivating doctor profile blocks further bookings
    db = SessionLocal()
    try:
        db_doc = db.get(ClinicDoctor, doc_id)
        assert db_doc is not None
        db_doc.status = "inactive"
        db.commit()
    finally:
        db.close()

    doc_inactive_res = client.post(
        "/api/doctor-portal/queue/tokens",
        headers=headers,
        json={
            "clinicDoctorId": doc_id,
            "branchId": active_branch_id,
            "bookingDate": target_date.isoformat(),
            "slotId": active_slot_id,
            "bookingSource": "phone",
            "patientName": "Inactive Doctor Test",
            "patientPhone": f"{TEST_PATIENT_PHONE_PREFIX}0012",
        },
    )
    assert doc_inactive_res.status_code == 403
    assert doc_inactive_res.json()["code"] == "DOCTOR_INACTIVE"
