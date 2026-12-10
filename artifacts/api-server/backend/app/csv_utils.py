"""Shared CSV export utilities for formula-injection neutralization, IST timestamp
formatting, filename slug sanitization, and UTF-8 BOM attachment responses."""

from collections.abc import Iterable, Sequence
import csv
from datetime import datetime, timedelta, timezone
import io
import re

from fastapi import Response

IST = timezone(timedelta(hours=5, minutes=30))
_CSV_PHONE_OR_NUM_RE = re.compile(r"^[+-]?\d[\d\s().-]*$")


def csv_safe(value: object) -> str:
    """Neutralize spreadsheet formula-injection prefixes while keeping phone numbers
    and numeric literals intact."""
    if value is None:
        return ""
    text = str(value)
    if not text:
        return ""
    first = text[0]
    if first in ("=", "@", "\t", "\r"):
        return f"'{text}"
    if first in ("+", "-") and not _CSV_PHONE_OR_NUM_RE.match(text):
        return f"'{text}"
    return text


def format_csv_datetime_ist(dt: datetime | None) -> str:
    """Format a datetime in IST as YYYY-MM-DD HH:MM, assuming UTC for naive values."""
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST).strftime("%Y-%m-%d %H:%M")


def format_csv_iso_ist(iso_str: str | None) -> str:
    """Parse an ISO-8601 datetime string and format it in IST for CSV output."""
    if not iso_str:
        return ""
    try:
        return format_csv_datetime_ist(datetime.fromisoformat(iso_str))
    except ValueError:
        return iso_str


def safe_filename_slug(
    value: str | None,
    *,
    default: str = "",
    max_length: int = 64,
    lowercase: bool = False,
) -> str:
    """Sanitize a string for safe inclusion in a CSV download filename."""
    raw = (value or default).strip()
    if lowercase:
        raw = raw.lower()
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", raw).strip("-")
    return cleaned[:max_length] or default


def build_csv_response(
    headers: Sequence[object],
    rows: Iterable[Sequence[object]],
    filename: str,
) -> Response:
    """Build a UTF-8 BOM CSV attachment response with formula-safe cells."""
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([csv_safe(h) for h in headers])
    for row in rows:
        writer.writerow([csv_safe(cell) for cell in row])
    safe_filename = filename.replace('"', "").replace("\r", "").replace("\n", "")
    return Response(
        content=buf.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_filename}"',
            "Cache-Control": "no-store",
        },
    )
