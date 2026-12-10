"""
Regression tests for same-day token estimated consultation & recommended arrival times:
- Anchoring same-day bookings made after a slot's scheduled start time to current IST time.
- Clamping recommended arrival times so they never fall earlier than current booking time.
- Excluding earlier completed tokens from mid-slot same-day queue offsets while preserving
  offsets for in-consultation and earlier waiting tokens.
- Applying the same rules across clinic manual walk-in/phone creation, queue re-indexing
  (complete, miss, late-insert, cancel), clinic rescheduling, patient online booking,
  patient cancellation peer compaction, and public slot availability previews.
- Preserving scheduled slot-start estimates for future-date and pre-start same-day bookings.
"""

import secrets
import sys
import uuid
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal  # noqa: E402
from app.models import (  # noqa: E402
    ClinicDoctor,
    ClinicDoctorSlot,
    ClinicRegistration,
    InAppNotification,
    PatientAccount,
    QueueBooking,
    QueueSession,
    utcnow,
)
from app.security import hash_password  # noqa: E402
from app.services import (  # noqa: E402
    clinic_queue_service,
    notification_service,
    patient_booking_service,
)
from app.services.messaging_service import DeliveryResult  # noqa: E402
from app.services.patient_booking_service import (  # noqa: E402
    VALID_DAYS,
    compute_tentative_and_arrival_times,
    today_ist,
)


def _isolate_notifications(monkeypatch):
    """Isolate outbound SMTP/SMS transports while keeping DB logic real."""
    monkeypatch.setattr(
        clinic_queue_service,
        "enqueue_template_notifications",
        lambda _items: True,
    )
    monkeypatch.setattr(
        patient_booking_service,
        "enqueue_template_notifications",
        lambda _items: True,
    )
    monkeypatch.setattr(
        notification_service,
        "send_template_email",
        lambda *a, **kw: DeliveryResult(attempted=False, sent=False),
    )
    monkeypatch.setattr(
        notification_service,
        "send_template_sms",
        lambda *a, **kw: DeliveryResult(attempted=False, sent=False),
    )


def _mock_ist_clock(monkeypatch, *, fixed_today, fixed_hhmm: str):
    monkeypatch.setattr(patient_booking_service, "today_ist", lambda: fixed_today)
    monkeypatch.setattr(clinic_queue_service, "today_ist", lambda: fixed_today)
    monkeypatch.setattr(patient_booking_service, "now_ist_hhmm", lambda: fixed_hhmm)
    monkeypatch.setattr(clinic_queue_service, "now_ist_hhmm", lambda: fixed_hhmm)


def _seed_clinic_doctor_and_slots(db, *, fixed_today, avg_mins: int = 20):
    suffix = secrets.token_hex(4)
    tomorrow = fixed_today + timedelta(days=1)
    today_dow = VALID_DAYS[fixed_today.weekday()]
    tomorrow_dow = VALID_DAYS[tomorrow.weekday()]

    clinic = ClinicRegistration(
        clinic_name=f"SameDay Est Clinic {suffix}",
        slug=f"sameday-est-{suffix}",
        clinic_type="individual",
        phone=f"+9198{secrets.randbelow(90000000) + 10000000}",
        email=f"sameday-{suffix}@example.com",
        city="Bengaluru",
        state="Karnataka",
        pincode="560001",
        password_hash=hash_password("ClinicPass@123"),
        status="active",
    )
    db.add(clinic)
    db.flush()

    doctor = ClinicDoctor(
        clinic_id=clinic.id,
        full_name=f"Dr. Meera {suffix}",
        specialization="General Medicine",
        avg_consultation_minutes=avg_mins,
        status="active",
    )
    db.add(doctor)
    db.flush()

    today_slot = ClinicDoctorSlot(
        doctor_id=doctor.id,
        branch_id=None,
        day_of_week=today_dow,
        start_time="09:00",
        end_time="17:00",
        label="Full Day OPD",
        display_order=0,
    )
    today_evening_slot = ClinicDoctorSlot(
        doctor_id=doctor.id,
        branch_id=None,
        day_of_week=today_dow,
        start_time="18:00",
        end_time="21:00",
        label="Evening OPD",
        display_order=1,
    )
    tomorrow_slot = ClinicDoctorSlot(
        doctor_id=doctor.id,
        branch_id=None,
        day_of_week=tomorrow_dow,
        start_time="09:00",
        end_time="17:00",
        label="Tomorrow OPD",
        display_order=0,
    )
    db.add_all([today_slot, today_evening_slot, tomorrow_slot])
    db.commit()

    return {
        "clinic": clinic,
        "doctor": doctor,
        "today_slot": today_slot,
        "today_evening_slot": today_evening_slot,
        "tomorrow_slot": tomorrow_slot,
        "tomorrow": tomorrow,
    }


def _cleanup_seed(db, *, clinic_id, patient_ids=()):
    db.execute(delete(InAppNotification).where(InAppNotification.clinic_id == clinic_id))
    db.execute(delete(QueueBooking).where(QueueBooking.clinic_id == clinic_id))
    db.execute(delete(QueueSession).where(QueueSession.clinic_id == clinic_id))
    db.execute(delete(ClinicDoctorSlot).where(ClinicDoctorSlot.doctor_id.in_(
        db.query(ClinicDoctor.id).filter(ClinicDoctor.clinic_id == clinic_id)
    )))
    db.execute(delete(ClinicDoctor).where(ClinicDoctor.clinic_id == clinic_id))
    db.execute(delete(ClinicRegistration).where(ClinicRegistration.id == clinic_id))
    if patient_ids:
        db.execute(delete(PatientAccount).where(PatientAccount.id.in_(list(patient_ids))))
    db.commit()


def test_compute_tentative_and_arrival_times_unit():
    # Mid-slot same-day booking (4:15 PM into a 9:00 AM slot, 20-min avg)
    assert compute_tentative_and_arrival_times("09:00", 1, 20, current_time_hhmm="16:15") == ("16:15", "16:15")
    assert compute_tentative_and_arrival_times("09:00", 2, 20, current_time_hhmm="16:15") == ("16:35", "16:25")
    assert compute_tentative_and_arrival_times("09:00", 3, 20, current_time_hhmm="16:15") == ("16:55", "16:45")

    # Pre-start same-day booking well before slot start (8:00 AM for 9:00 AM slot)
    assert compute_tentative_and_arrival_times("09:00", 1, 20, current_time_hhmm="08:00") == ("09:00", "08:50")
    assert compute_tentative_and_arrival_times("09:00", 2, 20, current_time_hhmm="08:00") == ("09:20", "09:10")

    # Pre-start same-day booking within 10-minute early-arrival buffer (8:55 AM for 9:00 AM slot)
    assert compute_tentative_and_arrival_times("09:00", 1, 20, current_time_hhmm="08:55") == ("09:00", "08:55")
    assert compute_tentative_and_arrival_times("09:00", 2, 20, current_time_hhmm="08:55") == ("09:20", "09:10")

    # Future date (no current_time_hhmm) remains anchored to slot start
    assert compute_tentative_and_arrival_times("09:00", 1, 20) == ("09:00", "08:50")
    assert compute_tentative_and_arrival_times("09:00", 2, 20) == ("09:20", "09:10")


def test_same_day_mid_slot_walkin_phone_and_reindexing(monkeypatch):
    _isolate_notifications(monkeypatch)
    fixed_today = today_ist()
    _mock_ist_clock(monkeypatch, fixed_today=fixed_today, fixed_hhmm="16:15")

    db = SessionLocal()
    seed = _seed_clinic_doctor_and_slots(db, fixed_today=fixed_today, avg_mins=20)
    try:
        clinic = seed["clinic"]
        doctor = seed["doctor"]
        slot = seed["today_slot"]

        # Book walk-in token #1 at 4:15 PM into 9:00 AM - 5:00 PM slot
        t1 = clinic_queue_service.create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
            booking_source="walk_in",
            patient_name_raw="Walkin One",
            patient_phone_raw=f"+9191{secrets.randbelow(90000000) + 10000000}",
            mark_arrived=True,
        )
        assert t1["tentativeTime"] == "16:15"
        assert t1["tentativeTimeDisplay"] == "4:15 PM"
        assert t1["recommendedArrivalTime"] == "16:15"
        assert t1["recommendedArrivalTimeDisplay"] == "4:15 PM"

        # Book phone token #2 at 4:15 PM into the same slot
        t2 = clinic_queue_service.create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
            booking_source="phone",
            patient_name_raw="Phone Two",
            patient_phone_raw=f"+9192{secrets.randbelow(90000000) + 10000000}",
            mark_arrived=False,
        )
        assert t2["tentativeTime"] == "16:35"
        assert t2["tentativeTimeDisplay"] == "4:35 PM"
        assert t2["recommendedArrivalTime"] == "16:25"
        assert t2["recommendedArrivalTimeDisplay"] == "4:25 PM"

        # Queue view Next Up reflects 4:15 PM
        queue_view = clinic_queue_service.get_clinic_slot_queue(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
        )
        assert queue_view["nextUp"]["id"] == t1["id"]
        assert queue_view["nextUp"]["tentativeTimeDisplay"] == "4:15 PM"

        # Start the queue session before live progression actions
        clinic_queue_service.update_queue_session_status(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
            action="start",
        )

        # Mark t1 missed (moves behind t2) -> t2 becomes 4:15 PM (arrive 4:15 PM), t1 becomes 4:35 PM (arrive 4:25 PM)
        clinic_queue_service.update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=t1["id"],
            action="missed",
        )
        b1 = db.get(QueueBooking, uuid.UUID(t1["id"]))
        b2 = db.get(QueueBooking, uuid.UUID(t2["id"]))
        assert b2.tentative_time == "16:15"
        assert b2.recommended_arrival_time == "16:15"
        assert b1.tentative_time == "16:35"
        assert b1.recommended_arrival_time == "16:25"

        # Late-insert t1 back to position 1 -> t1 becomes 4:15 PM, t2 becomes 4:35 PM
        clinic_queue_service.update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=t1["id"],
            action="late_insert",
            target_position=1,
        )
        db.refresh(b1)
        db.refresh(b2)
        assert b1.tentative_time == "16:15"
        assert b1.recommended_arrival_time == "16:15"
        assert b2.tentative_time == "16:35"
        assert b2.recommended_arrival_time == "16:25"

        # Cancel t1 -> t2 compacts back to 4:15 PM (arrive 4:15 PM)
        clinic_queue_service.update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=t1["id"],
            action="cancel",
            reason="Patient left",
        )
        db.refresh(b2)
        assert b2.tentative_time == "16:15"
        assert b2.recommended_arrival_time == "16:15"
    finally:
        _cleanup_seed(db, clinic_id=seed["clinic"].id)
        db.close()


def test_completed_tokens_do_not_offset_same_day_mid_slot_online_booking_preview_or_cancel(monkeypatch):
    _isolate_notifications(monkeypatch)
    fixed_today = today_ist()
    _mock_ist_clock(monkeypatch, fixed_today=fixed_today, fixed_hhmm="16:15")

    db = SessionLocal()
    seed = _seed_clinic_doctor_and_slots(db, fixed_today=fixed_today, avg_mins=20)
    patient_ids = []
    try:
        clinic = seed["clinic"]
        doctor = seed["doctor"]
        slot = seed["today_slot"]
        now = utcnow()

        # Seed 2 completed tokens from earlier in the morning and 1 currently in_consultation
        c1 = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            booking_date=fixed_today,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=slot.label,
            token_number=1,
            token_code="T-001",
            queue_position=1,
            booking_source="walk_in",
            patient_name="Earlier Completed 1",
            patient_phone=f"+9193{secrets.randbelow(90000000) + 10000000}",
            avg_consultation_minutes=20,
            tentative_time="09:00",
            recommended_arrival_time="08:50",
            status="completed",
            completed_at=now - timedelta(hours=5),
        )
        c2 = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            booking_date=fixed_today,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=slot.label,
            token_number=2,
            token_code="T-002",
            queue_position=2,
            booking_source="walk_in",
            patient_name="Earlier Completed 2",
            patient_phone=f"+9194{secrets.randbelow(90000000) + 10000000}",
            avg_consultation_minutes=20,
            tentative_time="09:20",
            recommended_arrival_time="09:10",
            status="completed",
            completed_at=now - timedelta(hours=4),
        )
        s1 = QueueBooking(
            clinic_id=clinic.id,
            doctor_id=doctor.id,
            slot_id=slot.id,
            booking_date=fixed_today,
            slot_start_time=slot.start_time,
            slot_end_time=slot.end_time,
            slot_label=slot.label,
            token_number=3,
            token_code="T-003",
            queue_position=3,
            booking_source="walk_in",
            patient_name="Currently Serving",
            patient_phone=f"+9195{secrets.randbelow(90000000) + 10000000}",
            avg_consultation_minutes=20,
            tentative_time="16:00",
            recommended_arrival_time="15:50",
            status="in_consultation",
            checked_in_at=now - timedelta(minutes=10),
            consultation_started_at=now - timedelta(minutes=5),
        )
        db.add_all([c1, c2, s1])
        db.commit()

        # Public slot availability preview at 16:15:
        # 2 completed + 1 in_consultation -> only 1 active non-completed token ahead!
        # Next token preview should be 16:15 + 1*20 = 16:35 (arrive 16:25), NOT 16:15 + 3*20 = 17:15.
        avail = patient_booking_service.get_doctor_booking_availability(
            db,
            slug=clinic.slug,
            doctor_id=str(doctor.id),
            days_count=2,
        )
        today_day = next(d for d in avail["days"] if d["date"] == fixed_today.isoformat())
        today_full_slot = next(s for s in today_day["slots"] if s["id"] == str(slot.id))
        assert today_full_slot["bookedSpots"] == 3
        assert today_full_slot["nextTentativeTime"] == "16:35"
        assert today_full_slot["nextRecommendedArrivalTime"] == "16:25"

        # Pre-start evening slot (18:00-21:00) on today still anchors to 18:00 (arrive 17:50)
        today_eve_slot = next(s for s in today_day["slots"] if s["id"] == str(seed["today_evening_slot"].id))
        assert today_eve_slot["nextTentativeTime"] == "18:00"
        assert today_eve_slot["nextRecommendedArrivalTime"] == "17:50"

        # Future date (tomorrow) slot still anchors to 09:00 (arrive 08:50)
        tomorrow_day = next(d for d in avail["days"] if d["date"] == seed["tomorrow"].isoformat())
        tomorrow_slot_preview = next(s for s in tomorrow_day["slots"] if s["id"] == str(seed["tomorrow_slot"].id))
        assert tomorrow_slot_preview["nextTentativeTime"] == "09:00"
        assert tomorrow_slot_preview["nextRecommendedArrivalTime"] == "08:50"

        # Signed-in patient online booking #1 at 16:15 -> 1 active ahead (s1) -> 16:35 / 16:25
        p1 = PatientAccount(
            phone=f"+9196{secrets.randbelow(90000000) + 10000000}",
            full_name="Online Patient One",
            status="active",
        )
        p2 = PatientAccount(
            phone=f"+9197{secrets.randbelow(90000000) + 10000000}",
            full_name="Online Patient Two",
            status="active",
        )
        db.add_all([p1, p2])
        db.commit()
        patient_ids.extend([p1.id, p2.id])

        b1_booking, *_ = patient_booking_service.create_slot_booking(
            db,
            slug=clinic.slug,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
            patient_name_raw=p1.full_name,
            patient_phone_raw=p1.phone,
            patient_age=None,
            patient_gender=None,
            notes=None,
            guest_verification_token=None,
            signed_in_patient=p1,
        )
        assert b1_booking["tentativeTime"] == "16:35"
        assert b1_booking["recommendedArrivalTime"] == "16:25"

        # Signed-in patient online booking #2 at 16:15 -> 2 active ahead (s1 + b1) -> 16:55 / 16:45
        b2_booking, *_ = patient_booking_service.create_slot_booking(
            db,
            slug=clinic.slug,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(slot.id),
            patient_name_raw=p2.full_name,
            patient_phone_raw=p2.phone,
            patient_age=None,
            patient_gender=None,
            notes=None,
            guest_verification_token=None,
            signed_in_patient=p2,
        )
        assert b2_booking["tentativeTime"] == "16:55"
        assert b2_booking["recommendedArrivalTime"] == "16:45"

        # Complete s1 -> now 3 completed, 0 in_consultation; b1 becomes 16:15/16:15, b2 becomes 16:35/16:25
        clinic_queue_service.update_queue_token_action(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=str(s1.id),
            action="complete",
        )
        b1_row = db.get(QueueBooking, uuid.UUID(b1_booking["id"]))
        b2_row = db.get(QueueBooking, uuid.UUID(b2_booking["id"]))
        assert b1_row.tentative_time == "16:15"
        assert b1_row.recommended_arrival_time == "16:15"
        assert b2_row.tentative_time == "16:35"
        assert b2_row.recommended_arrival_time == "16:25"

        # Patient p1 cancels b1 -> b2 compacts to 16:15/16:15, and completed c1/c2 retain original 09:00/09:20
        patient_booking_service.cancel_patient_booking(
            db,
            patient=p1,
            booking_id=b1_booking["id"],
        )
        db.refresh(b2_row)
        db.refresh(c1)
        db.refresh(c2)
        assert b2_row.tentative_time == "16:15"
        assert b2_row.recommended_arrival_time == "16:15"
        assert c1.tentative_time == "09:00"
        assert c2.tentative_time == "09:20"
    finally:
        _cleanup_seed(db, clinic_id=seed["clinic"].id, patient_ids=patient_ids)
        db.close()


def test_reschedule_into_mid_slot_today_vs_future_and_pre_start(monkeypatch):
    _isolate_notifications(monkeypatch)
    fixed_today = today_ist()
    _mock_ist_clock(monkeypatch, fixed_today=fixed_today, fixed_hhmm="16:15")

    db = SessionLocal()
    seed = _seed_clinic_doctor_and_slots(db, fixed_today=fixed_today, avg_mins=20)
    try:
        clinic = seed["clinic"]
        doctor = seed["doctor"]
        today_slot = seed["today_slot"]
        tomorrow_slot = seed["tomorrow_slot"]
        tomorrow = seed["tomorrow"]

        # Book a token for tomorrow (future date) -> should anchor to 09:00 / 08:50
        future_token = clinic_queue_service.create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=tomorrow.isoformat(),
            slot_id_raw=str(tomorrow_slot.id),
            booking_source="phone",
            patient_name_raw="Future Patient",
            patient_phone_raw=f"+9199{secrets.randbelow(90000000) + 10000000}",
        )
        assert future_token["tentativeTime"] == "09:00"
        assert future_token["recommendedArrivalTime"] == "08:50"

        # Reschedule that token into today's already-started 09:00-17:00 slot at 16:15 -> anchors to 16:15 / 16:15
        rescheduled = clinic_queue_service.reschedule_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            booking_id=future_token["id"],
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(today_slot.id),
            reason="Patient came in today",
        )
        assert rescheduled["token"]["tentativeTime"] == "16:15"
        assert rescheduled["token"]["recommendedArrivalTime"] == "16:15"

        # Now test pre-start same-day booking (08:00 AM for 18:00-21:00 slot)
        _mock_ist_clock(monkeypatch, fixed_today=fixed_today, fixed_hhmm="08:00")
        eve_token = clinic_queue_service.create_manual_queue_token(
            db,
            clinic=clinic,
            scoped_branch=None,
            doctor_id=str(doctor.id),
            branch_id_raw=None,
            booking_date_raw=fixed_today.isoformat(),
            slot_id_raw=str(seed["today_evening_slot"].id),
            booking_source="phone",
            patient_name_raw="Pre-Start Patient",
            patient_phone_raw=f"+9190{secrets.randbelow(90000000) + 10000000}",
        )
        assert eve_token["tentativeTime"] == "18:00"
        assert eve_token["recommendedArrivalTime"] == "17:50"
    finally:
        _cleanup_seed(db, clinic_id=seed["clinic"].id)
        db.close()
