"""
Operational data purge CLI for DigiQ (VPS / staging maintenance).

Safely wipes operational data (clinics, branches, front desk users, doctors,
schedules, patients, bookings, queues, communication logs, notifications,
messaging usage/credits, support tickets, feedback, and website enquiries)
while preserving Super Admin accounts, RBAC roles/permissions/sessions,
communication gateway settings, templates, doctor specializations, subscription
plans, and alembic_version.

Always take a database backup before purging data on a VPS or staging server.

Usage (run from artifacts/api-server/backend with DATABASE_URL configured):
  1. Take a PostgreSQL backup first:
       pg_dump "$DATABASE_URL" > "digiq_backup_$(date +%Y%m%d_%H%M%S).sql"

  2. Preview row counts without modifying any data (--dry-run):
       python3 -m app.cli.purge_operational_data --dry-run

  3. Interactive purge (prompts for confirmation phrase):
       python3 -m app.cli.purge_operational_data

  4. Non-interactive purge (scripts / SSH automation):
       python3 -m app.cli.purge_operational_data --yes

  5. Optional flags:
       # Also clear admin_audit_logs (preserved by default)
       python3 -m app.cli.purge_operational_data --include-audit-logs --yes

       # Preserve specific non-core operational groups
       python3 -m app.cli.purge_operational_data --keep-enquiries --keep-support --keep-feedback --yes
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TextIO

from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection, Engine

import app.models  # noqa: F401 - ensure all SQLAlchemy models are registered on Base.metadata
from app.database import Base, engine as default_engine

CONFIRMATION_PHRASE = "PURGE OPERATIONAL DATA"
OPTIONAL_AUDIT_TABLE = "admin_audit_logs"
NON_MODEL_PRESERVED_TABLES: tuple[str, ...] = ("alembic_version",)

# System, RBAC, configuration, and reference tables preserved by default.
# Every table registered on Base.metadata MUST appear in either PRESERVED_TABLES
# or OPERATIONAL_TABLES (enforced by automated tests).
PRESERVED_TABLES: tuple[str, ...] = (
    "admin_roles",
    "admin_role_permissions",
    "admin_users",
    "admin_email_tokens",
    "admin_sessions",
    "admin_login_attempts",
    "admin_audit_logs",
    "communication_channel_settings",
    "communication_templates",
    "doctor_specializations",
    "subscription_plans",
    "subscription_plan_patient_tiers",
    "subscription_plan_topup_packs",
)

# Core operational tables always targeted by a purge.
CORE_OPERATIONAL_TABLES: tuple[str, ...] = (
    "admin_role_clinics",
    "clinic_registrations",
    "clinic_sessions",
    "clinic_auth_challenges",
    "clinic_registration_otp_challenges",
    "clinic_branches",
    "clinic_opd_rooms",
    "clinic_trial_milestone_dispatches",
    "clinic_plan_expiry_milestone_dispatches",
    "clinic_monthly_messaging_usage",
    "clinic_plan_usage_history",
    "clinic_messaging_topup_credits",
    "front_desk_users",
    "front_desk_doctor_assignments",
    "front_desk_sessions",
    "doctor_accounts",
    "doctor_sessions",
    "doctor_auth_challenges",
    "clinic_doctors",
    "clinic_doctor_branch_mappings",
    "clinic_doctor_slots",
    "clinic_doctor_unavailabilities",
    "patient_accounts",
    "patient_sessions",
    "patient_otp_challenges",
    "queue_bookings",
    "queue_sessions",
    "communication_logs",
    "in_app_notifications",
    "daily_summary_dispatches",
)

# Non-core operational groups that can be selectively preserved via CLI flags.
ENQUIRY_TABLES: tuple[str, ...] = (
    "website_enquiries",
    "website_enquiry_replies",
)

SUPPORT_TABLES: tuple[str, ...] = (
    "support_tickets",
    "support_ticket_replies",
)

FEEDBACK_TABLES: tuple[str, ...] = (
    "feedback_entries",
    "feedback_prompt_states",
)

OPERATIONAL_TABLES: tuple[str, ...] = (
    CORE_OPERATIONAL_TABLES + ENQUIRY_TABLES + SUPPORT_TABLES + FEEDBACK_TABLES
)

# Nullable foreign-key columns on selectively-kept operational tables that
# reference core operational tables. When a group is kept (--keep-support or
# --keep-feedback), these columns are nulled before deleting core tables so
# ON DELETE CASCADE does not wipe the kept rows and FK constraints stay valid.
KEPT_TABLE_DETACH_FK_COLUMNS: dict[str, tuple[str, ...]] = {
    "support_tickets": (
        "requester_patient_id",
        "requester_clinic_id",
        "requester_branch_id",
        "target_clinic_id",
        "target_branch_id",
        "booking_id",
    ),
    "feedback_entries": (
        "patient_id",
        "clinic_id",
        "branch_id",
        "doctor_account_id",
        "clinic_doctor_id",
        "booking_id",
    ),
    "feedback_prompt_states": (
        "clinic_id",
        "branch_id",
        "doctor_account_id",
    ),
}

_ALL_ALLOWED_PURGE_TABLES: frozenset[str] = frozenset(OPERATIONAL_TABLES) | {OPTIONAL_AUDIT_TABLE}


@dataclass(frozen=True)
class PurgePlan:
    target_tables: tuple[str, ...]
    present_tables: tuple[str, ...]
    missing_tables: tuple[str, ...]
    preserved_tables: tuple[str, ...]
    row_counts: dict[str, int]
    total_rows: int


@dataclass(frozen=True)
class PurgeResult:
    plan: PurgePlan
    purged_tables: tuple[str, ...]
    strategy: str  # "truncate" | "delete" | "noop"


def resolve_target_tables(
    *,
    include_audit_logs: bool = False,
    keep_enquiries: bool = False,
    keep_support: bool = False,
    keep_feedback: bool = False,
) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """Return (target_tables, preserved_tables) for the given flag combination."""
    targets: list[str] = list(CORE_OPERATIONAL_TABLES)
    preserved: list[str] = list(NON_MODEL_PRESERVED_TABLES) + [
        t for t in PRESERVED_TABLES if not (include_audit_logs and t == OPTIONAL_AUDIT_TABLE)
    ]

    if keep_enquiries:
        preserved.extend(ENQUIRY_TABLES)
    else:
        targets.extend(ENQUIRY_TABLES)

    if keep_support:
        preserved.extend(SUPPORT_TABLES)
    else:
        targets.extend(SUPPORT_TABLES)

    if keep_feedback:
        preserved.extend(FEEDBACK_TABLES)
    else:
        targets.extend(FEEDBACK_TABLES)

    if include_audit_logs:
        targets.append(OPTIONAL_AUDIT_TABLE)

    return tuple(targets), tuple(preserved)


def _quote_ident(conn: Connection, identifier: str) -> str:
    return conn.dialect.identifier_preparer.quote(identifier)


def _get_existing_tables(conn: Connection, schema: str = "public") -> set[str]:
    return set(inspect(conn).get_table_names(schema=schema))


def build_purge_plan(
    conn: Connection,
    *,
    include_audit_logs: bool = False,
    keep_enquiries: bool = False,
    keep_support: bool = False,
    keep_feedback: bool = False,
    schema: str = "public",
) -> PurgePlan:
    """Inspect existing database tables and count rows in every targeted table."""
    target_tables, preserved_tables = resolve_target_tables(
        include_audit_logs=include_audit_logs,
        keep_enquiries=keep_enquiries,
        keep_support=keep_support,
        keep_feedback=keep_feedback,
    )
    existing = _get_existing_tables(conn, schema=schema)

    present: list[str] = []
    missing: list[str] = []
    row_counts: dict[str, int] = {}

    for table_name in target_tables:
        if table_name not in _ALL_ALLOWED_PURGE_TABLES:
            raise ValueError(f"Refusing to target non-allowlisted table: {table_name}")
        if table_name in existing:
            present.append(table_name)
            quoted = _quote_ident(conn, table_name)
            count = conn.execute(text(f"SELECT COUNT(*) FROM {quoted}")).scalar_one()
            row_counts[table_name] = int(count)
        else:
            missing.append(table_name)

    total_rows = sum(row_counts.values())
    return PurgePlan(
        target_tables=target_tables,
        present_tables=tuple(present),
        missing_tables=tuple(missing),
        preserved_tables=preserved_tables,
        row_counts=row_counts,
        total_rows=total_rows,
    )


def _reverse_dependency_order(table_names: Sequence[str]) -> list[str]:
    """Order tables child-before-parent using SQLAlchemy metadata dependencies."""
    target_set = set(table_names)
    ordered = [
        t.name
        for t in reversed(Base.metadata.sorted_tables)
        if t.name in target_set
    ]
    seen = set(ordered)
    for name in table_names:
        if name not in seen:
            ordered.append(name)
    return ordered


def _reset_owned_sequences(conn: Connection, table_names: Sequence[str], schema: str = "public") -> None:
    """Reset any serial/identity sequences owned by the given tables."""
    if not table_names:
        return
    rows = conn.execute(
        text(
            """
            SELECT s.relname AS seq_name
            FROM pg_class s
            JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
            JOIN pg_class t ON t.oid = d.refobjid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            WHERE s.relkind = 'S'
              AND n.nspname = :schema_name
              AND t.relname = ANY(:table_names)
            """
        ),
        {"schema_name": schema, "table_names": list(table_names)},
    ).all()
    for (seq_name,) in rows:
        quoted_seq = _quote_ident(conn, seq_name)
        conn.execute(text(f"ALTER SEQUENCE {quoted_seq} RESTART"))


def execute_purge(
    conn: Connection,
    *,
    include_audit_logs: bool = False,
    keep_enquiries: bool = False,
    keep_support: bool = False,
    keep_feedback: bool = False,
    schema: str = "public",
) -> PurgeResult:
    """
    Execute the operational data purge using the caller's active transaction on `conn`.

    When no kept table holds a foreign key referencing a targeted table, executes
    a single `TRUNCATE TABLE ... RESTART IDENTITY` statement (without CASCADE so
    PostgreSQL enforces that no preserved table is touched).

    When `--keep-support` or `--keep-feedback` preserves tables that hold nullable
    foreign keys to core operational tables, detaches those nullable FKs and
    deletes targeted rows in reverse dependency order within the same transaction,
    resetting any owned identity sequences.
    """
    plan = build_purge_plan(
        conn,
        include_audit_logs=include_audit_logs,
        keep_enquiries=keep_enquiries,
        keep_support=keep_support,
        keep_feedback=keep_feedback,
        schema=schema,
    )

    if not plan.present_tables:
        return PurgeResult(plan=plan, purged_tables=(), strategy="noop")

    existing = _get_existing_tables(conn, schema=schema)
    kept_tables_with_fks = [
        table_name
        for table_name in KEPT_TABLE_DETACH_FK_COLUMNS
        if table_name in plan.preserved_tables and table_name in existing
    ]

    if not kept_tables_with_fks:
        quoted_tables = ", ".join(_quote_ident(conn, name) for name in plan.present_tables)
        conn.execute(text(f"TRUNCATE TABLE {quoted_tables} RESTART IDENTITY"))
        return PurgeResult(plan=plan, purged_tables=plan.present_tables, strategy="truncate")

    inspector = inspect(conn)
    for kept_table in kept_tables_with_fks:
        existing_cols = {col["name"] for col in inspector.get_columns(kept_table, schema=schema)}
        cols_to_null = [
            col for col in KEPT_TABLE_DETACH_FK_COLUMNS[kept_table] if col in existing_cols
        ]
        if not cols_to_null:
            continue
        quoted_table = _quote_ident(conn, kept_table)
        set_clause = ", ".join(f"{_quote_ident(conn, col)} = NULL" for col in cols_to_null)
        where_clause = " OR ".join(f"{_quote_ident(conn, col)} IS NOT NULL" for col in cols_to_null)
        conn.execute(text(f"UPDATE {quoted_table} SET {set_clause} WHERE {where_clause}"))

    ordered_tables = _reverse_dependency_order(plan.present_tables)
    for table_name in ordered_tables:
        quoted = _quote_ident(conn, table_name)
        conn.execute(text(f"DELETE FROM {quoted}"))

    _reset_owned_sequences(conn, ordered_tables, schema=schema)
    return PurgeResult(plan=plan, purged_tables=tuple(ordered_tables), strategy="delete")


def format_plan_report(plan: PurgePlan, *, dry_run: bool) -> str:
    mode_label = "DRY RUN (no data will be modified)" if dry_run else "PURGE PLAN"
    lines: list[str] = [
        f"=== DigiQ Operational Data Purge — {mode_label} ===",
        "",
        "Targeted operational tables present in database:",
    ]

    if plan.present_tables:
        width = max(len(t) for t in plan.present_tables)
        for table_name in plan.present_tables:
            count = plan.row_counts[table_name]
            lines.append(f"  {table_name:<{width}}  {count:>10,d} rows")
        lines.append(f"  {'-' * width}  {'-' * 15}")
        lines.append(
            f"  {'TOTAL':<{width}}  {plan.total_rows:>10,d} rows across {len(plan.present_tables)} table(s)"
        )
    else:
        lines.append("  (none of the targeted operational tables exist in this database)")

    if plan.missing_tables:
        lines.append("")
        lines.append(
            f"Skipped tables not present in this schema ({len(plan.missing_tables)}): "
            + ", ".join(plan.missing_tables)
        )

    lines.append("")
    lines.append(
        f"Preserved tables ({len(plan.preserved_tables)}): " + ", ".join(plan.preserved_tables)
    )
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Purge operational data from the DigiQ database while preserving "
            "Super Admin accounts, RBAC roles, communication settings/templates, "
            "specializations, and subscription plans."
        )
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print per-table row counts and totals without modifying any data.",
    )
    parser.add_argument(
        "--yes",
        action="store_true",
        help="Skip interactive confirmation prompt (required for non-interactive runs).",
    )
    parser.add_argument(
        "--include-audit-logs",
        action="store_true",
        help="Also purge admin_audit_logs (preserved by default).",
    )
    parser.add_argument(
        "--keep-enquiries",
        action="store_true",
        help="Preserve website_enquiries and website_enquiry_replies.",
    )
    parser.add_argument(
        "--keep-support",
        action="store_true",
        help="Preserve support_tickets and support_ticket_replies.",
    )
    parser.add_argument(
        "--keep-feedback",
        action="store_true",
        help="Preserve feedback_entries and feedback_prompt_states.",
    )
    return parser


def _confirm_execution(
    *,
    yes: bool,
    stdin: TextIO,
    stdout: TextIO,
    stderr: TextIO,
) -> bool:
    if yes:
        return True

    if not stdin.isatty():
        print(
            "ERROR: Refusing to purge in a non-interactive terminal without --yes. "
            "Run with --dry-run to preview or pass --yes to confirm.",
            file=stderr,
        )
        return False

    print("", file=stdout)
    print(
        f"WARNING: This will permanently delete all rows in the targeted operational tables above.",
        file=stdout,
    )
    print(f"Type '{CONFIRMATION_PHRASE}' to continue, or anything else to abort: ", end="", file=stdout, flush=True)
    try:
        response = stdin.readline()
    except KeyboardInterrupt:
        print("\nABORTED: Cancelled by user.", file=stderr)
        return False

    if response.strip() != CONFIRMATION_PHRASE:
        print("ABORTED: Confirmation phrase did not match. No data was modified.", file=stderr)
        return False
    return True


def main(
    argv: Sequence[str] | None = None,
    *,
    db_engine: Engine | None = None,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
    stderr: TextIO | None = None,
) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)

    active_engine = db_engine or default_engine
    in_stream = stdin if stdin is not None else sys.stdin
    out_stream = stdout if stdout is not None else sys.stdout
    err_stream = stderr if stderr is not None else sys.stderr

    try:
        with active_engine.connect() as conn:
            plan = build_purge_plan(
                conn,
                include_audit_logs=args.include_audit_logs,
                keep_enquiries=args.keep_enquiries,
                keep_support=args.keep_support,
                keep_feedback=args.keep_feedback,
            )
    except Exception as exc:
        print(f"ERROR: Failed to inspect database: {exc}", file=err_stream)
        return 1

    print(format_plan_report(plan, dry_run=args.dry_run), file=out_stream)

    if args.dry_run:
        return 0

    if not _confirm_execution(
        yes=args.yes,
        stdin=in_stream,
        stdout=out_stream,
        stderr=err_stream,
    ):
        return 1

    try:
        with active_engine.begin() as conn:
            result = execute_purge(
                conn,
                include_audit_logs=args.include_audit_logs,
                keep_enquiries=args.keep_enquiries,
                keep_support=args.keep_support,
                keep_feedback=args.keep_feedback,
            )
    except Exception as exc:
        print(f"ERROR: Purge transaction failed and was rolled back: {exc}", file=err_stream)
        return 1

    print(
        f"\nSUCCESS: Purged {result.plan.total_rows:,d} row(s) across "
        f"{len(result.purged_tables)} operational table(s) in a single transaction.",
        file=out_stream,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
