"""
Secure one-time backend provisioning script for the DigiQ Super Admin account.

Usage:
  1. Using environment variable (recommended for automated/CI provisioning):
       DIGIQ_SUPERADMIN_PASSWORD="<strong-password>" python3 -m app.cli.provision_superadmin

  2. Interactive secure prompt (no shell history exposure):
       python3 -m app.cli.provision_superadmin

  3. Generate a one-time cryptographically strong password and print it once:
       python3 -m app.cli.provision_superadmin --generate

  4. Rotate password for the existing Super Admin account:
       DIGIQ_SUPERADMIN_PASSWORD="<new-strong-password>" python3 -m app.cli.provision_superadmin --rotate-password
"""

import argparse
import getpass
import os
import secrets
import string
import sys
from sqlalchemy import select

from app.database import SessionLocal
from app.models import AdminRole, AdminUser, utcnow
from app.security import hash_password, validate_password_strength
from app.services.audit_service import record_audit_log

SUPERADMIN_EMAIL = "admin@digi-q.in"
SUPERADMIN_ROLE_ID = 1
SUPERADMIN_ROLE_NAME = "superadmin"
SUPERADMIN_DEFAULT_NAME = "DigiQ Super Admin"


def _generate_strong_password(length: int = 20) -> str:
    alphabet_upper = string.ascii_uppercase
    alphabet_lower = string.ascii_lowercase
    alphabet_digits = string.digits
    alphabet_special = "!@#$%^&*()-_=+"
    all_chars = alphabet_upper + alphabet_lower + alphabet_digits + alphabet_special

    chars = [
        secrets.choice(alphabet_upper),
        secrets.choice(alphabet_lower),
        secrets.choice(alphabet_digits),
        secrets.choice(alphabet_special),
    ] + [secrets.choice(all_chars) for _ in range(length - 4)]

    # Cryptographically secure Fisher-Yates shuffle
    for i in range(len(chars) - 1, 0, -1):
        j = secrets.randbelow(i + 1)
        chars[i], chars[j] = chars[j], chars[i]
    return "".join(chars)


def _resolve_password(generate: bool) -> tuple[str, bool]:
    if generate:
        return _generate_strong_password(), True

    env_password = os.getenv("DIGIQ_SUPERADMIN_PASSWORD")
    if env_password:
        return env_password, False

    if sys.stdin.isatty():
        pwd = getpass.getpass("Enter Super Admin password (min 12 chars, mixed case, digit, symbol): ")
        confirm = getpass.getpass("Confirm Super Admin password: ")
        if pwd != confirm:
            print("ERROR: Passwords do not match.", file=sys.stderr)
            sys.exit(1)
        return pwd, False

    print(
        "ERROR: Set DIGIQ_SUPERADMIN_PASSWORD or pass --generate when running non-interactively.",
        file=sys.stderr,
    )
    sys.exit(1)


def provision_superadmin(
    *,
    name: str = SUPERADMIN_DEFAULT_NAME,
    password: str,
    rotate_password: bool = False,
) -> tuple[AdminUser, bool]:
    strength_errors = validate_password_strength(password)
    if strength_errors:
        raise ValueError(" ".join(strength_errors))

    db = SessionLocal()
    try:
        role = db.scalar(select(AdminRole).where(AdminRole.id == SUPERADMIN_ROLE_ID))
        if role is None:
            role = AdminRole(
                id=SUPERADMIN_ROLE_ID,
                role_name=SUPERADMIN_ROLE_NAME,
                description="Reserved exclusive Super Admin role (Role ID 1).",
            )
            db.add(role)
            db.flush()
        elif role.role_name != SUPERADMIN_ROLE_NAME:
            raise RuntimeError(
                f"Role ID 1 integrity violation: expected '{SUPERADMIN_ROLE_NAME}', found '{role.role_name}'."
            )

        existing = db.scalar(select(AdminUser).where(AdminUser.role_id == SUPERADMIN_ROLE_ID))
        if existing is not None:
            if existing.email.lower() != SUPERADMIN_EMAIL:
                raise RuntimeError(
                    f"Role ID 1 is already assigned to {existing.email}; refusing duplicate provisioning."
                )
            if not rotate_password:
                return existing, False

            existing.password_hash = hash_password(password)
            existing.status = "active"
            existing.failed_login_count = 0
            existing.locked_until = None
            existing.updated_at = utcnow()
            record_audit_log(
                db,
                action="PASSWORD_RESET",
                status="success",
                admin_user_id=existing.id,
                description="Super Admin password rotated via secure backend provisioning CLI.",
                ip_address="127.0.0.1",
                user_agent="digiq-provision-cli",
            )
            db.commit()
            return existing, False

        user = AdminUser(
            name=name,
            email=SUPERADMIN_EMAIL,
            password_hash=hash_password(password),
            role_id=SUPERADMIN_ROLE_ID,
            status="active",
        )
        db.add(user)
        db.flush()

        record_audit_log(
            db,
            action="SUPERADMIN_PROVISIONED",
            status="success",
            admin_user_id=user.id,
            description=f"Initial Super Admin account {SUPERADMIN_EMAIL} provisioned with role_id=1 (superadmin).",
            ip_address="127.0.0.1",
            user_agent="digiq-provision-cli",
        )
        db.commit()
        return user, True
    finally:
        db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Provision DigiQ Super Admin securely.")
    parser.add_argument("--name", default=SUPERADMIN_DEFAULT_NAME, help="Display name for Super Admin")
    parser.add_argument(
        "--generate",
        action="store_true",
        help="Generate a cryptographically random strong password and print it once",
    )
    parser.add_argument(
        "--rotate-password",
        action="store_true",
        help="Rotate the existing Super Admin password",
    )
    args = parser.parse_args()

    password, was_generated = _resolve_password(args.generate)
    try:
        user, created = provision_superadmin(
            name=args.name,
            password=password,
            rotate_password=args.rotate_password,
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)

    if created:
        print(f"SUCCESS: Provisioned Super Admin {user.email} (role_id={user.role_id}, status={user.status}).")
        if was_generated:
            print(f"ONE-TIME GENERATED PASSWORD (store securely now): {password}")
    elif args.rotate_password:
        print(f"SUCCESS: Rotated password for Super Admin {user.email}.")
        if was_generated:
            print(f"ONE-TIME GENERATED PASSWORD (store securely now): {password}")
    else:
        print(
            f"INFO: Super Admin {user.email} already provisioned (role_id={user.role_id}, status={user.status}). "
            "Pass --rotate-password to rotate credentials."
        )


if __name__ == "__main__":
    main()
