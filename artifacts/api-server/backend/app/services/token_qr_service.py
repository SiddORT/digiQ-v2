"""Opaque arrival capabilities. Never encode patient details or booking IDs."""

import io
import re
import secrets

import segno

PREFIX = "digiq-checkin:"
CODE_RE = re.compile(r"^[A-Za-z0-9_-]{43}$")


def generate_check_in_code() -> str:
    return secrets.token_urlsafe(32)


def qr_payload(code: str) -> str:
    return f"{PREFIX}{code}"


def parse_check_in_code(raw: str) -> str | None:
    code = raw.strip()
    if code.startswith(PREFIX):
        code = code[len(PREFIX):]
    return code if CODE_RE.fullmatch(code) else None


def generate_qr_png(payload: str) -> bytes:
    output = io.BytesIO()
    segno.make(payload, micro=False, error="m").save(output, kind="png", scale=8, border=4)
    return output.getvalue()
