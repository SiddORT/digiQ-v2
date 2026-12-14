"""
Automated tests for the operational data purge CLI (app.cli.purge_operational_data).

All database purge execution tests run inside isolated transactions that are
rolled back unconditionally so shared development data is never mutated.
"""

from __future__ import annotations

import io
import secrets
import sys
from pathlib import Path

import pytest
from sqlalchemy import text

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app.models  # noqa: E402, F401
from app.cli import purge_operational_data as purge_cli  # noqa: E402
from app.database import Base, engine  # noqa: E402
from app.models import (  # noqa: E402
    ClinicRegistration,
    FeedbackEntry,
    PatientAccount,
    SupportTicket,
    WebsiteEnquiry,
)


class _FakeTTYStringIO(io.StringIO):
    def __init__(self, initial_value: str = "", *, tty: bool = True) -> None:
        super().__init__(initial_value)
        self._tty = tty

    def isatty(self) -> bool:
        return self._tty


def _count_table(conn, table_name: str) -> int:
    quoted = conn.dialect.identifier_preparer.quote(table_name)
    return int(conn.execute(text(f"SELECT COUNT(*) FROM {quoted}")).scalar_one())


def test_every_sqlalchemy_model_table_is_explicitly_classified():
    model_tables = set(Base.metadata.tables.keys())
    preserved = set(purge_cli.PRESERVED_TABLES)
    operational = set(purge_cli.OPERATIONAL_TABLES)

    # No duplicates in either list
    assert len(preserved) == len(purge_cli.PRESERVED_TABLES)
    assert len(operational) == len(purge_cli.OPERATIONAL_TABLES)

    # Zero overlap between preserved and operational
    assert preserved.isdisjoint(operational), (
        f"Tables listed in both preserved and operational: {sorted(preserved & operational)}"
    )

    # Complete coverage of Base.metadata.tables
    unclassified = model_tables - (preserved | operational)
    unknown = (preserved | operational) - model_tables
    assert not unclassified, f"Unclassified SQLAlchemy model tables: {sorted(unclassified)}"
    assert not unknown, f"Classified tables missing from SQLAlchemy metadata: {sorted(unknown)}"

    # alembic_version is explicitly preserved and never targeted
    assert "alembic_version" in purge_cli.NON_MODEL_PRESERVED_TABLES
    for include_audit in (False, True):
        targets, kept = purge_cli.resolve_target_tables(include_audit_logs=include_audit)
        assert "alembic_version" not in targets
        assert "alembic_version" in kept


def test_resolve_target_tables_flags():
    default_targets, default_preserved = purge_cli.resolve_target_tables()
    assert set(default_targets) == set(purge_cli.OPERATIONAL_TABLES)
    assert "admin_audit_logs" in default_preserved
    assert "admin_audit_logs" not in default_targets

    audit_targets, audit_preserved = purge_cli.resolve_target_tables(include_audit_logs=True)
    assert "admin_audit_logs" in audit_targets
    assert "admin_audit_logs" not in audit_preserved

    kept_targets, kept_preserved = purge_cli.resolve_target_tables(
        keep_enquiries=True,
        keep_support=True,
        keep_feedback=True,
    )
    for table in purge_cli.ENQUIRY_TABLES + purge_cli.SUPPORT_TABLES + purge_cli.FEEDBACK_TABLES:
        assert table not in kept_targets
        assert table in kept_preserved
    assert set(kept_targets) == set(purge_cli.CORE_OPERATIONAL_TABLES)


def test_dry_run_prints_counts_and_makes_no_changes():
    with engine.connect() as conn:
        before_plan = purge_cli.build_purge_plan(conn)

    stdout = io.StringIO()
    stderr = io.StringIO()
    code = purge_cli.main(
        ["--dry-run"],
        stdout=stdout,
        stderr=stderr,
    )

    assert code == 0
    assert stderr.getvalue() == ""
    output = stdout.getvalue()
    assert "DRY RUN" in output
    assert "TOTAL" in output
    assert "alembic_version" in output
    assert "clinic_registrations" in output

    # Even with --yes alongside --dry-run, no modifications occur
    stdout2 = io.StringIO()
    stderr2 = io.StringIO()
    code2 = purge_cli.main(["--dry-run", "--yes"], stdout=stdout2, stderr=stderr2)
    assert code2 == 0

    with engine.connect() as conn:
        after_plan = purge_cli.build_purge_plan(conn)
    assert after_plan.row_counts == before_plan.row_counts


def test_non_interactive_without_yes_aborts_without_modifying_data():
    with engine.connect() as conn:
        before_plan = purge_cli.build_purge_plan(conn)

    stdin = _FakeTTYStringIO("", tty=False)
    stdout = io.StringIO()
    stderr = io.StringIO()

    code = purge_cli.main([], stdin=stdin, stdout=stdout, stderr=stderr)

    assert code == 1
    assert "--yes" in stderr.getvalue()

    with engine.connect() as conn:
        after_plan = purge_cli.build_purge_plan(conn)
    assert after_plan.row_counts == before_plan.row_counts


def test_interactive_wrong_confirmation_aborts_without_modifying_data():
    with engine.connect() as conn:
        before_plan = purge_cli.build_purge_plan(conn)

    stdin = _FakeTTYStringIO("yes\n", tty=True)
    stdout = io.StringIO()
    stderr = io.StringIO()

    code = purge_cli.main([], stdin=stdin, stdout=stdout, stderr=stderr)

    assert code == 1
    assert "ABORTED" in stderr.getvalue()
    assert purge_cli.CONFIRMATION_PHRASE in stdout.getvalue()

    with engine.connect() as conn:
        after_plan = purge_cli.build_purge_plan(conn)
    assert after_plan.row_counts == before_plan.row_counts


def test_interactive_matching_confirmation_invokes_purge(monkeypatch):
    called = {"count": 0}

    def _fake_execute_purge(conn, **kwargs):
        called["count"] += 1
        plan = purge_cli.build_purge_plan(conn, **kwargs)
        return purge_cli.PurgeResult(
            plan=plan,
            purged_tables=plan.present_tables,
            strategy="truncate",
        )

    monkeypatch.setattr(purge_cli, "execute_purge", _fake_execute_purge)

    stdin = _FakeTTYStringIO(f"{purge_cli.CONFIRMATION_PHRASE}\n", tty=True)
    stdout = io.StringIO()
    stderr = io.StringIO()

    code = purge_cli.main([], stdin=stdin, stdout=stdout, stderr=stderr)

    assert code == 0
    assert called["count"] == 1
    assert "SUCCESS:" in stdout.getvalue()
    assert stderr.getvalue() == ""


def test_execute_purge_truncates_operational_and_preserves_system_tables_in_rollback():
    with engine.connect() as conn:
        before_snapshot = {
            t: _count_table(conn, t)
            for t in ("clinic_registrations", "admin_users", "admin_roles", "doctor_specializations")
        }

    with engine.connect() as conn:
        trans = conn.begin()
        try:
            preserved_before = {
                t: _count_table(conn, t)
                for t in purge_cli.NON_MODEL_PRESERVED_TABLES + purge_cli.PRESERVED_TABLES
            }

            # Ensure at least one operational row exists before purging
            suffix = secrets.token_hex(4)
            conn.execute(
                ClinicRegistration.__table__.insert().values(
                    phone=f"+9199{secrets.randbelow(10**8):08d}",
                    email=f"purge-test-{suffix}@example.com",
                    clinic_name=f"Purge Test Clinic {suffix}",
                    slug=f"purge-test-clinic-{suffix}",
                    clinic_type="individual",
                    password_hash="not-a-real-hash",
                    status="active",
                )
            )
            assert _count_table(conn, "clinic_registrations") >= 1

            result = purge_cli.execute_purge(conn)
            assert result.strategy == "truncate"
            assert set(result.purged_tables) == set(purge_cli.OPERATIONAL_TABLES)

            for op_table in purge_cli.OPERATIONAL_TABLES:
                assert _count_table(conn, op_table) == 0, f"Expected {op_table} to be empty"

            for kept_table, expected_count in preserved_before.items():
                assert _count_table(conn, kept_table) == expected_count, (
                    f"Preserved table {kept_table} changed during purge"
                )
        finally:
            trans.rollback()

    # Confirm shared dev DB was completely untouched after rollback
    with engine.connect() as conn:
        after_snapshot = {t: _count_table(conn, t) for t in before_snapshot}
    assert after_snapshot == before_snapshot


def test_execute_purge_include_audit_logs_and_keep_enquiries_in_rollback():
    with engine.connect() as conn:
        trans = conn.begin()
        try:
            suffix = secrets.token_hex(4)
            conn.execute(
                WebsiteEnquiry.__table__.insert().values(
                    enquiry_number=f"ENQ-PURGE-{suffix}",
                    full_name="Test Enquirer",
                    email=f"enq-{suffix}@example.com",
                    inquiry_type="demo",
                    message="Checking keep-enquiries flag.",
                )
            )
            enquiries_before = _count_table(conn, "website_enquiries")
            admin_users_before = _count_table(conn, "admin_users")

            result = purge_cli.execute_purge(
                conn,
                include_audit_logs=True,
                keep_enquiries=True,
            )

            assert result.strategy == "truncate"
            assert _count_table(conn, "admin_audit_logs") == 0
            assert _count_table(conn, "clinic_registrations") == 0
            assert _count_table(conn, "website_enquiries") == enquiries_before
            assert _count_table(conn, "admin_users") == admin_users_before
        finally:
            trans.rollback()


def test_execute_purge_keep_support_and_feedback_preserves_rows_and_detaches_fks():
    with engine.connect() as conn:
        trans = conn.begin()
        try:
            suffix = secrets.token_hex(4)
            clinic_id = conn.execute(
                ClinicRegistration.__table__.insert()
                .values(
                    phone=f"+9198{secrets.randbelow(10**8):08d}",
                    email=f"keep-fk-{suffix}@example.com",
                    clinic_name=f"Keep FK Clinic {suffix}",
                    slug=f"keep-fk-clinic-{suffix}",
                    clinic_type="individual",
                    password_hash="not-a-real-hash",
                    status="active",
                )
                .returning(ClinicRegistration.id)
            ).scalar_one()

            patient_id = conn.execute(
                PatientAccount.__table__.insert()
                .values(
                    phone=f"+9197{secrets.randbelow(10**8):08d}",
                    full_name="Keep FK Patient",
                    status="active",
                )
                .returning(PatientAccount.id)
            ).scalar_one()

            ticket_id = conn.execute(
                SupportTicket.__table__.insert()
                .values(
                    ticket_number=f"SUP-PURGE-{suffix}",
                    requester_type="patient",
                    target_type="clinic",
                    category_key="general",
                    category_label="General",
                    subject="Preserve me",
                    description="Should survive --keep-support",
                    requester_patient_id=patient_id,
                    target_clinic_id=clinic_id,
                )
                .returning(SupportTicket.id)
            ).scalar_one()

            feedback_id = conn.execute(
                FeedbackEntry.__table__.insert()
                .values(
                    author_role="patient",
                    patient_id=patient_id,
                    clinic_id=clinic_id,
                    author_name="Keep FK Patient",
                    rating=5,
                    comment="Should survive --keep-feedback",
                )
                .returning(FeedbackEntry.id)
            ).scalar_one()

            result = purge_cli.execute_purge(conn, keep_support=True, keep_feedback=True)

            assert result.strategy == "delete"
            assert _count_table(conn, "clinic_registrations") == 0
            assert _count_table(conn, "patient_accounts") == 0

            kept_ticket = conn.execute(
                text(
                    "SELECT requester_patient_id, target_clinic_id FROM support_tickets WHERE id = :id"
                ),
                {"id": ticket_id},
            ).one()
            assert kept_ticket.requester_patient_id is None
            assert kept_ticket.target_clinic_id is None

            kept_feedback = conn.execute(
                text("SELECT patient_id, clinic_id FROM feedback_entries WHERE id = :id"),
                {"id": feedback_id},
            ).one()
            assert kept_feedback.patient_id is None
            assert kept_feedback.clinic_id is None
        finally:
            trans.rollback()


def test_older_vps_schema_skips_missing_operational_tables():
    simulated_missing = (
        "clinic_trial_milestone_dispatches",
        "clinic_monthly_messaging_usage",
        "clinic_messaging_topup_credits",
        "front_desk_sessions",
    )

    with engine.connect() as conn:
        trans = conn.begin()
        try:
            # PostgreSQL DDL is transactional: dropping inside a rolled-back transaction
            # faithfully simulates an older VPS schema without mutating the dev DB.
            for table_name in simulated_missing:
                conn.execute(text(f"DROP TABLE {table_name}"))

            plan = purge_cli.build_purge_plan(conn)
            assert set(plan.missing_tables) == set(simulated_missing)
            for missing_name in simulated_missing:
                assert missing_name not in plan.present_tables
                assert missing_name not in plan.row_counts

            report = purge_cli.format_plan_report(plan, dry_run=True)
            assert "Skipped tables not present in this schema" in report

            # Truncate only the present tables; should not crash when newer tables are absent
            result = purge_cli.execute_purge(conn)
            assert result.strategy == "truncate"
            assert set(result.purged_tables).isdisjoint(simulated_missing)
            assert _count_table(conn, "clinic_registrations") == 0
        finally:
            trans.rollback()

    # Verify transactional DDL rollback restored every dropped table
    with engine.connect() as conn:
        existing = purge_cli._get_existing_tables(conn)
        for table_name in simulated_missing:
            assert table_name in existing
