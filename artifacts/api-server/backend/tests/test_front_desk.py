"""
End-to-end backend tests for per-clinic Front Desk module:
- Clinic Admin & branch-scoped Front Desk CRUD (create, edit, list, deactivate/reactivate, reset password)
- Username normalization and global uniqueness enforcement
- Front Desk username/password auth, lockout, CSRF enforcement, and logout
- Immediate session revocation on deactivation and password reset
- Assigned-doctor authorization boundaries across all live queue endpoints
"""

import sys
from datetime import datetime, timedelta, timezone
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
    ClinicOpdRoom,
    ClinicRegistration,
    FrontDeskUser,
)
from app.routers import clinic_portal as portal_router  # noqa: E402
from app.services import clinic_queue_service, messaging_service  # noqa: E402
from app.security import (  # noqa: E402
    clinic_login_rate_limiter as security_clinic_login_rate_limiter,
    front_desk_login_rate_limiter,
    hash_password,
)

TEST_PHONE_PREFIX = "+9199993"
TEST_USERNAME_PREFIX = "fd_test_"
STRONG_PW = "FrontDesk#2026!"
NEW_PW = "NewDeskPass#2027!"
IST = timezone(timedelta(hours=5, minutes=30))
VALID_DAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def _today_ist():
    return datetime.now(IST).date()


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(FrontDeskUser).where(
                FrontDeskUser.username.like(f"{TEST_USERNAME_PREFIX}%")
            )
        )
        db.execute(
            delete(ClinicRegistration).where(
                ClinicRegistration.phone.like(f"{TEST_PHONE_PREFIX}%")
            )
        )
        db.commit()
    finally:
        db.close()


@pytest.fixture(autouse=True)
def clean_state(monkeypatch):
    monkeypatch.setattr(
        messaging_service,
        "send_template_sms",
        lambda *args, **kwargs: {"sent": False, "skipped": True, "reason": "test_isolated"},
    )
    monkeypatch.setattr(
        messaging_service,
        "send_template_email",
        lambda *args, **kwargs: {"sent": False, "skipped": True, "reason": "test_isolated"},
    )
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda *args, **kwargs: None,
    )
    portal_router.clinic_login_rate_limiter.reset()
    security_clinic_login_rate_limiter.reset()
    front_desk_login_rate_limiter.reset()
    _cleanup()
    yield
    _cleanup()
    portal_router.clinic_login_rate_limiter.reset()
    security_clinic_login_rate_limiter.reset()
    front_desk_login_rate_limiter.reset()


def _seed_clinic_with_doctors(*, clinic_type: str = "individual"):
    db = SessionLocal()
    try:
        clinic = ClinicRegistration(
            phone=f"{TEST_PHONE_PREFIX}00001",
            email="fd-clinic-test@example.com",
            clinic_name="Front Desk Test Clinic",
            slug="front-desk-test-clinic",
            clinic_type=clinic_type,
            password_hash=hash_password(STRONG_PW),
            pincode="560001",
            country="India",
            state="Karnataka",
            city="Bengaluru",
            address_line_1="100 Test Road",
            early_queue_start_buffer_minutes=120,
        )
        db.add(clinic)
        db.flush()

        today = _today_ist()
        today_dow = VALID_DAYS[today.weekday()]
        tomorrow = today + timedelta(days=1)
        tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

        branch_a = None
        branch_b = None
        if clinic_type == "group":
            branch_a = ClinicBranch(
                clinic_id=clinic.id,
                branch_name="North Branch",
                branch_code="NORTH",
                login_id="FD-NORTH-01",
                password_hash=hash_password(STRONG_PW),
                login_enabled=True,
                pincode="560001",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="North St",
                is_primary=True,
                status="active",
            )
            branch_b = ClinicBranch(
                clinic_id=clinic.id,
                branch_name="South Branch",
                branch_code="SOUTH",
                login_id="FD-SOUTH-01",
                password_hash=hash_password(STRONG_PW),
                login_enabled=True,
                pincode="560002",
                country="India",
                state="Karnataka",
                city="Bengaluru",
                address_line_1="South St",
                is_primary=False,
                status="active",
            )
            db.add_all([branch_a, branch_b])
            db.flush()

        room_1 = ClinicOpdRoom(
            clinic_id=clinic.id,
            branch_id=branch_a.id if branch_a else None,
            room_name="Room 101",
            room_code="R101",
            status="active",
        )
        room_2 = ClinicOpdRoom(
            clinic_id=clinic.id,
            branch_id=branch_a.id if branch_a else None,
            room_name="Room 102",
            room_code="R102",
            status="active",
        )
        db.add_all([room_1, room_2])
        db.flush()

        doc_a = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=branch_a.id if branch_a else None,
            salutation="Dr.",
            full_name="Asha Rao",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        doc_b = ClinicDoctor(
            clinic_id=clinic.id,
            branch_id=branch_b.id if branch_b else None,
            salutation="Dr.",
            full_name="Vikram Mehta",
            specialization="Cardiology",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add_all([doc_a, doc_b])
        db.flush()

        if branch_a and branch_b:
            db.add_all(
                [
                    ClinicDoctorBranchMapping(
                        doctor_id=doc_a.id,
                        branch_id=branch_a.id,
                        status="active",
                    ),
                    ClinicDoctorBranchMapping(
                        doctor_id=doc_b.id,
                        branch_id=branch_b.id,
                        status="active",
                    ),
                ]
            )
            db.flush()

        slot_a_today = ClinicDoctorSlot(
            doctor_id=doc_a.id,
            branch_id=branch_a.id if branch_a else None,
            room_id=room_1.id,
            day_of_week=today_dow,
            start_time="00:05",
            end_time="23:55",
            label="Full Day OPD",
            display_order=0,
            online_booking_enabled=True,
        )
        slot_a_tomorrow = ClinicDoctorSlot(
            doctor_id=doc_a.id,
            branch_id=branch_a.id if branch_a else None,
            room_id=room_1.id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="13:00",
            label="Morning OPD",
            display_order=1,
            online_booking_enabled=True,
        )
        slot_b_today = ClinicDoctorSlot(
            doctor_id=doc_b.id,
            branch_id=branch_b.id if branch_b else None,
            room_id=None,
            day_of_week=today_dow,
            start_time="00:05",
            end_time="23:55",
            label="Cardio OPD",
            display_order=0,
            online_booking_enabled=True,
        )
        db.add_all([slot_a_today, slot_a_tomorrow, slot_b_today])
        db.commit()

        return {
            "clinic_id": str(clinic.id),
            "clinic_phone": clinic.phone,
            "branch_a_id": str(branch_a.id) if branch_a else None,
            "branch_b_id": str(branch_b.id) if branch_b else None,
            "doc_a_id": str(doc_a.id),
            "doc_b_id": str(doc_b.id),
            "room_1_id": str(room_1.id),
            "room_2_id": str(room_2.id),
            "slot_a_today_id": str(slot_a_today.id),
            "slot_a_tomorrow_id": str(slot_a_tomorrow.id),
            "slot_b_today_id": str(slot_b_today.id),
            "today": today.isoformat(),
            "tomorrow": tomorrow.isoformat(),
        }
    finally:
        db.close()


def _clinic_login(client: TestClient, identifier: str, password: str = STRONG_PW) -> str:
    res = client.post(
        "/api/clinic-auth/login",
        json={"identifier": identifier, "password": password, "rememberMe": False},
    )
    assert res.status_code == 200, res.text
    return res.json()["csrfToken"]


def _front_desk_login(client: TestClient, username: str, password: str = STRONG_PW) -> dict:
    res = client.post(
        "/api/frontdesk-auth/login",
        json={"username": username, "password": password, "rememberMe": False},
    )
    return {"status": res.status_code, "body": res.json()}


def test_clinic_front_desk_crud_and_session_revocation():
    data = _seed_clinic_with_doctors(clinic_type="individual")
    clinic_client = TestClient(app)
    csrf = _clinic_login(clinic_client, data["clinic_phone"])
    headers = {"X-CSRF-Token": csrf}

    # Create Front Desk account assigned only to doc_a
    create_res = clinic_client.post(
        "/api/clinic-portal/front-desk",
        headers=headers,
        json={
            "displayName": "Reception Desk 1",
            "username": f"{TEST_USERNAME_PREFIX}desk1",
            "password": STRONG_PW,
            "doctorIds": [data["doc_a_id"]],
            "status": "active",
        },
    )
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()["user"]
    assert created["username"] == f"{TEST_USERNAME_PREFIX}desk1"
    assert created["assignedDoctorIds"] == [data["doc_a_id"]]
    user_id = created["id"]

    # Duplicate username rejected (case-insensitive)
    dup_res = clinic_client.post(
        "/api/clinic-portal/front-desk",
        headers=headers,
        json={
            "displayName": "Duplicate Desk",
            "username": f"{TEST_USERNAME_PREFIX.upper()}DESK1",
            "password": STRONG_PW,
            "doctorIds": [data["doc_a_id"]],
        },
    )
    assert dup_res.status_code == 409
    assert dup_res.json()["code"] == "USERNAME_TAKEN"

    # List returns created account and shareable loginUrl
    list_res = clinic_client.get("/api/clinic-portal/front-desk")
    assert list_res.status_code == 200
    assert list_res.json()["loginPath"] == "/frontdesk-login"
    assert list_res.json()["loginUrl"].endswith("/frontdesk-login")
    assert len(list_res.json()["users"]) == 1

    # Front Desk login succeeds and /me returns only doc_a
    fd_client = TestClient(app)
    login = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}desk1", STRONG_PW)
    assert login["status"] == 200
    fd_csrf = login["body"]["csrfToken"]

    me_res = fd_client.get("/api/frontdesk-auth/me")
    assert me_res.status_code == 200
    me_body = me_res.json()
    assert [d["id"] for d in me_body["doctors"]] == [data["doc_a_id"]]

    # Deactivating account immediately revokes active Front Desk session
    deact_res = clinic_client.patch(
        f"/api/clinic-portal/front-desk/{user_id}",
        headers=headers,
        json={"status": "inactive"},
    )
    assert deact_res.status_code == 200
    assert deact_res.json()["revokedSessionsCount"] == 1

    assert fd_client.get("/api/frontdesk-auth/me").status_code == 401
    blocked_login = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}desk1", STRONG_PW)
    assert blocked_login["status"] == 403
    assert blocked_login["body"]["code"] == "ACCOUNT_INACTIVE"

    # Reactivate and sign in again
    react_res = clinic_client.patch(
        f"/api/clinic-portal/front-desk/{user_id}",
        headers=headers,
        json={"status": "active", "displayName": "Updated Desk 1"},
    )
    assert react_res.status_code == 200
    assert react_res.json()["user"]["displayName"] == "Updated Desk 1"

    relogin = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}desk1", STRONG_PW)
    assert relogin["status"] == 200

    # Resetting password immediately revokes active Front Desk session
    reset_res = clinic_client.post(
        f"/api/clinic-portal/front-desk/{user_id}/reset-password",
        headers=headers,
        json={"password": NEW_PW},
    )
    assert reset_res.status_code == 200
    assert reset_res.json()["revokedSessionsCount"] == 1

    assert fd_client.get("/api/frontdesk-auth/me").status_code == 401
    # Old password fails, new password works
    assert _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}desk1", STRONG_PW)["status"] == 401
    new_login = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}desk1", NEW_PW)
    assert new_login["status"] == 200

    # Logout requires CSRF and revokes session
    assert fd_client.post("/api/frontdesk-auth/logout").status_code == 403
    logout_res = fd_client.post(
        "/api/frontdesk-auth/logout",
        headers={"X-CSRF-Token": new_login["body"]["csrfToken"]},
    )
    assert logout_res.status_code == 200
    assert fd_client.get("/api/frontdesk-auth/me").status_code == 401


def test_front_desk_queue_authorization_boundaries_and_operations():
    data = _seed_clinic_with_doctors(clinic_type="individual")
    clinic_client = TestClient(app)
    clinic_csrf = _clinic_login(clinic_client, data["clinic_phone"])
    clinic_headers = {"X-CSRF-Token": clinic_csrf}

    # Clinic creates a token for doc_b (unassigned to Front Desk)
    doc_b_tok_res = clinic_client.post(
        "/api/clinic-portal/queue/tokens",
        headers=clinic_headers,
        json={
            "doctorId": data["doc_b_id"],
            "bookingDate": data["today"],
            "slotId": data["slot_b_today_id"],
            "bookingSource": "walk_in",
            "patientName": "Unassigned Patient",
            "patientPhone": "+919876500001",
            "markArrived": True,
        },
    )
    assert doc_b_tok_res.status_code == 201, doc_b_tok_res.text
    doc_b_booking_id = doc_b_tok_res.json()["token"]["id"]

    # Create Front Desk user assigned ONLY to doc_a
    create_res = clinic_client.post(
        "/api/clinic-portal/front-desk",
        headers=clinic_headers,
        json={
            "displayName": "Dr Asha Desk",
            "username": f"{TEST_USERNAME_PREFIX}asha",
            "password": STRONG_PW,
            "doctorIds": [data["doc_a_id"]],
        },
    )
    assert create_res.status_code == 201

    fd_client = TestClient(app)
    fd_login = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}asha", STRONG_PW)
    assert fd_login["status"] == 200
    fd_headers = {"X-CSRF-Token": fd_login["body"]["csrfToken"]}

    # 1. Active OPDs returns ONLY doc_a
    opds_res = fd_client.get(f"/api/frontdesk-portal/queue/active-opds?date={data['today']}")
    assert opds_res.status_code == 200
    opd_doctor_ids = {item["doctorId"] for item in opds_res.json()["opds"]}
    assert opd_doctor_ids == {data["doc_a_id"]}

    # 2. Slot queue: allowed for doc_a, 403 for doc_b
    assert (
        fd_client.get(
            f"/api/frontdesk-portal/queue/slot?doctorId={data['doc_a_id']}&date={data['today']}&slotId={data['slot_a_today_id']}"
        ).status_code
        == 200
    )
    unassigned_slot = fd_client.get(
        f"/api/frontdesk-portal/queue/slot?doctorId={data['doc_b_id']}&date={data['today']}&slotId={data['slot_b_today_id']}"
    )
    assert unassigned_slot.status_code == 403
    assert unassigned_slot.json()["code"] == "DOCTOR_NOT_ASSIGNED"

    # 3. Manual token creation: allowed for doc_a, 403 for doc_b
    tok_res = fd_client.post(
        "/api/frontdesk-portal/queue/tokens",
        headers=fd_headers,
        json={
            "doctorId": data["doc_a_id"],
            "bookingDate": data["today"],
            "slotId": data["slot_a_today_id"],
            "bookingSource": "walk_in",
            "patientName": "Assigned Patient",
            "patientPhone": "+919876500002",
            "markArrived": False,
        },
    )
    assert tok_res.status_code == 201, tok_res.text
    doc_a_booking_id = tok_res.json()["token"]["id"]

    assert (
        fd_client.post(
            "/api/frontdesk-portal/queue/tokens",
            headers=fd_headers,
            json={
                "doctorId": data["doc_b_id"],
                "bookingDate": data["today"],
                "slotId": data["slot_b_today_id"],
                "bookingSource": "walk_in",
                "patientName": "Blocked Patient",
                "patientPhone": "+919876500003",
            },
        ).status_code
        == 403
    )

    # 4. Patient phone lookup works
    lookup_res = fd_client.get("/api/frontdesk-portal/queue/patient-lookup?phone=9876500002")
    assert lookup_res.status_code == 200
    assert lookup_res.json()["found"] is True

    # 5. Session start / room switch / online booking toggle: allowed for doc_a, 403 for doc_b
    start_res = fd_client.post(
        "/api/frontdesk-portal/queue/session/status",
        headers=fd_headers,
        json={
            "doctorId": data["doc_a_id"],
            "bookingDate": data["today"],
            "slotId": data["slot_a_today_id"],
            "action": "start",
        },
    )
    assert start_res.status_code == 200, start_res.text

    assert (
        fd_client.post(
            "/api/frontdesk-portal/queue/session/status",
            headers=fd_headers,
            json={
                "doctorId": data["doc_b_id"],
                "bookingDate": data["today"],
                "slotId": data["slot_b_today_id"],
                "action": "start",
            },
        ).status_code
        == 403
    )

    room_res = fd_client.post(
        "/api/frontdesk-portal/queue/session/room",
        headers=fd_headers,
        json={
            "doctorId": data["doc_a_id"],
            "bookingDate": data["today"],
            "slotId": data["slot_a_today_id"],
            "roomId": data["room_2_id"],
            "notifyWaitingPatients": False,
        },
    )
    assert room_res.status_code == 200, room_res.text
    assert room_res.json()["session"]["roomId"] == data["room_2_id"]

    assert (
        fd_client.post(
            "/api/frontdesk-portal/queue/session/room",
            headers=fd_headers,
            json={
                "doctorId": data["doc_b_id"],
                "bookingDate": data["today"],
                "slotId": data["slot_b_today_id"],
                "roomId": data["room_2_id"],
            },
        ).status_code
        == 403
    )

    ob_res = fd_client.post(
        "/api/frontdesk-portal/queue/session/online-booking",
        headers=fd_headers,
        json={
            "doctorId": data["doc_a_id"],
            "bookingDate": data["today"],
            "slotId": data["slot_a_today_id"],
            "enabled": False,
            "reason": "Walk-ins only",
        },
    )
    assert ob_res.status_code == 200, ob_res.text
    assert ob_res.json()["session"]["onlineBookingEnabled"] is False

    assert (
        fd_client.post(
            "/api/frontdesk-portal/queue/session/online-booking",
            headers=fd_headers,
            json={
                "doctorId": data["doc_b_id"],
                "bookingDate": data["today"],
                "slotId": data["slot_b_today_id"],
                "enabled": False,
            },
        ).status_code
        == 403
    )

    # 6. Token actions & reschedule: allowed for doc_a token, 403 for doc_b token
    arrived_res = fd_client.post(
        f"/api/frontdesk-portal/queue/tokens/{doc_a_booking_id}/action",
        headers=fd_headers,
        json={"action": "arrived"},
    )
    assert arrived_res.status_code == 200, arrived_res.text
    assert arrived_res.json()["token"]["status"] == "checked_in"

    assert (
        fd_client.post(
            f"/api/frontdesk-portal/queue/tokens/{doc_b_booking_id}/action",
            headers=fd_headers,
            json={"action": "start_consultation"},
        ).status_code
        == 403
    )

    reschedule_res = fd_client.post(
        f"/api/frontdesk-portal/queue/tokens/{doc_a_booking_id}/reschedule",
        headers=fd_headers,
        json={
            "bookingDate": data["tomorrow"],
            "slotId": data["slot_a_tomorrow_id"],
            "reason": "Patient requested next day",
        },
    )
    assert reschedule_res.status_code == 200, reschedule_res.text

    assert (
        fd_client.post(
            f"/api/frontdesk-portal/queue/tokens/{doc_b_booking_id}/reschedule",
            headers=fd_headers,
            json={
                "bookingDate": data["tomorrow"],
                "slotId": data["slot_a_tomorrow_id"],
            },
        ).status_code
        == 403
    )


def test_branch_scoped_clinic_admin_front_desk_isolation():
    data = _seed_clinic_with_doctors(clinic_type="group")
    north_client = TestClient(app)
    north_csrf = _clinic_login(north_client, "FD-NORTH-01", STRONG_PW)
    north_headers = {"X-CSRF-Token": north_csrf}

    # North branch admin cannot assign South branch doctor (doc_b)
    bad_res = north_client.post(
        "/api/clinic-portal/front-desk",
        headers=north_headers,
        json={
            "displayName": "North Desk Bad",
            "username": f"{TEST_USERNAME_PREFIX}north_bad",
            "password": STRONG_PW,
            "doctorIds": [data["doc_b_id"]],
        },
    )
    assert bad_res.status_code == 400
    assert bad_res.json()["code"] == "DOCTOR_NOT_IN_BRANCH"

    # North branch admin can assign North branch doctor (doc_a)
    ok_res = north_client.post(
        "/api/clinic-portal/front-desk",
        headers=north_headers,
        json={
            "displayName": "North Desk Good",
            "username": f"{TEST_USERNAME_PREFIX}north_ok",
            "password": STRONG_PW,
            "doctorIds": [data["doc_a_id"]],
        },
    )
    assert ok_res.status_code == 201, ok_res.text
    assert ok_res.json()["user"]["branchId"] == data["branch_a_id"]

    # South branch admin cannot see or edit North branch's Front Desk user
    south_client = TestClient(app)
    south_csrf = _clinic_login(south_client, "FD-SOUTH-01", STRONG_PW)
    south_headers = {"X-CSRF-Token": south_csrf}

    south_list = south_client.get("/api/clinic-portal/front-desk")
    assert south_list.status_code == 200
    assert south_list.json()["users"] == []

    north_user_id = ok_res.json()["user"]["id"]
    south_edit = south_client.patch(
        f"/api/clinic-portal/front-desk/{north_user_id}",
        headers=south_headers,
        json={"status": "inactive"},
    )
    assert south_edit.status_code == 403


def test_front_desk_login_lockout_and_admin_reset_unlock():
    data = _seed_clinic_with_doctors(clinic_type="individual")
    clinic_client = TestClient(app)
    csrf = _clinic_login(clinic_client, data["clinic_phone"])
    headers = {"X-CSRF-Token": csrf}

    create_res = clinic_client.post(
        "/api/clinic-portal/front-desk",
        headers=headers,
        json={
            "displayName": "Lockout Desk",
            "username": f"{TEST_USERNAME_PREFIX}lockout",
            "password": STRONG_PW,
            "doctorIds": [data["doc_a_id"]],
        },
    )
    assert create_res.status_code == 201
    user_id = create_res.json()["user"]["id"]

    fd_client = TestClient(app)
    for _ in range(4):
        res = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}lockout", "WrongPass#123!")
        assert res["status"] == 401
    fifth = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}lockout", "WrongPass#123!")
    assert fifth["status"] == 423
    assert fifth["body"]["code"] == "ACCOUNT_LOCKED"

    # Even correct password is blocked while locked
    blocked = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}lockout", STRONG_PW)
    assert blocked["status"] == 423

    # Admin password reset unlocks the account
    reset_res = clinic_client.post(
        f"/api/clinic-portal/front-desk/{user_id}/reset-password",
        headers=headers,
        json={"password": NEW_PW},
    )
    assert reset_res.status_code == 200
    front_desk_login_rate_limiter.reset()
    unlocked = _front_desk_login(fd_client, f"{TEST_USERNAME_PREFIX}lockout", NEW_PW)
    assert unlocked["status"] == 200
