import re
import uuid
from datetime import date

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.models import ClinicBranch, ClinicDoctor, ClinicOpdRoom, ClinicRegistration, QueueBooking

TOKEN_PREFIX_RE = re.compile(r"^[A-Z0-9]{2,6}$")
ROOM_CODE_RE = re.compile(r"^[A-Z]{1,2}$")
MAX_AUTO_ROOM_CODE_LEN = 12
GENERIC_CLINIC_WORDS = {
    "CLINIC",
    "CLINICS",
    "HOSPITAL",
    "HOSPITALS",
    "BRANCH",
    "CENTER",
    "CENTRE",
    "HEALTH",
    "HEALTHCARE",
    "MEDICAL",
    "CARE",
    "POLYCLINIC",
    "MULTISPECIALITY",
    "MULTISPECIALTY",
    "THE",
    "AND",
    "OF",
}
DOCTOR_HONORIFICS = {"DR", "PROF", "MR", "MRS", "MS", "MISS", "SMT", "SHRI"}


def normalize_token_prefix(raw: str | None, *, field_label: str = "Token prefix") -> str | None:
    """Validate and normalize an optional short token prefix (2-6 uppercase alphanumeric chars)."""
    if raw is None:
        return None
    cleaned = re.sub(r"[\s_-]+", "", raw.strip().upper())
    if not cleaned:
        return None
    if not TOKEN_PREFIX_RE.match(cleaned):
        raise ValueError(
            f"{field_label} must be 2 to 6 uppercase letters or numbers (e.g., CLN, DR1)."
        )
    return cleaned


def _extract_alnum_words(text: str | None) -> list[str]:
    if not text:
        return []
    return [w for w in re.findall(r"[A-Za-z0-9]+", text.upper()) if w]


def _derive_code_from_clinic_name(name: str | None, *, fallback: str = "CLN") -> str:
    words = _extract_alnum_words(name)
    if not words:
        return fallback
    meaningful = [w for w in words if w not in GENERIC_CLINIC_WORDS]
    chosen = meaningful if meaningful else words
    if len(chosen) >= 2:
        initials = "".join(w[0] for w in chosen[:4])
        if len(initials) >= 3:
            return initials[:4]
        # Pad 2-word names like "Apollo Heart" -> "AHE" or "AH"
        return (chosen[0][0] + chosen[1][:2])[:4]
    single = chosen[0]
    if len(single) >= 3:
        return single[:3]
    if len(single) == 2:
        return single
    return (single + fallback)[:3]


def generate_unique_branch_code(
    branch_name: str | None,
    city: str | None,
    existing_codes: set[str] | None = None,
) -> str:
    """Derive a clean, clinic-unique uppercase branch code from city and branch name."""
    branch_words = _extract_alnum_words(branch_name)
    meaningful_branch = [w for w in branch_words if w not in GENERIC_CLINIC_WORDS]
    chosen_branch = meaningful_branch if meaningful_branch else branch_words

    if not chosen_branch:
        branch_part = "BRN"
    elif len(chosen_branch) == 1:
        w = chosen_branch[0]
        if len(w) >= 3:
            branch_part = w[:3]
        elif len(w) == 2:
            branch_part = w
        else:
            branch_part = (w + "BRN")[:3]
    else:
        if len(chosen_branch[0]) >= 3:
            branch_part = chosen_branch[0][:3]
        else:
            branch_part = (chosen_branch[0] + chosen_branch[1])[:3]

    city_words = _extract_alnum_words(city)
    city_part = _derive_code_from_clinic_name(city, fallback="") if city_words else ""

    if city_part and branch_part:
        if city_part == branch_part and len(chosen_branch) >= 2:
            alt = chosen_branch[1][:3]
            raw_base = f"{city_part}-{alt}"
        elif city_part == branch_part:
            raw_base = city_part
        else:
            raw_base = f"{city_part}-{branch_part}"
    else:
        raw_base = branch_part or city_part or "BRN"

    base_code = re.sub(r"[^A-Z0-9_-]+", "-", raw_base.upper()).strip("-")[:64] or "BRN"
    used = {c.strip().upper() for c in (existing_codes or set()) if c and c.strip()}
    if base_code not in used:
        return base_code

    suffix = 2
    while True:
        suffix_str = f"-{suffix}"
        candidate = f"{base_code[: 64 - len(suffix_str)]}{suffix_str}"
        if candidate not in used:
            return candidate
        suffix += 1


def generate_unique_branch_token_prefix(
    branch_name: str | None,
    existing_prefixes: set[str] | None = None,
) -> str:
    """Derive a valid 2-6 char uppercase alphanumeric branch token short code, avoiding collisions."""
    base = _derive_code_from_clinic_name(branch_name, fallback="BRN")
    used = {p.strip().upper() for p in (existing_prefixes or set()) if p and p.strip()}
    if base not in used:
        return base

    suffix = 2
    while True:
        suffix_str = str(suffix)
        candidate = f"{base[: 6 - len(suffix_str)]}{suffix_str}"
        if candidate not in used:
            return candidate
        suffix += 1


def derive_clinic_token_prefix(
    clinic: ClinicRegistration,
    branch: ClinicBranch | None = None,
) -> str:
    """Resolve the clinic/branch short token prefix (2-6 uppercase alphanumeric chars)."""
    if branch is not None:
        if branch.token_prefix:
            clean = re.sub(r"[^A-Z0-9]", "", branch.token_prefix.upper())
            if len(clean) >= 2:
                return clean[:6]
        if branch.branch_code:
            clean = re.sub(r"[^A-Z0-9]", "", branch.branch_code.upper())
            if len(clean) >= 2:
                return clean[:5]
        return _derive_code_from_clinic_name(branch.branch_name, fallback="BRN")

    if clinic.token_prefix:
        clean = re.sub(r"[^A-Z0-9]", "", clinic.token_prefix.upper())
        if len(clean) >= 2:
            return clean[:6]
    return _derive_code_from_clinic_name(clinic.clinic_name, fallback="CLN")


def _doctor_candidate_prefixes(full_name: str | None) -> list[str]:
    words = _extract_alnum_words(full_name)
    stripped = [w for w in words if w not in DOCTOR_HONORIFICS]
    chosen = stripped if stripped else words
    if not chosen:
        return ["DOC"]

    candidates: list[str] = []
    if len(chosen) >= 2:
        first = chosen[0]
        last = chosen[-1]
        # e.g. "Ananya Sharma" -> "ASH", "AS", "ANA", "SHA", "ANSH"
        candidates.append((first[0] + last[:2])[:4])
        candidates.append((first[0] + last[0])[:4])
        candidates.append((first[:2] + last[0])[:4])
        candidates.append(last[:3])
        candidates.append(first[:3])
        candidates.append((first[:2] + last[:2])[:4])
    else:
        word = chosen[0]
        candidates.append(word[:3] if len(word) >= 3 else (word + "DR")[:3])
        candidates.append(word[:4] if len(word) >= 4 else (word + "DOC")[:4])

    seen: set[str] = set()
    unique_candidates: list[str] = []
    for c in candidates:
        c_clean = re.sub(r"[^A-Z0-9]", "", c.upper())[:6]
        if len(c_clean) >= 2 and c_clean not in seen:
            seen.add(c_clean)
            unique_candidates.append(c_clean)
    return unique_candidates or ["DOC"]


def generate_unique_doctor_token_prefix(
    full_name: str | None,
    existing_prefixes: set[str] | None = None,
) -> str:
    """Derive a valid 2-6 char uppercase alphanumeric doctor token short code, avoiding collisions."""
    used = {p.strip().upper() for p in (existing_prefixes or set()) if p and p.strip()}
    candidates = _doctor_candidate_prefixes(full_name)
    for cand in candidates:
        if cand not in used:
            return cand

    base = candidates[0]
    suffix = 2
    while True:
        suffix_str = str(suffix)
        candidate = f"{base[: 6 - len(suffix_str)]}{suffix_str}"
        if candidate not in used:
            return candidate
        suffix += 1


def resolve_clinic_doctor_prefixes(
    db: Session,
    *,
    clinic_id: uuid.UUID,
) -> dict[uuid.UUID, str]:
    """Compute unique, deterministic doctor short codes for every doctor in a clinic."""
    doctors = list(
        db.scalars(
            select(ClinicDoctor)
            .where(ClinicDoctor.clinic_id == clinic_id)
            .order_by(ClinicDoctor.created_at.asc(), ClinicDoctor.id.asc())
        ).all()
    )
    resolved: dict[uuid.UUID, str] = {}
    used: set[str] = set()

    # Pass 1: honor explicit doctor token_prefix values first
    for doc in doctors:
        if doc.token_prefix:
            clean = re.sub(r"[^A-Z0-9]", "", doc.token_prefix.upper())[:6]
            if len(clean) >= 2:
                candidate = clean
                suffix = 2
                while candidate in used:
                    candidate = f"{clean[:4]}{suffix}"
                    suffix += 1
                resolved[doc.id] = candidate
                used.add(candidate)

    # Pass 2: deterministically derive unique codes for remaining doctors
    for doc in doctors:
        if doc.id in resolved:
            continue
        candidates = _doctor_candidate_prefixes(doc.full_name)
        chosen: str | None = None
        for cand in candidates:
            if cand not in used:
                chosen = cand
                break
        if chosen is None:
            base = candidates[0][:4]
            suffix = 2
            while f"{base}{suffix}" in used:
                suffix += 1
            chosen = f"{base}{suffix}"
        resolved[doc.id] = chosen
        used.add(chosen)

    return resolved


def derive_doctor_token_prefix(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    doctor: ClinicDoctor,
) -> str:
    """Resolve the unique short code for a single doctor within their clinic."""
    mapping = resolve_clinic_doctor_prefixes(db, clinic_id=clinic_id)
    if doctor.id in mapping:
        return mapping[doctor.id]
    if doctor.token_prefix:
        clean = re.sub(r"[^A-Z0-9]", "", doctor.token_prefix.upper())[:6]
        if len(clean) >= 2:
            return clean
    return _doctor_candidate_prefixes(doctor.full_name)[0]


def _normalize_room_token_prefix(room_code: str | None) -> str:
    prefix = re.sub(r"\s+", "", (room_code or "").strip().upper())
    return prefix or "T"


def format_token_code_for_prefix(room_code: str | None, token_number: int) -> str:
    """Format a short room-specific token code such as A1, B2, R1-1, or T1.

    - No leading zeros on token_number.
    - Uses 'T' when room_code is missing/blank (unassigned room fallback).
    - Inserts a hyphen only when the room code ends with a digit (e.g. R1 -> R1-1).
    """
    prefix = _normalize_room_token_prefix(room_code)
    suffix = f"-{token_number}" if prefix[-1].isdigit() else f"{token_number}"
    max_prefix_len = max(1, 24 - len(suffix))
    return f"{prefix[:max_prefix_len]}{suffix}"


def format_room_token_code(room: ClinicOpdRoom | None, token_number: int) -> str:
    """Format a token code for an optional OPD room and daily token number."""
    return format_token_code_for_prefix(room.room_code if room is not None else None, token_number)


def allocate_next_token(
    db: Session,
    *,
    clinic_id: uuid.UUID,
    branch_id: uuid.UUID | None,
    room: ClinicOpdRoom | None,
    booking_date: date,
    exclude_booking_id: uuid.UUID | None = None,
) -> tuple[int, str]:
    """Allocate the next continuous daily token number and formatted token code.

    - When an OPD room is assigned, the counter is scoped to (room_id, booking_date).
    - When no room is assigned, the counter is scoped to (clinic_id, branch_id, booking_date)
      across unassigned-room bookings and uses the 'T' prefix (T1, T2, ...).
    - Counts only tokens matching the target room prefix so bookings moved in from another
      room during a live session switch never cause sequence numbers to be skipped.
    - Uses a transaction-scoped PostgreSQL advisory lock so concurrent bookings cannot collide.
    """
    if room is not None:
        lock_scope = f"token:room:{room.id}"
        stmt = select(QueueBooking.token_code).where(
            QueueBooking.room_id == room.id,
            QueueBooking.booking_date == booking_date,
        )
    else:
        lock_scope = f"token:noroom:{clinic_id}:{branch_id or 'none'}"
        stmt = select(QueueBooking.token_code).where(
            QueueBooking.clinic_id == clinic_id,
            QueueBooking.room_id.is_(None),
            QueueBooking.booking_date == booking_date,
        )
        if branch_id is not None:
            stmt = stmt.where(QueueBooking.branch_id == branch_id)
        else:
            stmt = stmt.where(QueueBooking.branch_id.is_(None))

    if exclude_booking_id is not None:
        stmt = stmt.where(QueueBooking.id != exclude_booking_id)

    db.execute(
        sa.text("SELECT pg_advisory_xact_lock(hashtext(:scope_key), hashtext(:date_key))"),
        {"scope_key": lock_scope, "date_key": booking_date.isoformat()},
    )
    existing_codes = [
        code.strip().upper()
        for code in db.scalars(stmt).all()
        if code and code.strip()
    ]
    existing_set = set(existing_codes)

    prefix = _normalize_room_token_prefix(room.room_code if room is not None else None)
    sep = "-" if prefix[-1].isdigit() else ""
    pattern = re.compile(rf"^{re.escape(prefix)}{re.escape(sep)}([1-9]\d*)$")

    max_number = 0
    for code in existing_codes:
        match = pattern.match(code)
        if match:
            num = int(match.group(1))
            if num > max_number:
                max_number = num

    next_number = max_number + 1
    token_code = format_room_token_code(room, next_number)
    while token_code in existing_set:
        next_number += 1
        token_code = format_room_token_code(room, next_number)

    return next_number, token_code


def generate_token_code(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    doctor: ClinicDoctor,
    token_number: int,
    room: ClinicOpdRoom | None = None,
) -> str:
    """Generate a short room-specific token code (A1, B1, R1-1, or T1 fallback)."""
    return format_room_token_code(room, token_number)


def normalize_room_code(raw: str | None) -> str | None:
    """Validate and normalize an optional OPD room prefix (1-2 uppercase ASCII letters: A-Z or AB-ZZ)."""
    if raw is None:
        return None
    cleaned = raw.strip().upper()
    if not cleaned:
        return None
    if not ROOM_CODE_RE.match(cleaned):
        raise ValueError(
            "Room prefix must be 1 to 2 uppercase letters (A-Z or AB-ZZ). Digits and symbols are not allowed."
        )
    return cleaned


def index_to_room_letter_code(index: int) -> str:
    """Convert a 0-based index into sequential uppercase letters: 0->A, 25->Z, 26->AB, 27->AC, ... (skipping AA)."""
    if index < 0:
        raise ValueError("index must be non-negative")
    chars: list[str] = []
    # Skip index 26 ("AA") so rollover after Z starts at AB, AC, AD, ...
    n = index + 2 if index >= 26 else index + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        chars.append(chr(ord("A") + rem))
    return "".join(reversed(chars))


def derive_base_room_code(room_name: str) -> str:
    """Legacy helper retained for compatibility; new rooms use sequential letters (A, B, C, ...)."""
    return "A"


def pick_unique_room_code(room_name: str, existing_codes: set[str]) -> str:
    """Pick the next available sequential uppercase letter room code (A, B, ..., Z, AB, AC, ...)
    avoiding case-insensitive collisions with existing_codes.
    """
    normalized_existing = {
        code.strip().upper()
        for code in existing_codes
        if code and code.strip()
    }
    index = 0
    while True:
        candidate = index_to_room_letter_code(index)
        if candidate not in normalized_existing:
            return candidate
        index += 1


def backfill_missing_opd_room_codes(conn: Connection | Session) -> int:
    """Idempotently populate NULL or blank room_code values on clinic_opd_rooms.

    Existing rooms with a non-blank room_code are left untouched. Generated codes
    are uppercase alphanumeric and unique (case-insensitively) within each
    (clinic_id, branch_id) scope. Returns the number of rooms updated.
    """
    rows = conn.execute(
        sa.text(
            "SELECT id, clinic_id, branch_id, room_name, room_code "
            "FROM clinic_opd_rooms "
            "ORDER BY created_at ASC, id ASC"
        )
    ).fetchall()

    used_by_scope: dict[tuple[str, str | None], set[str]] = {}
    missing_rows = []

    for row in rows:
        scope = (
            str(row.clinic_id),
            str(row.branch_id) if row.branch_id is not None else None,
        )
        used = used_by_scope.setdefault(scope, set())
        raw_code = row.room_code
        if raw_code is not None and raw_code.strip():
            used.add(raw_code.strip().upper())
        else:
            missing_rows.append((row, scope))

    updated_count = 0
    for row, scope in missing_rows:
        used = used_by_scope[scope]
        new_code = pick_unique_room_code(row.room_name, used)
        used.add(new_code)
        conn.execute(
            sa.text(
                "UPDATE clinic_opd_rooms SET room_code = :room_code WHERE id = :id"
            ),
            {"room_code": new_code, "id": row.id},
        )
        updated_count += 1

    return updated_count

