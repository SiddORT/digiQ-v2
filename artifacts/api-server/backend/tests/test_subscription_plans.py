"""
End-to-end backend tests for Super Admin Subscription Plans (/api/plans).

Covers:
1. Unauthenticated access rejected with 401
2. Starter seeded plans listed with summary counts and no-store cache headers
3. Filtering by status, targetType, billingCycle, and search
4. Creating a plan (individual vs group/both), tier validation (overlap, open-ended, max < min),
   clinic limit enforcement for individual plans, and CSRF enforcement
5. Updating a plan and replacing its patient pricing tiers
6. Duplicating a plan into an inactive draft with unique name/code
7. Activating and deactivating a plan with audit log recording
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
from app.models import AdminAuditLog, AdminUser, SubscriptionPlan  # noqa: E402
from app.security import login_rate_limiter  # noqa: E402

TEST_PASSWORD = f"DigiQ#Plans!{secrets.token_hex(6)}A9"
TEST_PLAN_PREFIX = "Test Plan T80"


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

    yield

    _cleanup_test_plans()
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


def _cleanup_test_plans() -> None:
    db = SessionLocal()
    try:
        db.execute(
            delete(SubscriptionPlan).where(
                SubscriptionPlan.name.like(f"{TEST_PLAN_PREFIX}%")
            )
        )
        db.execute(
            delete(AdminAuditLog).where(
                AdminAuditLog.action.in_(
                    [
                        "SUBSCRIPTION_PLAN_CREATED",
                        "SUBSCRIPTION_PLAN_UPDATED",
                        "SUBSCRIPTION_PLAN_DUPLICATED",
                        "SUBSCRIPTION_PLAN_STATUS_UPDATED",
                    ]
                ),
                AdminAuditLog.description.like(f"%{TEST_PLAN_PREFIX}%"),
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


def test_unauthenticated_rejected():
    client = TestClient(app)
    res = client.get("/api/plans")
    assert res.status_code == 401


def test_list_starter_plans_and_filters():
    client, _ = _login_client()
    res = client.get("/api/plans")
    assert res.status_code == 200
    assert "no-store" in res.headers.get("cache-control", "")
    body = res.json()
    assert body["summary"]["total"] >= 3
    assert body["summary"]["active"] + body["summary"]["inactive"] == body["summary"]["total"]
    assert body["summary"]["groupEligible"] >= 2
    assert len(body["featureCatalog"]) == 10

    comm_items = [item for item in body["featureCatalog"] if item.get("category") == "communication"]
    module_items = [item for item in body["featureCatalog"] if item.get("category") == "module"]
    assert {item["key"] for item in comm_items} == {
        "sms_notifications",
        "waba_notifications",
        "email_notifications",
    }
    assert len(module_items) == 7

    by_name = {p["name"]: p for p in body["items"]}
    assert "Individual Starter" in by_name
    assert "Clinic Growth" in by_name
    assert "Group Enterprise" in by_name
    # Verify migrated starter plans no longer contain legacy combined key
    assert "sms_whatsapp_notifications" not in by_name["Clinic Growth"]["features"]
    assert "sms_notifications" in by_name["Clinic Growth"]["features"]
    assert "waba_notifications" in by_name["Clinic Growth"]["features"]
    assert "email_notifications" in by_name["Clinic Growth"]["features"]
    assert "email_notifications" in by_name["Individual Starter"]["features"]
    assert "sms_notifications" not in by_name["Individual Starter"]["features"]
    assert "waba_notifications" not in by_name["Individual Starter"]["features"]

    # Filter by targetType=group
    group_res = client.get("/api/plans?targetType=group")
    assert group_res.status_code == 200
    for item in group_res.json()["items"]:
        assert item["targetType"] == "group"

    # Filter by billingCycle=yearly
    yearly_res = client.get("/api/plans?billingCycle=yearly")
    assert yearly_res.status_code == 200
    for item in yearly_res.json()["items"]:
        assert item["billingCycle"] == "yearly"

    # Search
    search_res = client.get("/api/plans?search=Enterprise")
    assert search_res.status_code == 200
    assert any(p["name"] == "Group Enterprise" for p in search_res.json()["items"])


def test_plan_validation_rules_and_csrf():
    client, csrf = _login_client()
    base_payload = {
        "name": f"{TEST_PLAN_PREFIX} Validation",
        "planCode": "T80-VAL",
        "description": "Validation test plan",
        "targetType": "individual",
        "billingCycle": "monthly",
        "baseAmount": 1200,
        "trialDays": 7,
        "setupFee": 500,
        "maxClinics": 1,
        "maxDoctors": 4,
        "features": ["queue_token_management", "online_qr_booking"],
        "customHighlights": ["Priority email onboarding"],
        "isRecommended": False,
        "status": "active",
        "patientTiers": [
            {"minPatients": 1, "maxPatients": 100, "pricePerPatient": 2.5},
            {"minPatients": 101, "maxPatients": None, "pricePerPatient": 1.75},
        ],
    }

    # Missing CSRF rejected
    no_csrf = client.post("/api/plans", json=base_payload)
    assert no_csrf.status_code == 403

    # Individual plan with maxClinics > 1 rejected
    bad_clinics = {**base_payload, "maxClinics": 3}
    res = client.post("/api/plans", json=bad_clinics, headers={"X-CSRF-Token": csrf})
    assert res.status_code == 400
    assert res.json()["code"] == "INVALID_CLINIC_LIMIT"

    # Overlapping tiers rejected
    overlapping = {
        **base_payload,
        "patientTiers": [
            {"minPatients": 1, "maxPatients": 100, "pricePerPatient": 3},
            {"minPatients": 100, "maxPatients": 500, "pricePerPatient": 2},
        ],
    }
    res = client.post("/api/plans", json=overlapping, headers={"X-CSRF-Token": csrf})
    assert res.status_code == 400
    assert res.json()["code"] == "OVERLAPPING_TIER_RANGE"

    # Open-ended non-final tier rejected
    bad_open = {
        **base_payload,
        "patientTiers": [
            {"minPatients": 1, "maxPatients": None, "pricePerPatient": 3},
            {"minPatients": 101, "maxPatients": 500, "pricePerPatient": 2},
        ],
    }
    res = client.post("/api/plans", json=bad_open, headers={"X-CSRF-Token": csrf})
    assert res.status_code == 400
    assert res.json()["code"] == "INVALID_TIER_OPEN_ENDED"

    # maxPatients < minPatients rejected
    bad_range = {
        **base_payload,
        "patientTiers": [
            {"minPatients": 200, "maxPatients": 100, "pricePerPatient": 3},
        ],
    }
    res = client.post("/api/plans", json=bad_range, headers={"X-CSRF-Token": csrf})
    assert res.status_code == 400
    assert res.json()["code"] == "INVALID_TIER_RANGE"


def test_plan_crud_duplicate_and_status_lifecycle():
    _cleanup_test_plans()
    client, csrf = _login_client()
    headers = {"X-CSRF-Token": csrf}

    # 1. Create plan
    create_payload = {
        "name": f"{TEST_PLAN_PREFIX} Clinic Pro",
        "planCode": "t80-pro",
        "description": "Quarterly plan for mid-sized clinics",
        "targetType": "both",
        "billingCycle": "quarterly",
        "baseAmount": 6999,
        "trialDays": 14,
        "setupFee": 1000,
        "maxClinics": 4,
        "maxDoctors": None,
        "features": [
            "queue_token_management",
            "online_qr_booking",
            "sms_notifications",
            "waba_notifications",
        ],
        "customHighlights": ["Dedicated WhatsApp sender", "Quarterly business review"],
        "isRecommended": True,
        "status": "active",
        "patientTiers": [
            {"minPatients": 1, "maxPatients": 100, "pricePerPatient": 2.5},
            {"minPatients": 101, "maxPatients": 500, "pricePerPatient": 1.8},
            {"minPatients": 501, "maxPatients": None, "pricePerPatient": 1.2},
        ],
    }
    res = client.post("/api/plans", json=create_payload, headers=headers)
    assert res.status_code == 201, res.text
    plan = res.json()["plan"]
    plan_id = plan["id"]
    assert plan["planCode"] == "T80-PRO"
    assert plan["maxClinics"] == 4
    assert plan["maxDoctors"] is None
    assert len(plan["patientTiers"]) == 3

    # 2. Get plan detail
    get_res = client.get(f"/api/plans/{plan_id}")
    assert get_res.status_code == 200
    assert get_res.json()["plan"]["name"] == f"{TEST_PLAN_PREFIX} Clinic Pro"

    # 3. Update plan
    update_payload = {
        **create_payload,
        "name": f"{TEST_PLAN_PREFIX} Clinic Pro Updated",
        "baseAmount": 7499,
        "maxClinics": None,
        "patientTiers": [
            {"minPatients": 1, "maxPatients": 250, "pricePerPatient": 2.25},
            {"minPatients": 251, "maxPatients": None, "pricePerPatient": 1.5},
        ],
    }
    upd_res = client.put(f"/api/plans/{plan_id}", json=update_payload, headers=headers)
    assert upd_res.status_code == 200, upd_res.text
    updated = upd_res.json()["plan"]
    assert updated["name"] == f"{TEST_PLAN_PREFIX} Clinic Pro Updated"
    assert updated["baseAmount"] == 7499.0
    assert updated["maxClinics"] is None
    assert len(updated["patientTiers"]) == 2

    # 4. Duplicate plan
    dup_res = client.post(f"/api/plans/{plan_id}/duplicate", headers=headers)
    assert dup_res.status_code == 201, dup_res.text
    duplicated = dup_res.json()["plan"]
    assert duplicated["id"] != plan_id
    assert duplicated["name"] == f"{TEST_PLAN_PREFIX} Clinic Pro Updated (Copy)"
    assert duplicated["planCode"] == "T80-PRO-COPY"
    assert duplicated["status"] == "inactive"
    assert duplicated["isRecommended"] is False
    assert len(duplicated["patientTiers"]) == 2

    # 5. Deactivate original plan and reactivate duplicate
    deact_res = client.patch(
        f"/api/plans/{plan_id}/status",
        json={"status": "inactive"},
        headers=headers,
    )
    assert deact_res.status_code == 200
    assert deact_res.json()["plan"]["status"] == "inactive"

    act_res = client.patch(
        f"/api/plans/{duplicated['id']}/status",
        json={"status": "active"},
        headers=headers,
    )
    assert act_res.status_code == 200
    assert act_res.json()["plan"]["status"] == "active"

    # Verify audit logs were recorded
    db = SessionLocal()
    try:
        actions = set(
            db.scalars(
                select(AdminAuditLog.action).where(
                    AdminAuditLog.description.like(f"%{TEST_PLAN_PREFIX}%")
                )
            ).all()
        )
        assert "SUBSCRIPTION_PLAN_CREATED" in actions
        assert "SUBSCRIPTION_PLAN_UPDATED" in actions
        assert "SUBSCRIPTION_PLAN_DUPLICATED" in actions
        assert "SUBSCRIPTION_PLAN_STATUS_UPDATED" in actions
    finally:
        db.close()


def test_independent_communication_channels_and_legacy_key_expansion():
    _cleanup_test_plans()
    client, csrf = _login_client()
    headers = {"X-CSRF-Token": csrf}

    base_payload = {
        "name": f"{TEST_PLAN_PREFIX} Comm Channels",
        "planCode": "T80-COMM",
        "description": "Independent communication channel toggle test",
        "targetType": "individual",
        "billingCycle": "monthly",
        "baseAmount": 1999,
        "trialDays": 7,
        "setupFee": 0,
        "maxClinics": 1,
        "maxDoctors": 5,
        "features": ["queue_token_management", "sms_notifications"],
        "customHighlights": [],
        "isRecommended": False,
        "status": "active",
        "patientTiers": [
            {"minPatients": 1, "maxPatients": None, "pricePerPatient": 2.0},
        ],
    }

    # 1. Create with SMS only (WABA and Email off)
    res = client.post("/api/plans", json=base_payload, headers=headers)
    assert res.status_code == 201, res.text
    plan = res.json()["plan"]
    plan_id = plan["id"]
    assert "sms_notifications" in plan["features"]
    assert "waba_notifications" not in plan["features"]
    assert "email_notifications" not in plan["features"]

    # 2. Update to WABA + Email (SMS off)
    upd1 = client.put(
        f"/api/plans/{plan_id}",
        json={
            **base_payload,
            "features": [
                "queue_token_management",
                "waba_notifications",
                "email_notifications",
            ],
        },
        headers=headers,
    )
    assert upd1.status_code == 200, upd1.text
    f1 = upd1.json()["plan"]["features"]
    assert "sms_notifications" not in f1
    assert "waba_notifications" in f1
    assert "email_notifications" in f1

    # 3. Verify persistence via GET and public endpoint
    get_res = client.get(f"/api/plans/{plan_id}")
    assert get_res.status_code == 200
    assert get_res.json()["plan"]["features"] == f1

    pub_res = TestClient(app).get("/api/plans/public")
    assert pub_res.status_code == 200
    pub_plan = next((p for p in pub_res.json()["items"] if p["id"] == plan_id), None)
    assert pub_plan is not None
    assert pub_plan["features"] == f1

    # 4. Update with legacy combined key safely expands to sms_notifications + waba_notifications
    upd2 = client.put(
        f"/api/plans/{plan_id}",
        json={
            **base_payload,
            "features": ["queue_token_management", "sms_whatsapp_notifications"],
        },
        headers=headers,
    )
    assert upd2.status_code == 200, upd2.text
    f2 = upd2.json()["plan"]["features"]
    assert "sms_whatsapp_notifications" not in f2
    assert "sms_notifications" in f2
    assert "waba_notifications" in f2
    assert "email_notifications" not in f2


def test_fixed_monthly_plan_validation_crud_duplicate_and_public_catalog():
    _cleanup_test_plans()
    client, csrf = _login_client()
    headers = {"X-CSRF-Token": csrf}

    fixed_payload = {
        "name": f"{TEST_PLAN_PREFIX} Fixed Monthly Plus",
        "planCode": "T80-FIXED-MO",
        "description": "Predictable monthly subscription with bundled SMS and Email quotas.",
        "targetType": "both",
        "pricingModel": "fixed_monthly_quota",
        "billingCycle": "monthly",
        "baseAmount": 3499,
        "monthlySmsQuota": 1000,
        "monthlyEmailQuota": 5000,
        "smsTopupPerUnitPrice": 0.25,
        "emailTopupPerUnitPrice": 0.05,
        "trialDays": 14,
        "setupFee": 0,
        "maxClinics": 3,
        "maxDoctors": 10,
        "features": [
            "queue_token_management",
            "online_qr_booking",
            "sms_notifications",
            "email_notifications",
        ],
        "customHighlights": ["Predictable monthly billing"],
        "isRecommended": True,
        "status": "active",
        "patientTiers": [],
        "topupPacks": [
            {"channel": "sms", "label": "Starter SMS Pack", "quantity": 500, "price": 120},
            {"channel": "sms", "label": "Growth SMS Pack", "quantity": 2000, "price": 420},
            {"channel": "email", "label": "Email Booster", "quantity": 5000, "price": 199},
        ],
    }

    # 1. Validation: non-monthly billing cycle rejected
    bad_cycle = client.post(
        "/api/plans",
        json={**fixed_payload, "billingCycle": "yearly"},
        headers=headers,
    )
    assert bad_cycle.status_code == 400
    assert bad_cycle.json()["code"] == "INVALID_BILLING_CYCLE"

    # 2. Validation: missing SMS or Email quota rejected
    missing_sms = client.post(
        "/api/plans",
        json={**fixed_payload, "monthlySmsQuota": None},
        headers=headers,
    )
    assert missing_sms.status_code == 400
    assert missing_sms.json()["code"] == "INVALID_QUOTA"

    missing_email = client.post(
        "/api/plans",
        json={**fixed_payload, "monthlyEmailQuota": None},
        headers=headers,
    )
    assert missing_email.status_code == 400
    assert missing_email.json()["code"] == "INVALID_QUOTA"

    # 3. Validation: invalid top-up pack quantity (<1) or negative price rejected
    bad_pack_qty = client.post(
        "/api/plans",
        json={
            **fixed_payload,
            "topupPacks": [{"channel": "sms", "quantity": 0, "price": 100}],
        },
        headers=headers,
    )
    assert bad_pack_qty.status_code in (400, 422)

    bad_pack_price = client.post(
        "/api/plans",
        json={
            **fixed_payload,
            "topupPacks": [{"channel": "email", "quantity": 1000, "price": -10}],
        },
        headers=headers,
    )
    assert bad_pack_price.status_code in (400, 422)

    # 4. Create valid Fixed Monthly plan
    create_res = client.post("/api/plans", json=fixed_payload, headers=headers)
    assert create_res.status_code == 201, create_res.text
    created = create_res.json()["plan"]
    plan_id = created["id"]
    assert created["pricingModel"] == "fixed_monthly_quota"
    assert created["billingCycle"] == "monthly"
    assert created["baseAmount"] == 3499.0
    assert created["monthlySmsQuota"] == 1000
    assert created["monthlyEmailQuota"] == 5000
    assert created["smsTopupPerUnitPrice"] == 0.25
    assert created["emailTopupPerUnitPrice"] == 0.05
    assert created["patientTiers"] == []
    assert len(created["topupPacks"]) == 3
    assert [p["channel"] for p in created["topupPacks"]] == ["sms", "sms", "email"]
    assert created["topupPacks"][0]["quantity"] == 500
    assert created["topupPacks"][0]["price"] == 120.0

    # 5. Admin list filter by pricingModel & summary counts
    fixed_list = client.get("/api/plans?pricingModel=fixed_monthly_quota")
    assert fixed_list.status_code == 200
    fl_body = fixed_list.json()
    assert fl_body["summary"]["fixedMonthly"] >= 1
    assert fl_body["summary"]["perPatientTiered"] >= 3
    assert any(p["id"] == plan_id for p in fl_body["items"])
    assert all(p["pricingModel"] == "fixed_monthly_quota" for p in fl_body["items"])

    tiered_list = client.get("/api/plans?pricingModel=per_patient_tiered")
    assert tiered_list.status_code == 200
    assert all(p["pricingModel"] == "per_patient_tiered" for p in tiered_list.json()["items"])
    assert not any(p["id"] == plan_id for p in tiered_list.json()["items"])

    # 6. Public catalog exposes active Fixed Monthly plan with quotas and top-ups
    pub_res = TestClient(app).get("/api/plans/public")
    assert pub_res.status_code == 200
    pub_plan = next((p for p in pub_res.json()["items"] if p["id"] == plan_id), None)
    assert pub_plan is not None
    assert pub_plan["pricingModel"] == "fixed_monthly_quota"
    assert pub_plan["monthlySmsQuota"] == 1000
    assert pub_plan["monthlyEmailQuota"] == 5000
    assert pub_plan["smsTopupPerUnitPrice"] == 0.25
    assert pub_plan["emailTopupPerUnitPrice"] == 0.05
    assert len(pub_plan["topupPacks"]) == 3

    # 7. Update Fixed Monthly plan quotas, rates, and top-up packs
    upd_payload = {
        **fixed_payload,
        "baseAmount": 3999,
        "monthlySmsQuota": 1500,
        "monthlyEmailQuota": 8000,
        "smsTopupPerUnitPrice": 0.22,
        "emailTopupPerUnitPrice": 0.04,
        "topupPacks": [
            {"channel": "sms", "label": "1K SMS Pack", "quantity": 1000, "price": 210},
            {"channel": "email", "label": "10K Email Pack", "quantity": 10000, "price": 349},
        ],
    }
    upd_res = client.put(f"/api/plans/{plan_id}", json=upd_payload, headers=headers)
    assert upd_res.status_code == 200, upd_res.text
    updated = upd_res.json()["plan"]
    assert updated["baseAmount"] == 3999.0
    assert updated["monthlySmsQuota"] == 1500
    assert updated["monthlyEmailQuota"] == 8000
    assert updated["smsTopupPerUnitPrice"] == 0.22
    assert updated["emailTopupPerUnitPrice"] == 0.04
    assert len(updated["topupPacks"]) == 2

    # 8. Duplicate Fixed Monthly plan preserves model, quotas, rates, and top-up packs
    dup_res = client.post(f"/api/plans/{plan_id}/duplicate", headers=headers)
    assert dup_res.status_code == 201, dup_res.text
    duplicated = dup_res.json()["plan"]
    assert duplicated["id"] != plan_id
    assert duplicated["status"] == "inactive"
    assert duplicated["pricingModel"] == "fixed_monthly_quota"
    assert duplicated["billingCycle"] == "monthly"
    assert duplicated["monthlySmsQuota"] == 1500
    assert duplicated["monthlyEmailQuota"] == 8000
    assert duplicated["smsTopupPerUnitPrice"] == 0.22
    assert duplicated["emailTopupPerUnitPrice"] == 0.04
    assert duplicated["patientTiers"] == []
    assert len(duplicated["topupPacks"]) == 2
    assert duplicated["topupPacks"][0]["label"] == "1K SMS Pack"
    assert duplicated["topupPacks"][1]["quantity"] == 10000


def test_free_plan_seeded_filtering_validation_and_assignment_rejection():
    _cleanup_test_plans()
    client, csrf = _login_client()
    headers = {"X-CSRF-Token": csrf}

    # 1. Seeded Free Plan appears at the top of the catalog with accurate summary counts
    all_res = client.get("/api/plans")
    assert all_res.status_code == 200, all_res.text
    all_body = all_res.json()
    assert all_body["summary"]["freePlan"] >= 1
    assert all_body["summary"]["active"] + all_body["summary"]["inactive"] == all_body["summary"]["total"]
    assert len(all_body["items"]) >= 4

    top_plan = all_body["items"][0]
    assert top_plan["pricingModel"] == "free_plan"
    assert top_plan["name"] == "Free Plan"
    assert top_plan["planCode"] == "DIGIQ-FREE"
    assert top_plan["baseAmount"] == 0.0
    assert top_plan["trialDays"] == 30
    assert top_plan["maxClinics"] == 1
    assert top_plan["maxDoctors"] == 1
    assert top_plan["patientTiers"] == []
    assert top_plan["topupPacks"] == []
    assert "queue_token_management" in top_plan["features"]
    assert "online_qr_booking" in top_plan["features"]
    assert "doctor_portal_scheduling" in top_plan["features"]
    assert "patient_portal" in top_plan["features"]
    assert "email_notifications" in top_plan["features"]
    assert "multi_branch_management" not in top_plan["features"]
    assert "sms_notifications" not in top_plan["features"]
    assert "waba_notifications" not in top_plan["features"]

    # 2. Filter by pricingModel=free_plan returns only Free Plan records
    free_res = client.get("/api/plans?pricingModel=free_plan")
    assert free_res.status_code == 200, free_res.text
    free_items = free_res.json()["items"]
    assert len(free_items) >= 1
    assert all(p["pricingModel"] == "free_plan" for p in free_items)
    assert any(p["id"] == top_plan["id"] for p in free_items)

    # 3. Validation: non-zero baseAmount or setupFee rejected for free_plan
    bad_base = client.post(
        "/api/plans",
        json={
            "name": f"{TEST_PLAN_PREFIX} Paid Free",
            "planCode": "T80-FREE-BAD",
            "description": "Invalid non-zero free plan",
            "targetType": "individual",
            "pricingModel": "free_plan",
            "billingCycle": "monthly",
            "baseAmount": 499,
            "trialDays": 30,
            "setupFee": 0,
            "maxClinics": 1,
            "maxDoctors": 1,
            "features": ["queue_token_management"],
            "customHighlights": [],
            "isRecommended": False,
            "status": "active",
            "patientTiers": [],
            "topupPacks": [],
        },
        headers=headers,
    )
    assert bad_base.status_code == 400
    assert bad_base.json()["code"] == "INVALID_FREE_PLAN_PRICE"

    bad_setup = client.post(
        "/api/plans",
        json={
            "name": f"{TEST_PLAN_PREFIX} Paid Setup Free",
            "planCode": "T80-FREE-SETUP",
            "description": "Invalid setup fee on free plan",
            "targetType": "individual",
            "pricingModel": "free_plan",
            "billingCycle": "monthly",
            "baseAmount": 0,
            "trialDays": 30,
            "setupFee": 100,
            "maxClinics": 1,
            "maxDoctors": 1,
            "features": ["queue_token_management"],
            "customHighlights": [],
            "isRecommended": False,
            "status": "active",
            "patientTiers": [],
            "topupPacks": [],
        },
        headers=headers,
    )
    assert bad_setup.status_code == 400
    assert bad_setup.json()["code"] == "INVALID_FREE_PLAN_PRICE"

    # 4. Updating a free_plan's accessible modules and description works without tiers/quotas
    orig_desc = top_plan["description"]
    orig_features = list(top_plan["features"])
    upd_payload = {
        "name": top_plan["name"],
        "planCode": top_plan["planCode"],
        "description": "Updated Free Plan description for trial visibility.",
        "targetType": top_plan["targetType"],
        "pricingModel": "free_plan",
        "billingCycle": "monthly",
        "baseAmount": 0,
        "monthlySmsQuota": None,
        "monthlyEmailQuota": None,
        "smsTopupPerUnitPrice": None,
        "emailTopupPerUnitPrice": None,
        "trialDays": 30,
        "setupFee": 0,
        "maxClinics": 1,
        "maxDoctors": 1,
        "features": sorted(set(orig_features + ["analytics_reports_export"])),
        "customHighlights": list(top_plan["customHighlights"]),
        "isRecommended": False,
        "status": top_plan["status"],
        "patientTiers": [],
        "topupPacks": [],
    }
    try:
        upd_res = client.put(f"/api/plans/{top_plan['id']}", json=upd_payload, headers=headers)
        assert upd_res.status_code == 200, upd_res.text
        updated = upd_res.json()["plan"]
        assert updated["description"] == "Updated Free Plan description for trial visibility."
        assert "analytics_reports_export" in updated["features"]
        assert updated["patientTiers"] == []
        assert updated["topupPacks"] == []
    finally:
        # Restore original seeded Free Plan values
        client.put(
            f"/api/plans/{top_plan['id']}",
            json={
                **upd_payload,
                "description": orig_desc,
                "features": orig_features,
            },
            headers=headers,
        )

    # 5. Free Plan cannot be duplicated
    dup_free = client.post(f"/api/plans/{top_plan['id']}/duplicate", headers=headers)
    assert dup_free.status_code == 400, dup_free.text
    assert dup_free.json()["code"] == "FREE_PLAN_NOT_DUPLICABLE"

    # 6. Free Plan cannot be assigned as a paid clinic subscription or requested via support tickets
    clinics_res = client.get("/api/clinics?limit=1")
    assert clinics_res.status_code == 200
    clinic_items = clinics_res.json().get("items") or []
    if clinic_items:
        clinic_id = clinic_items[0]["id"]
        assign_res = client.put(
            f"/api/clinics/{clinic_id}/plan",
            json={"planId": top_plan["id"]},
            headers=headers,
        )
        assert assign_res.status_code == 400, assign_res.text
        assert assign_res.json()["code"] == "FREE_PLAN_NOT_ASSIGNABLE"

        from app.models import ClinicRegistration, SupportTicket
        from app.services.support_ticket_service import (
            SupportTicketError,
            assign_admin_ticket_plan,
            create_clinic_system_ticket,
        )

        db = SessionLocal()
        try:
            clinic_obj = db.get(ClinicRegistration, clinic_id)
            admin_obj = db.scalar(select(AdminUser).where(AdminUser.role_id == 1))
            if clinic_obj is not None:
                with pytest.raises(SupportTicketError) as req_exc:
                    create_clinic_system_ticket(
                        db,
                        clinic=clinic_obj,
                        category_key="onboarding_billing",
                        subject="Request Free Plan",
                        description="Attempting to request built-in Free Plan.",
                        requested_plan_id_raw=top_plan["id"],
                    )
                assert req_exc.value.code == "FREE_PLAN_NOT_ASSIGNABLE"

                if admin_obj is not None:
                    ticket = SupportTicket(
                        ticket_number=f"TKT-FREE-{secrets.token_hex(4).upper()}",
                        requester_type="clinic",
                        target_type="system",
                        requester_clinic_id=clinic_obj.id,
                        category_key="onboarding_billing",
                        category_label="Onboarding / Billing",
                        subject="Test Free Plan Guard",
                        description="Test guard for assign_admin_ticket_plan.",
                        status="open",
                    )
                    db.add(ticket)
                    db.flush()
                    with pytest.raises(SupportTicketError) as assign_exc:
                        assign_admin_ticket_plan(
                            db,
                            admin_user=admin_obj,
                            ticket_id_raw=str(ticket.id),
                            plan_id=top_plan["id"],
                        )
                    assert assign_exc.value.code == "FREE_PLAN_NOT_ASSIGNABLE"
                    db.rollback()
        finally:
            db.close()
