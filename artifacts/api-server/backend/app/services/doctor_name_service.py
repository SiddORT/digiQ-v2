"""Shared salutation validation, extraction, and display-name formatting for doctors."""

from __future__ import annotations

import re
from typing import Protocol

ALLOWED_SALUTATIONS: tuple[str, ...] = (
    "Dr.",
    "Prof.",
    "Prof. Dr.",
    "Mr.",
    "Mrs.",
    "Ms.",
)

DEFAULT_DOCTOR_SALUTATION: str = "Dr."

_CANONICAL_BY_KEY: dict[str, str] = {
    "dr": "Dr.",
    "dr.": "Dr.",
    "prof": "Prof.",
    "prof.": "Prof.",
    "prof dr": "Prof. Dr.",
    "prof. dr": "Prof. Dr.",
    "prof dr.": "Prof. Dr.",
    "prof. dr.": "Prof. Dr.",
    "mr": "Mr.",
    "mr.": "Mr.",
    "mrs": "Mrs.",
    "mrs.": "Mrs.",
    "ms": "Ms.",
    "ms.": "Ms.",
}

# Match longest titles first so "Prof. Dr." is captured before "Prof." or "Dr."
_LEADING_SALUTATION_RE = re.compile(
    r"^(prof\.?\s+dr\.?|dr\.?|prof\.?|mrs\.?|ms\.?|mr\.?)(?:\s+|$)(.*)$",
    flags=re.IGNORECASE,
)


class _HasDoctorName(Protocol):
    full_name: str | None
    salutation: str | None


def normalize_salutation(raw: str | None) -> str | None:
    """Validate and canonicalize a doctor salutation, returning None for empty/none."""
    if raw is None:
        return None
    collapsed = " ".join(raw.strip().split())
    if not collapsed or collapsed.lower() in ("none", "no salutation"):
        return None
    canonical = _CANONICAL_BY_KEY.get(collapsed.lower())
    if canonical is None:
        allowed = ", ".join(ALLOWED_SALUTATIONS)
        raise ValueError(
            f"Unsupported salutation '{collapsed}'. Allowed values: {allowed}, or empty."
        )
    return canonical


def extract_leading_salutation(full_name: str | None) -> tuple[str | None, str]:
    """Extract a recognized leading salutation from a free-text doctor name.

    Handles repeated leading prefixes such as "Dr. Dr. Ananya Sharma" -> ("Dr.", "Ananya Sharma")
    and compound titles such as "Prof. Dr. Vikram Rao" -> ("Prof. Dr.", "Vikram Rao").
    """
    cleaned = " ".join((full_name or "").strip().split())
    if not cleaned:
        return None, ""

    first_salutation: str | None = None
    remaining = cleaned

    while True:
        match = _LEADING_SALUTATION_RE.match(remaining)
        if not match:
            break
        raw_prefix = " ".join(match.group(1).strip().split()).lower()
        tail = match.group(2).strip()
        if not tail:
            # Never strip the entire name down to an empty string
            break
        canonical = _CANONICAL_BY_KEY.get(raw_prefix)
        if canonical is None:
            break
        if first_salutation is None:
            first_salutation = canonical
        elif first_salutation == "Prof." and canonical == "Dr.":
            first_salutation = "Prof. Dr."
        remaining = tail

    return first_salutation, remaining


def split_and_normalize_doctor_name(
    full_name: str,
    salutation: str | None = None,
    *,
    salutation_provided: bool = False,
    fallback_salutation: str | None = None,
) -> tuple[str | None, str]:
    """Normalize a doctor's (salutation, full_name) pair on create/update.

    - When `salutation_provided` is True, validates `salutation` and strips any
      redundant leading title from `full_name` when a salutation is set so double
      prefixes like "Dr. Dr. Ananya Sharma" cannot occur.
    - When `salutation_provided` is False (legacy callers omitting the field),
      extracts any recognized leading title from `full_name`, falling back to
      `fallback_salutation` if none is present.
    """
    cleaned = " ".join((full_name or "").strip().split())
    extracted_sal, stripped_name = extract_leading_salutation(cleaned)

    if salutation_provided:
        norm_sal = normalize_salutation(salutation)
        if norm_sal is not None:
            final_name = stripped_name if extracted_sal is not None else cleaned
            return norm_sal, final_name
        return None, cleaned

    if extracted_sal is not None:
        return extracted_sal, stripped_name

    norm_fallback = normalize_salutation(fallback_salutation) if fallback_salutation else None
    return norm_fallback, cleaned


def format_doctor_name(
    full_name: str | None,
    salutation: str | None = None,
    *,
    fallback: str = "Doctor",
) -> str:
    """Format a doctor's display name cleanly without duplicating prefixes."""
    cleaned = " ".join((full_name or "").strip().split())
    if not cleaned:
        return fallback

    norm_sal: str | None = None
    if salutation:
        try:
            norm_sal = normalize_salutation(salutation)
        except ValueError:
            norm_sal = " ".join(salutation.strip().split()) or None

    if norm_sal:
        extracted_sal, stripped_name = extract_leading_salutation(cleaned)
        base_name = stripped_name if extracted_sal is not None else cleaned
        return f"{norm_sal} {base_name}".strip()

    return cleaned


def format_doctor(
    doctor: _HasDoctorName | None,
    *,
    fallback: str = "Doctor",
) -> str:
    """Format a ClinicDoctor or DoctorAccount instance into its display name."""
    if doctor is None:
        return fallback
    return format_doctor_name(
        getattr(doctor, "full_name", None),
        getattr(doctor, "salutation", None),
        fallback=fallback,
    )


def has_leading_salutation(text: str | None) -> bool:
    """Return True if text starts with a recognized doctor salutation."""
    sal, _ = extract_leading_salutation(text)
    return sal is not None
