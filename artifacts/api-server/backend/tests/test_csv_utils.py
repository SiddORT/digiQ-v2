"""Unit tests for shared CSV export utilities."""

import csv
from datetime import datetime, timedelta, timezone
import io
from pathlib import Path
import sys

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.csv_utils import (
    build_csv_response,
    csv_safe,
    format_csv_datetime_ist,
    format_csv_iso_ist,
    safe_filename_slug,
)


def test_csv_safe_neutralizes_formula_prefixes():
    assert csv_safe(None) == ""
    assert csv_safe("") == ""
    assert csv_safe("Normal text") == "Normal text"
    assert csv_safe(42) == "42"
    assert csv_safe("=SUM(A1:A5)") == "'=SUM(A1:A5)"
    assert csv_safe("@HYPERLINK(\"http://evil\")") == "'@HYPERLINK(\"http://evil\")"
    assert csv_safe("\tcmd") == "'\tcmd"
    assert csv_safe("\rcmd") == "'\rcmd"
    assert csv_safe("+cmd|' /C calc'!A0") == "'+cmd|' /C calc'!A0"
    assert csv_safe("-2+3+cmd|' /C calc'!A0") == "'-2+3+cmd|' /C calc'!A0"


def test_csv_safe_preserves_phone_numbers_and_numeric_values():
    assert csv_safe("+91 98765 43210") == "+91 98765 43210"
    assert csv_safe("+91-9876543210") == "+91-9876543210"
    assert csv_safe("+1 (415) 555-0199") == "+1 (415) 555-0199"
    assert csv_safe("-12.5") == "-12.5"
    assert csv_safe("-100") == "-100"


def test_format_csv_datetime_ist_and_iso():
    assert format_csv_datetime_ist(None) == ""
    # Naive datetime is treated as UTC -> +05:30 in IST
    naive_utc = datetime(2026, 6, 15, 10, 0, 0)
    assert format_csv_datetime_ist(naive_utc) == "2026-06-15 15:30"

    # Aware UTC crossing midnight into next IST day
    aware_utc = datetime(2026, 6, 15, 20, 45, 0, tzinfo=timezone.utc)
    assert format_csv_datetime_ist(aware_utc) == "2026-06-16 02:15"

    # Aware non-UTC timezone converted properly
    other_tz = timezone(timedelta(hours=-4))
    aware_other = datetime(2026, 6, 15, 6, 0, 0, tzinfo=other_tz)
    assert format_csv_datetime_ist(aware_other) == "2026-06-15 15:30"

    # ISO string helper
    assert format_csv_iso_ist(None) == ""
    assert format_csv_iso_ist("") == ""
    assert format_csv_iso_ist("2026-06-15T10:00:00+00:00") == "2026-06-15 15:30"
    assert format_csv_iso_ist("not-a-timestamp") == "not-a-timestamp"


def test_safe_filename_slug():
    assert safe_filename_slug("Apollo Clinic! #1", default="clinic") == "Apollo-Clinic-1"
    assert safe_filename_slug("Maharashtra / West", max_length=48, lowercase=True) == "maharashtra-west"
    assert safe_filename_slug("   ", default="clinic") == "clinic"
    assert safe_filename_slug(None, default="clinic") == "clinic"
    assert safe_filename_slug("a" * 80, max_length=12) == "a" * 12


def test_build_csv_response_utf8_bom_headers_and_formula_safety():
    response = build_csv_response(
        headers=["Name", "Phone", "Note"],
        rows=[
            ["Dr. Asha", "+91 98765 43210", "=SUM(A1:A2)"],
            ["Clinic B", None, "@evil"],
        ],
        filename='report-"2026"\r\n.csv',
    )
    assert response.media_type == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"] == 'attachment; filename="report-2026.csv"'
    assert response.headers["cache-control"] == "no-store"
    assert response.body.startswith(b"\xef\xbb\xbf")
    assert b"\r\n" in response.body

    decoded = response.body.decode("utf-8-sig")
    parsed = list(csv.reader(io.StringIO(decoded)))
    assert parsed == [
        ["Name", "Phone", "Note"],
        ["Dr. Asha", "+91 98765 43210", "'=SUM(A1:A2)"],
        ["Clinic B", "", "'@evil"],
    ]
