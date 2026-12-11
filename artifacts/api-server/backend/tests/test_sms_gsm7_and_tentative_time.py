"""
Tests for Task #376:
- GSM-7 ASCII punctuation normalization in render_sms_template_text and send_template_sms
  (leaving HTML email render_template_text unchanged).
- Assigned patient time (`tentative_time`) and `arrival_time` passed across all
  cancellation flows (manual clinic cancel, 2nd missed turn auto-cancel, OPD stop/end
  bulk cancel, patient-initiated cancel), reminders, and clinic booking alerts.
- Default cancellation SMS templates use {{tentative_time}} and expose new variables.
- ensure_default_templates merges newly added variable names into existing rows
  without overwriting custom bodies, subjects, DLT IDs, or active flags.
"""

import json
import secrets
import sys
from datetime import datetime, timedelta
from pathlib import Path

from sqlalchemy import delete, select

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    CommunicationChannelSetting,
    CommunicationLog,
    CommunicationTemplate,
    InAppNotification,
    PatientAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.security import hash_password  # noqa: E402
from app.services import (  # noqa: E402
    appointment_reminder_service,
    clinic_queue_service,
    messaging_service,
    notification_service,
    patient_booking_service,
)
from app.services.messaging_service import (  # noqa: E402
    DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_SMS_BODY,
    DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_SMS_BODY,
    DEFAULT_TEMPLATES,
    ensure_default_templates,
    normalize_sms_text,
    render_sms_template_text,
    render_template_text,
)
from app.services.patient_booking_service import IST, VALID_DAYS, format_hhmm_12h, today_ist  # noqa: E402


def test_render_sms_template_text_normalizes_unicode_punctuation_to_gsm7_ascii():
    raw_vars = {
        "slot_time": "9:00 AM \u2013 5:00 PM",
        "reason": "Doctor\u2019s \u201curgent\u201d round\u2026 Room\u00a02 \u00b7 Wing\u2014B",
    }
    tpl = "Slot {{slot_time}} \u2014 Note: \u2018{{reason}}\u2019 \u2022 Thanks\u202f!"

    sms_rendered = render_sms_template_text(tpl, raw_vars)
    assert sms_rendered == "Slot 9:00 AM - 5:00 PM - Note: 'Doctor's \"urgent\" round... Room 2 - Wing-B' - Thanks !"
    for bad in ("\u2013", "\u2014", "\u2018", "\u2019", "\u201c", "\u201d", "\u2026", "\u00b7", "\u2022", "\u00a0", "\u202f"):
        assert bad not in sms_rendered

    # Zero-width spaces and minus/figure dashes also normalize cleanly.
    assert normalize_sms_text("10:00\u200b\u221212:00\u201213:00\ufeff") == "10:00-12:00-13:00"

    # HTML email rendering must remain unchanged (keeps Unicode en-dash / em-dash / quotes).
    email_rendered = render_template_text(tpl, raw_vars)
    assert "\u2013" in email_rendered
    assert "\u2014" in email_rendered
    assert "\u2019" in email_rendered
    assert "\u2026" in email_rendered


def test_send_template_sms_and_log_preview_normalize_unicode_punctuation(monkeypatch):
    captured_payloads: list[dict] = []

    class FakeResponse:
        status_code = 200
        text = '{"Success": true}'

        def json(self):
            return {"Success": True}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def post(self, url, json=None, headers=None):
            captured_payloads.append(dict(json or {}))
            return FakeResponse()

    monkeypatch.setattr(messaging_service.httpx, "Client", FakeClient)

    test_phone = f"+9198{secrets.randbelow(90000000) + 10000000}"

    with SessionLocal() as db:
        ensure_default_templates(db)
        sms_row = db.get(CommunicationChannelSetting, "sms")
        prev_sms_state = (
            (sms_row.enabled, sms_row.config_json, sms_row.secret_json)
            if sms_row is not None
            else None
        )
        if sms_row is None:
            sms_row = CommunicationChannelSetting(channel="sms")
            db.add(sms_row)
        sms_row.enabled = True
        sms_row.config_json = json.dumps({
            "apiBaseUrl": "https://kit.example.test/SendSMS",
            "senderId": "DIGIQT",
        })
        sms_row.secret_json = json.dumps({
            "bearerToken": "test-bearer",
            "clientKey": "test-client",
            "apiKey": "test-api-key",
        })

        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_cancelled_by_clinic",
            )
        )
        assert tpl is not None
        orig_active = tpl.is_active
        orig_body = tpl.body
        tpl.is_active = True
        tpl.body = (
            "Cancelled: Token {{token_code}} ({{slot_time}}) \u2014 "
            "Reason: {{reason}} \u2022 DigiQ"
        )
        db.commit()

    try:
        with SessionLocal() as db:
            summary = notification_service.dispatch_template_notifications(
                db,
                template_key="appointment_cancelled_by_clinic",
                owner_type="patient",
                owner_name="Test Patient",
                to_email=None,
                to_phone=test_phone,
                send_email=False,
                variables={
                    "patient_name": "Test Patient",
                    "token_code": "A-04",
                    "doctor_name": "Dr. Ananya Sharma",
                    "clinic_name": "Apex Care",
                    "booking_date": "2026-12-10",
                    "slot_time": "9:00 AM \u2013 5:00 PM",
                    "tentative_time": "10:00 AM",
                    "arrival_time": "9:50 AM",
                    "reason": "Doctor\u2019s \u201curgent\u201d round\u2026",
                },
            )
            assert summary["sms"]["sent"] is True
            assert len(captured_payloads) == 1
            sent_msg = captured_payloads[0]["message"]
            assert sent_msg == 'Cancelled: Token A-04 (9:00 AM - 5:00 PM) - Reason: Doctor\'s "urgent" round... - DigiQ'

            log = db.scalar(
                select(CommunicationLog)
                .where(
                    CommunicationLog.channel == "sms",
                    CommunicationLog.recipient == test_phone,
                    CommunicationLog.template_key == "appointment_cancelled_by_clinic",
                )
                .order_by(CommunicationLog.created_at.desc())
                .limit(1)
            )
            assert log is not None
            assert log.message_preview == sent_msg
    finally:
        with SessionLocal() as db:
            db.execute(delete(CommunicationLog).where(CommunicationLog.recipient == test_phone))
            tpl_row = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "appointment_cancelled_by_clinic",
                )
            )
            if tpl_row is not None:
                tpl_row.is_active = orig_active
                tpl_row.body = orig_body
            row = db.get(CommunicationChannelSetting, "sms")
            if prev_sms_state is None:
                if row is not None:
                    db.delete(row)
            elif row is not None:
                row.enabled, row.config_json, row.secret_json = prev_sms_state
            db.commit()


def test_default_cancellation_sms_templates_use_tentative_time_and_expose_variables():
    assert "{{tentative_time}}" in DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_SMS_BODY
    assert "{{slot_time}}" not in DEFAULT_APPOINTMENT_CANCELLED_BY_CLINIC_SMS_BODY

    assert "{{tentative_time}}" in DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_SMS_BODY
    assert "{{slot_time}}" not in DEFAULT_APPOINTMENT_CANCELLED_BY_PATIENT_SMS_BODY

    by_key = {(spec["channel"], spec["template_key"]): spec for spec in DEFAULT_TEMPLATES}

    for key in (
        "appointment_booked_patient",
        "appointment_booked_clinic",
        "appointment_cancelled_by_patient",
        "appointment_cancelled_by_clinic",
        "appointment_reminder",
    ):
        for ch in ("email", "sms"):
            assert "tentative_time" in by_key[(ch, key)]["variables"], f"Missing tentative_time on {ch}:{key}"

    for key in ("appointment_cancelled_by_patient", "appointment_cancelled_by_clinic"):
        for ch in ("email", "sms"):
            assert "arrival_time" in by_key[(ch, key)]["variables"], f"Missing arrival_time on {ch}:{key}"


def test_ensure_default_templates_merges_new_variables_without_overwriting_custom_body():
    with SessionLocal() as db:
        ensure_default_templates(db)
        tpl = db.scalar(
            select(CommunicationTemplate).where(
                CommunicationTemplate.channel == "sms",
                CommunicationTemplate.template_key == "appointment_cancelled_by_clinic",
            )
        )
        assert tpl is not None
        orig = (tpl.body, tpl.dlt_template_id, tpl.is_active, tpl.variables_json)

        custom_body = "Custom Clinic Cancel: Token {{token_code}} at {{slot_time}} - MyClinic"
        custom_dlt = "1107999888777666"
        old_vars = ["patient_name", "token_code", "doctor_name", "clinic_name", "booking_date", "slot_time", "reason"]
        tpl.body = custom_body
        tpl.dlt_template_id = custom_dlt
        tpl.is_active = False
        tpl.variables_json = json.dumps(old_vars)
        db.commit()

    try:
        with SessionLocal() as db:
            ensure_default_templates(db)
            refreshed = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "appointment_cancelled_by_clinic",
                )
            )
            assert refreshed is not None
            merged_vars = json.loads(refreshed.variables_json or "[]")
            assert "tentative_time" in merged_vars
            assert "arrival_time" in merged_vars
            assert refreshed.body == custom_body
            assert refreshed.dlt_template_id == custom_dlt
            assert refreshed.is_active is False
    finally:
        with SessionLocal() as db:
            tpl_row = db.scalar(
                select(CommunicationTemplate).where(
                    CommunicationTemplate.channel == "sms",
                    CommunicationTemplate.template_key == "appointment_cancelled_by_clinic",
                )
            )
            if tpl_row is not None:
                tpl_row.body, tpl_row.dlt_template_id, tpl_row.is_active, tpl_row.variables_json = orig
                db.commit()


def test_cancellations_and_reminders_pass_tentative_time_and_arrival_time(monkeypatch):
    suffix = secrets.token_hex(4)
    today = today_ist()
    today_dow = VALID_DAYS[today.weekday()]
    tomorrow = today + timedelta(days=1)
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    enqueued_clinic: list[dict] = []
    enqueued_patient: list[dict] = []
    dispatched_reminders: list[dict] = []

    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda items: enqueued_clinic.extend(items),
    )
    monkeypatch.setattr(
        clinic_queue_service,
        "dispatch_turn_milestone_alerts",
        lambda *args, **kwargs: None,
    )
    monkeypatch.setattr(
        patient_booking_service,
        "enqueue_template_notifications",
        lambda items: enqueued_patient.extend(items),
    )
    monkeypatch.setattr(
        appointment_reminder_service,
        "dispatch_template_notifications",
        lambda db, **kwargs: (
            dispatched_reminders.append(dict(kwargs))
            or {"email": {"attempted": False, "sent": False}, "sms": {"attempted": True, "sent": True}}
        ),
    )

    clinic_id = None
    patient_id = None

    with SessionLocal() as db:
        clinic = ClinicRegistration(
            clinic_name=f"Tentative Time Clinic {suffix}",
            slug=f"tentative-time-{suffix}",
            clinic_type="individual",
            email=f"clinic-{suffix}@example.test",
            phone=f"+9197{secrets.randbelow(90000000) + 10000000}",
            password_hash=hash_password("ClinicPass#2026!"),
            status="active",
            city="Bengaluru",
            state="Karnataka",
            pincode="560001",
        )
        db.add(clinic)
        db.flush()
        clinic_id = clinic.id

        doctor = ClinicDoctor(
            clinic_id=clinic.id,
            full_name="Ananya Sharma",
            salutation="Dr.",
            specialization="General Medicine",
            avg_consultation_minutes=15,
            status="active",
        )
        db.add(doctor)
        db.flush()

        slot_today = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=today_dow,
            start_time="09:00",
            end_time="12:00",
            label="Morning OPD",
        )
        db.add(slot_today)
        slot = ClinicDoctorSlot(
            doctor_id=doctor.id,
            day_of_week=tomorrow_dow,
            start_time="09:00",
            end_time="12:00",
            label="Morning OPD",
        )
        db.add(slot)
        db.flush()

        patient = PatientAccount(
            full_name=f"Patient {suffix}",
            phone=f"+9196{secrets.randbelow(90000000) + 10000000}",
            email=f"patient-{suffix}@example.test",
        )
        db.add(patient)
        db.flush()
        patient_id = patient.id

        def _make_booking(
            token_num: int,
            *,
            booking_date=tomorrow,
            booking_slot=slot,
            status: str = "booked",
            tentative: str = "10:00",
            arrival: str = "09:50",
        ):
            b = QueueBooking(
                clinic_id=clinic.id,
                doctor_id=doctor.id,
                slot_id=booking_slot.id,
                patient_id=patient.id,
                patient_name=patient.full_name,
                patient_phone=patient.phone,
                booking_date=booking_date,
                slot_start_time="09:00",
                slot_end_time="12:00",
                slot_label="Morning OPD",
                token_number=token_num,
                token_code=f"T-{token_num:02d}",
                queue_position=token_num,
                avg_consultation_minutes=15,
                tentative_time=tentative,
                recommended_arrival_time=arrival,
                status=status,
                checked_in_at=utcnow() if status == "checked_in" else None,
            )
            db.add(b)
            db.flush()
            return b

        b_manual_cancel = _make_booking(1, tentative="10:00", arrival="09:50")
        b_auto_cancel = _make_booking(
            2,
            booking_date=today,
            booking_slot=slot_today,
            status="checked_in",
            tentative="10:15",
            arrival="10:05",
        )
        b_bulk_cancel = _make_booking(
            3,
            booking_date=today,
            booking_slot=slot_today,
            tentative="10:30",
            arrival="10:20",
        )
        b_patient_cancel = _make_booking(4, tentative="10:45", arrival="10:35")
        b_reminder = _make_booking(5, tentative="11:00", arrival="10:50")
        session_today = QueueSession(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            queue_date=today,
            slot_start_time="09:00",
            slot_end_time="12:00",
            status="active",
            started_at=utcnow(),
        )
        db.add(session_today)
        db.commit()

        try:
            # 1. Manual clinic cancel
            enqueued_clinic.clear()
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(b_manual_cancel.id),
                action="cancel",
                reason="Clinic schedule change",
            )
            manual_notifs = [n for n in enqueued_clinic if n["template_key"] == "appointment_cancelled_by_clinic"]
            assert len(manual_notifs) == 1
            assert manual_notifs[0]["variables"]["tentative_time"] == "10:00 AM"
            assert manual_notifs[0]["variables"]["arrival_time"] == "9:50 AM"

            # 2. 2nd missed turn auto-cancel
            enqueued_clinic.clear()
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(b_auto_cancel.id),
                action="missed",
            )
            enqueued_clinic.clear()
            clinic_queue_service.update_queue_token_action(
                db,
                clinic=clinic,
                scoped_branch=None,
                booking_id=str(b_auto_cancel.id),
                action="missed",
            )
            auto_notifs = [n for n in enqueued_clinic if n["template_key"] == "appointment_cancelled_by_clinic"]
            assert len(auto_notifs) == 1
            db.refresh(b_auto_cancel)
            assert auto_notifs[0]["variables"]["tentative_time"] == format_hhmm_12h(b_auto_cancel.tentative_time)
            assert auto_notifs[0]["variables"]["arrival_time"] == format_hhmm_12h(b_auto_cancel.recommended_arrival_time)
            assert "\u2013" not in auto_notifs[0]["variables"]["tentative_time"]

            # 3. Patient-initiated cancel
            enqueued_patient.clear()
            db.refresh(b_patient_cancel)
            expected_patient_tentative = format_hhmm_12h(b_patient_cancel.tentative_time)
            expected_patient_arrival = format_hhmm_12h(b_patient_cancel.recommended_arrival_time)
            patient_booking_service.cancel_patient_booking(
                db,
                patient=patient,
                booking_id=str(b_patient_cancel.id),
            )
            patient_notifs = [n for n in enqueued_patient if n["template_key"] == "appointment_cancelled_by_patient"]
            assert len(patient_notifs) == 1
            assert patient_notifs[0]["variables"]["tentative_time"] == expected_patient_tentative
            assert patient_notifs[0]["variables"]["arrival_time"] == expected_patient_arrival

            # 4. Appointment reminder (run at 08:30 IST on tomorrow so 09:00 slot is within 60-min lead window)
            dispatched_reminders.clear()
            db.refresh(b_reminder)
            expected_reminder_tentative = format_hhmm_12h(b_reminder.tentative_time)
            expected_reminder_arrival = format_hhmm_12h(b_reminder.recommended_arrival_time)
            now_for_reminder = datetime(tomorrow.year, tomorrow.month, tomorrow.day, 8, 30, tzinfo=IST)
            appointment_reminder_service.process_due_appointment_reminders(
                db,
                now=now_for_reminder,
                lead_minutes=60,
                batch_size=50,
            )
            matching_reminders = [
                r for r in dispatched_reminders
                if r["variables"].get("token_code") == b_reminder.token_code
                and r["variables"].get("clinic_name") == clinic.clinic_name
            ]
            assert len(matching_reminders) == 1
            assert matching_reminders[0]["variables"]["tentative_time"] == expected_reminder_tentative
            assert matching_reminders[0]["variables"]["arrival_time"] == expected_reminder_arrival

            # 5. OPD stop bulk cancel (cancels remaining waiting tokens including b_bulk_cancel and b_reminder)
            enqueued_clinic.clear()
            db.refresh(b_bulk_cancel)
            expected_bulk_tentative = format_hhmm_12h(b_bulk_cancel.tentative_time)
            expected_bulk_arrival = format_hhmm_12h(b_bulk_cancel.recommended_arrival_time)
            clinic_queue_service.update_queue_session_status(
                db,
                clinic=clinic,
                scoped_branch=None,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=today.isoformat(),
                slot_id_raw=str(slot_today.id),
                action="stop",
                reason="Doctor emergency",
                cancel_mode="all",
            )
            bulk_by_token = {
                n["variables"]["token_code"]: n["variables"]
                for n in enqueued_clinic
                if n["template_key"] == "appointment_cancelled_by_clinic"
            }
            assert b_bulk_cancel.token_code in bulk_by_token
            assert bulk_by_token[b_bulk_cancel.token_code]["tentative_time"] == expected_bulk_tentative
            assert bulk_by_token[b_bulk_cancel.token_code]["arrival_time"] == expected_bulk_arrival

            # 6. Manual booking dispatches tentative_time on appointment_booked_clinic
            next_week = tomorrow + timedelta(days=7)
            enqueued_clinic.clear()
            clinic_queue_service.create_manual_queue_token(
                db,
                clinic=clinic,
                scoped_branch=None,
                doctor_id=str(doctor.id),
                branch_id_raw=None,
                booking_date_raw=next_week.isoformat(),
                slot_id_raw=str(slot.id),
                booking_source="walk_in",
                patient_name_raw="Walkin Patient",
                patient_phone_raw=f"+9195{secrets.randbelow(90000000) + 10000000}",
                patient_email_raw=None,
            )
            clinic_booked = [n for n in enqueued_clinic if n["template_key"] == "appointment_booked_clinic"]
            assert len(clinic_booked) == 1
            assert clinic_booked[0]["variables"]["tentative_time"] == "9:00 AM"
        finally:
            db.execute(delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id))
            db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
            db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
            if patient_id is not None:
                p_row = db.get(PatientAccount, patient_id)
                if p_row is not None:
                    db.delete(p_row)
            if clinic_id is not None:
                c_row = db.get(ClinicRegistration, clinic_id)
                if c_row is not None:
                    db.delete(c_row)
            db.commit()
