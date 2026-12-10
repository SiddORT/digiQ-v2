import re
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ClinicBranch, ClinicDoctor, ClinicRegistration

TOKEN_PREFIX_RE = re.compile(r"^[A-Z0-9]{2,6}$")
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


def generate_token_code(
    db: Session,
    *,
    clinic: ClinicRegistration,
    branch: ClinicBranch | None,
    doctor: ClinicDoctor,
    token_number: int,
) -> str:
    """Generate a clinic-and-doctor-specific token code such as CLN-ASH-01."""
    clinic_prefix = derive_clinic_token_prefix(clinic, branch)
    doctor_prefix = derive_doctor_token_prefix(db, clinic_id=clinic.id, doctor=doctor)
    return f"{clinic_prefix}-{doctor_prefix}-{token_number:02d}"
