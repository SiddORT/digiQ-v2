"""
End-to-end backend tests for Public Plans (/api/plans/public) and
Website Enquiries (/api/public/enquiries & /api/enquiries).
"""

import csv
import io
import secrets
import sys
from datetime import datetime, timezone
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
    CommunicationLog,
    SubscriptionPlan,
    WebsiteEnquiry,
)
from app.routers.enquiries import enquiry_rate_limiter  # noqa: E402
from app.security import login_rate_limiter  # noqa: E402
from app.services.messaging_service import DeliveryResult  # noqa: E402

TEST_PASSWORD = f"DigiQ#Enq!{secrets.token_hex(6)}A9"
TEST_TAG = "T92Test"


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
    enquiry_rate_limiter.reset()

    yield

    _cleanup()
    enquiry_rate_limiter.reset()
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


def _cleanup() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(WebsiteEnquiry).where(WebsiteEnquiry.full_name.like(f"{TEST_TAG}%"))
        )
        db.execute(
            delete(SubscriptionPlan).where(SubscriptionPlan.name.like(f"{TEST_TAG}%"))
        )
        db.execute(
            delete(CommunicationLog).where(
                CommunicationLog.recipient.like(f"%{TEST_TAG.lower()}%")
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.action.in_(
                    [
                        "WEBSITE_ENQUIRY_UPDATED",
                        "WEBSITE_ENQUIRY_REPLIED",
                        "SUBSCRIPTION_PLAN_CREATED",
                    ]
                ),
                AdminAuditLog.description.like(f"%{TEST_TAG}%"),
            )
        )
        db.commit()
    finally:
        db.close()


def _login_client() -> tuple[TestClient, str]:
    client = TestClient(app)
    res = client.post(
        "/api/auth/login",
        json={"email": SUPERADMIN_EMAIL, "password": TEST_PASSWORD},
    )
    assert res.status_code == 200, res.text
    csrf = res.cookies.get("digiq_csrf_token") or client.cookies.get("digiq_csrf_token")
    assert csrf
    return client, csrf


def test_public_plans_only_active_and_ordered():
    admin_client, csrf = _login_client()

    # Create one active and one inactive plan
    active_res = admin_client.post(
        "/api/plans",
        headers={"X-CSRF-Token": csrf},
        json={
            "name": f"{TEST_TAG} Active Plan",
            "planCode": f"T92-ACT-{secrets.token_hex(2).upper()}",
            "description": "Publicly visible test plan",
            "targetType": "group",
            "billingCycle": "monthly",
            "baseAmount": 2499,
            "trialDays": 14,
            "maxClinics": 5,
            "maxDoctors": 15,
            "features": ["queue_token_management", "online_qr_booking"],
            "customHighlights": ["Priority onboarding"],
            "isRecommended": False,
            "displayOrder": 99,
            "status": "active",
            "patientTiers": [{"minPatients": 1, "maxPatients": None, "pricePerPatient": 2.0}],
        },
    )
    assert active_res.status_code == 201, active_res.text
    active_id = active_res.json()["plan"]["id"]

    inactive_res = admin_client.post(
        "/api/plans",
        headers={"X-CSRF-Token": csrf},
        json={
            "name": f"{TEST_TAG} Hidden Plan",
            "planCode": f"T92-HID-{secrets.token_hex(2).upper()}",
            "description": "Should stay hidden",
            "targetType": "individual",
            "billingCycle": "monthly",
            "baseAmount": 799,
            "maxClinics": 1,
            "features": ["queue_token_management"],
            "customHighlights": [],
            "isRecommended": False,
            "displayOrder": 100,
            "status": "inactive",
            "patientTiers": [{"minPatients": 1, "maxPatients": None, "pricePerPatient": 1.0}],
        },
    )
    assert inactive_res.status_code == 201, inactive_res.text
    inactive_id = inactive_res.json()["plan"]["id"]

    # Public client (no auth) fetches plans
    pub = TestClient(app)
    res = pub.get("/api/plans/public")
    assert res.status_code == 200, res.text
    body = res.json()
    ids = [p["id"] for p in body["items"]]
    assert active_id in ids
    assert inactive_id not in ids
    assert all(p["status"] == "active" for p in body["items"])
    assert len(body["featureCatalog"]) == 10

    # Target type filter includes 'group' and 'both'
    group_res = pub.get("/api/plans/public?targetType=group")
    assert group_res.status_code == 200
    assert active_id in [p["id"] for p in group_res.json()["items"]]


def test_public_enquiry_submission_and_admin_workflow():
    pub = TestClient(app)

    # Validation error for bad email
    bad_res = pub.post(
        "/api/public/enquiries",
        json={
            "fullName": f"{TEST_TAG} Bad",
            "email": "not-an-email",
            "inquiryType": "demo",
            "message": "Interested in a live demo for our clinic.",
        },
    )
    assert bad_res.status_code == 400

    # Find an active plan to attach
    plans_res = pub.get("/api/plans/public")
    assert plans_res.status_code == 200
    first_plan = plans_res.json()["items"][0]

    test_email = f"{TEST_TAG.lower()}.{secrets.token_hex(3)}@example.com"

    from app.services import messaging_service, notification_jobs

    with (
        patch(
            "app.routers.enquiries.check_smtp_channel_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch(
            "app.services.messaging_service.send_raw_email",
            return_value=DeliveryResult(attempted=True, sent=True),
        ) as mock_ack,
    ):
        create_res = pub.post(
            "/api/public/enquiries",
            json={
                "fullName": f"{TEST_TAG} Dr. Meera Patel",
                "email": test_email,
                "phone": "+919876543210",
                "clinicName": f"{TEST_TAG} Sunrise Clinic",
                "clinicType": "group",
                "state": "Maharashtra",
                "city": "Pune",
                "inquiryType": "pricing",
                "planId": first_plan["id"],
                "message": "We run 3 OPD branches and want to evaluate DigiQ pricing.",
            },
        )
        assert create_res.status_code == 201, create_res.text
        created = create_res.json()
        assert created["acknowledgementEmailSent"] is True
        assert created["enquiry"]["planName"] == first_plan["name"]
        assert created["enquiry"]["state"] == "Maharashtra"
        assert created["enquiry"]["city"] == "Pune"
        assert created["enquiry"]["enquiryNumber"].startswith("ENQ-")
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        assert mock_ack.call_count == 1

    enquiry_id = created["enquiry"]["id"]

    # Submitting without state (backward compatibility) stores state as None
    legacy_email = f"{TEST_TAG.lower()}.legacy.{secrets.token_hex(3)}@example.com"
    with (
        patch(
            "app.routers.enquiries.check_smtp_channel_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch(
            "app.services.messaging_service.send_raw_email",
            return_value=DeliveryResult(attempted=True, sent=True),
        ),
    ):
        legacy_res = pub.post(
            "/api/public/enquiries",
            json={
                "fullName": f"{TEST_TAG} Legacy Clinic",
                "email": legacy_email,
                "city": "Indore",
                "inquiryType": "demo",
                "message": "Legacy payload without a state field.",
            },
        )
        assert legacy_res.status_code == 201, legacy_res.text
        assert legacy_res.json()["enquiry"]["state"] is None
        assert legacy_res.json()["enquiry"]["city"] == "Indore"
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)

    # Unauthenticated admin access rejected
    assert pub.get("/api/enquiries").status_code == 401

    # Admin lists, filters, and inspects enquiry
    admin_client, csrf = _login_client()
    list_res = admin_client.get(f"/api/enquiries?status=new&search={TEST_TAG}")
    assert list_res.status_code == 200, list_res.text
    list_body = list_res.json()
    assert list_body["total"] >= 1
    assert any(item["id"] == enquiry_id for item in list_body["items"])
    assert list_body["summary"]["new"] >= 1

    # Search by state matches the Maharashtra enquiry
    state_search_res = admin_client.get("/api/enquiries?search=Maharashtra")
    assert state_search_res.status_code == 200, state_search_res.text
    assert any(item["id"] == enquiry_id for item in state_search_res.json()["items"])

    # Dedicated state filter matches exact state (case-insensitive) and excludes legacy/other states
    legacy_id = legacy_res.json()["enquiry"]["id"]
    state_filter_res = admin_client.get(f"/api/enquiries?state=Maharashtra&search={TEST_TAG}")
    assert state_filter_res.status_code == 200, state_filter_res.text
    state_filter_ids = [item["id"] for item in state_filter_res.json()["items"]]
    assert enquiry_id in state_filter_ids
    assert legacy_id not in state_filter_ids

    state_ci_res = admin_client.get(f"/api/enquiries?state=maharashtra&status=new&inquiryType=pricing&search={TEST_TAG}")
    assert state_ci_res.status_code == 200, state_ci_res.text
    assert any(item["id"] == enquiry_id for item in state_ci_res.json()["items"])

    state_all_res = admin_client.get(f"/api/enquiries?state=all&search={TEST_TAG}")
    assert state_all_res.status_code == 200, state_all_res.text
    state_all_ids = [item["id"] for item in state_all_res.json()["items"]]
    assert enquiry_id in state_all_ids
    assert legacy_id in state_all_ids

    state_mismatch_res = admin_client.get(f"/api/enquiries?state=Karnataka&search={TEST_TAG}")
    assert state_mismatch_res.status_code == 200, state_mismatch_res.text
    assert state_mismatch_res.json()["total"] == 0
    assert state_mismatch_res.json()["items"] == []

    # Dedicated city filter (case-insensitive exact match), standalone and combined with state
    city_filter_res = admin_client.get(
        f"/api/enquiries?state=Maharashtra&city=Pune&search={TEST_TAG}"
    )
    assert city_filter_res.status_code == 200, city_filter_res.text
    city_filter_ids = [item["id"] for item in city_filter_res.json()["items"]]
    assert enquiry_id in city_filter_ids
    assert legacy_id not in city_filter_ids

    city_ci_res = admin_client.get(f"/api/enquiries?city=pune&search={TEST_TAG}")
    assert city_ci_res.status_code == 200, city_ci_res.text
    city_ci_ids = [item["id"] for item in city_ci_res.json()["items"]]
    assert enquiry_id in city_ci_ids
    assert legacy_id not in city_ci_ids

    city_legacy_res = admin_client.get(f"/api/enquiries?city=INDORE&search={TEST_TAG}")
    assert city_legacy_res.status_code == 200, city_legacy_res.text
    city_legacy_ids = [item["id"] for item in city_legacy_res.json()["items"]]
    assert legacy_id in city_legacy_ids
    assert enquiry_id not in city_legacy_ids

    city_all_res = admin_client.get(f"/api/enquiries?city=all&search={TEST_TAG}")
    assert city_all_res.status_code == 200, city_all_res.text
    city_all_ids = [item["id"] for item in city_all_res.json()["items"]]
    assert enquiry_id in city_all_ids
    assert legacy_id in city_all_ids

    city_mismatch_res = admin_client.get(
        f"/api/enquiries?state=Maharashtra&city=Mumbai&search={TEST_TAG}"
    )
    assert city_mismatch_res.status_code == 200, city_mismatch_res.text
    assert city_mismatch_res.json()["total"] == 0
    assert city_mismatch_res.json()["items"] == []

    detail_res = admin_client.get(f"/api/enquiries/{enquiry_id}")
    assert detail_res.status_code == 200, detail_res.text
    assert detail_res.json()["enquiry"]["ackEmailStatus"] == "sent"
    assert detail_res.json()["enquiry"]["state"] == "Maharashtra"
    assert detail_res.json()["enquiry"]["city"] == "Pune"

    # Admin updates status and internal notes
    patch_res = admin_client.patch(
        f"/api/enquiries/{enquiry_id}",
        headers={"X-CSRF-Token": csrf},
        json={
            "status": "in_review",
            "adminNotes": f"{TEST_TAG} Scheduled intro call for Friday.",
        },
    )
    assert patch_res.status_code == 200, patch_res.text
    assert patch_res.json()["enquiry"]["status"] == "in_review"
    assert "Friday" in (patch_res.json()["enquiry"]["adminNotes"] or "")

    # Admin sends reply when SMTP fails -> logged as failed, status remains in_review
    with patch(
        "app.routers.enquiries.check_smtp_channel_ready",
        return_value=messaging_service.ChannelReadiness(
            ready=False, reason="SMTP channel is disabled."
        ),
    ):
        fail_reply = admin_client.post(
            f"/api/enquiries/{enquiry_id}/reply",
            headers={"X-CSRF-Token": csrf},
            json={
                "subject": "Re: DigiQ Pricing for Sunrise Clinic",
                "body": "Thanks for reaching out. Let us schedule a walkthrough.",
            },
        )
        assert fail_reply.status_code == 200, fail_reply.text
        fail_body = fail_reply.json()
        assert fail_body["delivered"] is False
        assert fail_body["reply"]["deliveryStatus"] == "failed"
        assert fail_body["enquiry"]["status"] == "in_review"

    # Admin sends reply when SMTP succeeds -> status updates to replied, background send completes
    with (
        patch(
            "app.routers.enquiries.check_smtp_channel_ready",
            return_value=messaging_service.ChannelReadiness(ready=True),
        ),
        patch(
            "app.services.messaging_service.send_raw_email",
            return_value=DeliveryResult(attempted=True, sent=True),
        ),
    ):
        ok_reply = admin_client.post(
            f"/api/enquiries/{enquiry_id}/reply",
            headers={"X-CSRF-Token": csrf},
            json={
                "subject": "Re: DigiQ Pricing for Sunrise Clinic",
                "body": "Hi Dr. Patel, sharing our multi-branch plan details and demo link.",
            },
        )
        assert ok_reply.status_code == 200, ok_reply.text
        ok_body = ok_reply.json()
        assert ok_body["delivered"] is True
        assert ok_body["reply"]["deliveryStatus"] in ("queued", "sent")
        assert ok_body["enquiry"]["status"] == "replied"
        assert len(ok_body["enquiry"]["replies"]) == 2
        assert notification_jobs.wait_for_pending_notifications(timeout=5.0)
        refreshed_detail = admin_client.get(f"/api/enquiries/{enquiry_id}")
        assert refreshed_detail.status_code == 200
        sent_reply = next(
            r for r in refreshed_detail.json()["enquiry"]["replies"] if r["id"] == ok_body["reply"]["id"]
        )
        assert sent_reply["deliveryStatus"] == "sent"

    # Verify communication logs captured ack + both reply attempts
    db = SessionLocal()
    try:
        logs = db.scalars(
            select(CommunicationLog).where(CommunicationLog.recipient == test_email)
        ).all()
        assert len(logs) == 3
        keys = {l.template_key for l in logs}
        assert "website_enquiry_ack" in keys
        assert "website_enquiry_reply" in keys
    finally:
        db.close()

    # CSV export requires superadmin auth
    assert pub.get("/api/enquiries/export").status_code == 401

    # CSV export respects state, status, inquiryType, and search filters
    csv_res = admin_client.get(
        f"/api/enquiries/export?state=Maharashtra&status=replied&inquiryType=pricing&search={TEST_TAG}"
    )
    assert csv_res.status_code == 200, csv_res.text
    assert csv_res.headers["content-type"].startswith("text/csv")
    disposition = csv_res.headers.get("content-disposition", "")
    assert "attachment;" in disposition
    assert "digiq-enquiries-maharashtra-" in disposition
    assert csv_res.content.startswith(b"\xef\xbb\xbf")

    decoded = csv_res.content.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(decoded)))
    assert rows[0] == [
        "Reference Number",
        "Contact Name",
        "Email",
        "Phone",
        "Clinic Name",
        "Clinic Type",
        "State",
        "City",
        "Enquiry Type",
        "Interested Plan",
        "Status",
        "Message",
        "Created Date (IST)",
    ]
    assert len(rows) == 2
    data_row = rows[1]
    assert data_row[0] == created["enquiry"]["enquiryNumber"]
    assert data_row[1] == f"{TEST_TAG} Dr. Meera Patel"
    assert data_row[2] == test_email
    assert data_row[3] == "+919876543210"
    assert data_row[4] == f"{TEST_TAG} Sunrise Clinic"
    assert data_row[5] == "group"
    assert data_row[6] == "Maharashtra"
    assert data_row[7] == "Pune"
    assert data_row[8] == "Pricing & Plans"
    assert data_row[9] == first_plan["name"]
    assert data_row[10] == "Replied"
    assert data_row[12]  # Created Date (IST) populated

    # Exporting with a non-matching state returns only the header row
    empty_csv_res = admin_client.get(
        f"/api/enquiries/export?state=Karnataka&search={TEST_TAG}"
    )
    assert empty_csv_res.status_code == 200, empty_csv_res.text
    empty_rows = list(csv.reader(io.StringIO(empty_csv_res.content.decode("utf-8-sig"))))
    assert len(empty_rows) == 1
    assert empty_rows[0] == rows[0]


def test_enquiries_date_range_filtering_and_export():
    admin_client, _csrf = _login_client()
    tag = f"{TEST_TAG}DateRange"

    # Seed three enquiries across distinct IST calendar dates directly so we can assert
    # exact IST day boundary handling (e.g. 2026-03-14 19:00 UTC == 2026-03-15 00:30 IST).
    db = SessionLocal()
    try:
        enq_early = WebsiteEnquiry(
            enquiry_number=f"ENQ-20260301-{secrets.token_hex(2).upper()}",
            full_name=f"{tag} Early Lead",
            email=f"{tag.lower()}.early@example.com",
            state="Maharashtra",
            city="Pune",
            inquiry_type="demo",
            message="Early March enquiry",
            source="website",
            status="new",
            created_at=datetime(2026, 3, 1, 6, 0, 0, tzinfo=timezone.utc),  # 2026-03-01 11:30 IST
        )
        enq_mid = WebsiteEnquiry(
            enquiry_number=f"ENQ-20260315-{secrets.token_hex(2).upper()}",
            full_name=f"{tag} IST Boundary Lead",
            email=f"{tag.lower()}.mid@example.com",
            state="Maharashtra",
            city="Mumbai",
            inquiry_type="pricing",
            message="Submitted late UTC March 14 = early IST March 15",
            source="website",
            status="new",
            created_at=datetime(2026, 3, 14, 19, 0, 0, tzinfo=timezone.utc),  # 2026-03-15 00:30 IST
        )
        enq_late = WebsiteEnquiry(
            enquiry_number=f"ENQ-20260328-{secrets.token_hex(2).upper()}",
            full_name=f"{tag} Late Lead",
            email=f"{tag.lower()}.late@example.com",
            state="Karnataka",
            city="Bengaluru",
            inquiry_type="onboarding",
            message="Late March enquiry",
            source="website",
            status="new",
            created_at=datetime(2026, 3, 28, 10, 0, 0, tzinfo=timezone.utc),  # 2026-03-28 15:30 IST
        )
        db.add_all([enq_early, enq_mid, enq_late])
        db.commit()
        early_id, mid_id, late_id = str(enq_early.id), str(enq_mid.id), str(enq_late.id)
    finally:
        db.close()

    # Exact IST day match for the UTC-14 / IST-15 boundary enquiry
    on_14 = admin_client.get(f"/api/enquiries?search={tag}&startDate=2026-03-14&endDate=2026-03-14")
    assert on_14.status_code == 200, on_14.text
    assert on_14.json()["total"] == 0

    on_15 = admin_client.get(f"/api/enquiries?search={tag}&startDate=2026-03-15&endDate=2026-03-15")
    assert on_15.status_code == 200, on_15.text
    assert [item["id"] for item in on_15.json()["items"]] == [mid_id]

    # Multi-day window returns early + mid, excludes late
    first_half = admin_client.get(f"/api/enquiries?search={tag}&startDate=2026-03-01&endDate=2026-03-20")
    assert first_half.status_code == 200, first_half.text
    first_half_ids = [item["id"] for item in first_half.json()["items"]]
    assert set(first_half_ids) == {early_id, mid_id}

    # Open-ended startDate only
    from_15 = admin_client.get(f"/api/enquiries?search={tag}&startDate=2026-03-15")
    assert from_15.status_code == 200, from_15.text
    assert set(item["id"] for item in from_15.json()["items"]) == {mid_id, late_id}

    # Open-ended endDate only
    until_15 = admin_client.get(f"/api/enquiries?search={tag}&endDate=2026-03-15")
    assert until_15.status_code == 200, until_15.text
    assert set(item["id"] for item in until_15.json()["items"]) == {early_id, mid_id}

    # CSV export honors startDate + endDate and includes date range in filename
    csv_range = admin_client.get(
        f"/api/enquiries/export?search={tag}&startDate=2026-03-01&endDate=2026-03-20"
    )
    assert csv_range.status_code == 200, csv_range.text
    assert "digiq-enquiries-2026-03-01-to-2026-03-20.csv" in csv_range.headers.get(
        "content-disposition", ""
    )
    range_rows = list(csv.reader(io.StringIO(csv_range.content.decode("utf-8-sig"))))
    assert len(range_rows) == 3  # header + 2 matching rows
    exported_names = {row[1] for row in range_rows[1:]}
    assert exported_names == {f"{tag} Early Lead", f"{tag} IST Boundary Lead"}

    # Single-day CSV export filename
    csv_single = admin_client.get(
        f"/api/enquiries/export?search={tag}&startDate=2026-03-15&endDate=2026-03-15"
    )
    assert csv_single.status_code == 200, csv_single.text
    assert "digiq-enquiries-2026-03-15.csv" in csv_single.headers.get("content-disposition", "")
    single_rows = list(csv.reader(io.StringIO(csv_single.content.decode("utf-8-sig"))))
    assert len(single_rows) == 2
    assert single_rows[1][1] == f"{tag} IST Boundary Lead"

    # Validation errors on both list and export endpoints
    bad_format = admin_client.get("/api/enquiries?startDate=15-03-2026")
    assert bad_format.status_code == 400
    assert bad_format.json()["code"] == "INVALID_DATE"

    bad_calendar = admin_client.get("/api/enquiries?endDate=2026-02-30")
    assert bad_calendar.status_code == 400
    assert bad_calendar.json()["code"] == "INVALID_DATE"

    inverted_list = admin_client.get("/api/enquiries?startDate=2026-03-20&endDate=2026-03-10")
    assert inverted_list.status_code == 400
    assert inverted_list.json()["code"] == "INVALID_DATE_RANGE"

    inverted_export = admin_client.get("/api/enquiries/export?startDate=2026-03-20&endDate=2026-03-10")
    assert inverted_export.status_code == 400
    assert inverted_export.json()["code"] == "INVALID_DATE_RANGE"


def test_enquiries_submitted_cities_and_custom_city_filtering():
    pub = TestClient(app)
    admin_client, _csrf = _login_client()
    tag = f"{TEST_TAG}CustomCity"

    with patch(
        "app.routers.enquiries.send_raw_email",
        return_value=DeliveryResult(attempted=True, sent=True),
    ):
        custom_res_1 = pub.post(
            "/api/public/enquiries",
            json={
                "fullName": f"{tag} One",
                "email": f"{tag.lower()}.1.{secrets.token_hex(2)}@example.com",
                "state": "Maharashtra",
                "city": "Hinjewadi Tech Park",
                "inquiryType": "demo",
                "message": "Custom town enquiry in Maharashtra.",
            },
        )
        assert custom_res_1.status_code == 201, custom_res_1.text
        custom_id_1 = custom_res_1.json()["enquiry"]["id"]

        custom_res_2 = pub.post(
            "/api/public/enquiries",
            json={
                "fullName": f"{tag} Two",
                "email": f"{tag.lower()}.2.{secrets.token_hex(2)}@example.com",
                "state": "Maharashtra",
                "city": "hinjewadi tech park",
                "inquiryType": "pricing",
                "message": "Duplicate-case custom town enquiry in Maharashtra.",
            },
        )
        assert custom_res_2.status_code == 201, custom_res_2.text
        custom_id_2 = custom_res_2.json()["enquiry"]["id"]

        other_state_res = pub.post(
            "/api/public/enquiries",
            json={
                "fullName": f"{tag} Three",
                "email": f"{tag.lower()}.3.{secrets.token_hex(2)}@example.com",
                "state": "Karnataka",
                "city": "Whitefield Township",
                "inquiryType": "demo",
                "message": "Custom town enquiry in Karnataka.",
            },
        )
        assert other_state_res.status_code == 201, other_state_res.text

    # When state=all or omitted, submittedCities is empty
    all_states_res = admin_client.get(f"/api/enquiries?search={tag}")
    assert all_states_res.status_code == 200, all_states_res.text
    assert all_states_res.json()["submittedCities"] == []

    # When state=Maharashtra, submittedCities surfaces the custom city deduplicated case-insensitively
    mh_res = admin_client.get(f"/api/enquiries?state=Maharashtra&search={tag}")
    assert mh_res.status_code == 200, mh_res.text
    mh_cities = mh_res.json()["submittedCities"]
    mh_lower = [c.lower() for c in mh_cities]
    assert mh_lower.count("hinjewadi tech park") == 1
    assert "whitefield township" not in mh_lower

    # Filtering by the custom city returns both case variants and keeps submittedCities populated
    filtered_res = admin_client.get(
        f"/api/enquiries?state=Maharashtra&city=Hinjewadi%20Tech%20Park&search={tag}"
    )
    assert filtered_res.status_code == 200, filtered_res.text
    filtered_body = filtered_res.json()
    assert {item["id"] for item in filtered_body["items"]} == {custom_id_1, custom_id_2}
    assert any(c.lower() == "hinjewadi tech park" for c in filtered_body["submittedCities"])

    # CSV export also filters cleanly by the custom city
    csv_custom = admin_client.get(
        f"/api/enquiries/export?state=Maharashtra&city=Hinjewadi%20Tech%20Park&search={tag}"
    )
    assert csv_custom.status_code == 200, csv_custom.text
    csv_rows = list(csv.reader(io.StringIO(csv_custom.content.decode("utf-8-sig"))))
    assert len(csv_rows) == 3
    assert {row[1] for row in csv_rows[1:]} == {f"{tag} One", f"{tag} Two"}
