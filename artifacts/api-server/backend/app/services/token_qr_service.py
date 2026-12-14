"""Opaque arrival capabilities. Never encode patient details or booking IDs."""

import io
import re
import secrets

import segno

PREFIX = "digiq-checkin:"
CODE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")
TOKEN_CODE_RE = re.compile(r"^(?=.*\d)[A-Z0-9][A-Z0-9-]{0,23}$")
PHONE_LAST4_RE = re.compile(r"^\d{4}$")


def generate_check_in_code() -> str:
    return secrets.token_urlsafe(32)


def qr_payload(code: str) -> str:
    return f"{PREFIX}{code}"


def parse_check_in_code(raw: str) -> str | None:
    code = raw.strip()
    if code.startswith(PREFIX):
        code = code[len(PREFIX):]
    return code if CODE_RE.fullmatch(code) else None


def parse_token_code(raw: str) -> str | None:
    cleaned = raw.strip()
    if not cleaned or cleaned.lower().startswith(PREFIX):
        return None
    normalized = cleaned.upper()
    return normalized if TOKEN_CODE_RE.fullmatch(normalized) else None


def extract_phone_last4(phone: str | None) -> str | None:
    digits = re.sub(r"\D", "", phone or "")
    return digits[-4:] if len(digits) >= 4 else None


def is_valid_phone_last4(raw: str) -> bool:
    return bool(PHONE_LAST4_RE.fullmatch(raw))


def generate_qr_png(payload: str) -> bytes:
    output = io.BytesIO()
    segno.make(payload, micro=False, error="m").save(output, kind="png", scale=8, border=4)
    return output.getvalue()
