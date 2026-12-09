from datetime import date, timedelta, timezone
import uuid
from fastapi import APIRouter, Depends
from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.config import settings
from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.models import (
    AdminAuditLog,
    AdminLoginAttempt,
    AdminSession,
    ClinicDoctor,
    ClinicRegistration,
    QueueBooking,
    SupportTicket,
    utcnow,
)
from app.schemas import (
    DashboardBookingChannelItem,
    DashboardOperationsSummary,
    DashboardPendingClinicItem,
    DashboardSummary,
    DashboardTokenTrendPoint,
    DashboardTopClinicItem,
    SecurityPolicy,
)
from app.services.audit_service import serialize_audit_log, serialize_login_attempt
from app.services.patient_booking_service import today_ist
from app.services.rbac_service import get_scoped_clinic_ids, is_superadmin
from app.services.session_service import sync_expired_sessions

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


def _build_operations_summary(
    db: Session,
    ctx: AuthContext,
) -> DashboardOperationsSummary:
    today = today_ist()
    start_14d = today - timedelta(days=13)
    scoped_clinic_ids: set[uuid.UUID] | None = get_scoped_clinic_ids(db, ctx.user)
    is_scoped = scoped_clinic_ids is not None
    scope_type = (
        "all"
        if is_superadmin(ctx.user) or ctx.user.role is None
        else (ctx.user.role.clinic_scope_type or "all")
    )

    # Pre-build 14-day date series
    trend_days: list[date] = [start_14d + timedelta(days=i) for i in range(14)]
    channel_meta = [
        ("qr", "QR Scan"),
        ("portal", "Online Portal"),
        ("walk_in", "Walk-in"),
        ("phone", "Phone"),
    ]

    if scoped_clinic_ids is not None and len(scoped_clinic_ids) == 0:
        return DashboardOperationsSummary(
            scopeType=scope_type,
            isScoped=True,
            asOfDate=today.isoformat(),
            totalClinics=0,
            activeClinics=0,
            pendingClinics=0,
            suspendedClinics=0,
            individualClinics=0,
            groupClinics=0,
            totalDoctors=0,
            activeDoctors=0,
            portalAdoptedDoctors=0,
            portalAdoptionRate=0.0,
            tokensTodayTotal=0,
            tokensTodayCompleted=0,
            tokensTodayInConsultation=0,
            tokensTodayWaiting=0,
            tokensTodayCancelledOrMissed=0,
            openSupportTickets=0,
            unrepliedSupportTickets=0,
            repliedSupportTickets=0,
            totalSupportTickets=0,
            tokensLast14DaysTotal=0,
            tokensLast14DaysCompleted=0,
            tokenTrend14d=[
                DashboardTokenTrendPoint(
                    date=d.isoformat(),
                    label=d.strftime("%b %d"),
                    total=0,
                    completed=0,
                    active=0,
                    cancelledOrMissed=0,
                )
                for d in trend_days
            ],
            bookingChannelMix=[
                DashboardBookingChannelItem(
                    channel=ch, label=label, count=0, sharePct=0.0
                )
                for ch, label in channel_meta
            ],
            topActiveClinicsToday=[],
            pendingApprovalClinics=[],
        )

    # 1. Clinic KPIs
    clinic_stmt = select(
        func.count(ClinicRegistration.id).label("total"),
        func.coalesce(
            func.sum(case((ClinicRegistration.status == "active", 1), else_=0)), 0
        ).label("active"),
        func.coalesce(
            func.sum(case((ClinicRegistration.status == "pending", 1), else_=0)), 0
        ).label("pending"),
        func.coalesce(
            func.sum(case((ClinicRegistration.status == "suspended", 1), else_=0)), 0
        ).label("suspended"),
        func.coalesce(
            func.sum(
                case((ClinicRegistration.clinic_type == "individual", 1), else_=0)
            ),
            0,
        ).label("individual"),
        func.coalesce(
            func.sum(case((ClinicRegistration.clinic_type == "group", 1), else_=0)), 0
        ).label("group"),
    )
    if scoped_clinic_ids is not None:
        clinic_stmt = clinic_stmt.where(ClinicRegistration.id.in_(scoped_clinic_ids))
    clinic_row = db.execute(clinic_stmt).one()

    # 2. Doctor & portal adoption KPIs
    doctor_stmt = select(
        func.count(ClinicDoctor.id).label("total"),
        func.coalesce(
            func.sum(case((ClinicDoctor.status == "active", 1), else_=0)), 0
        ).label("active"),
        func.coalesce(
            func.sum(
                case(
                    (
                        (ClinicDoctor.status == "active")
                        & (ClinicDoctor.portal_link_status == "accepted"),
                        1,
                    ),
                    else_=0,
                )
            ),
            0,
        ).label("adopted"),
    )
    if scoped_clinic_ids is not None:
        doctor_stmt = doctor_stmt.where(ClinicDoctor.clinic_id.in_(scoped_clinic_ids))
    doctor_row = db.execute(doctor_stmt).one()
    active_doctors = int(doctor_row.active or 0)
    portal_adopted_doctors = int(doctor_row.adopted or 0)
    portal_adoption_rate = (
        round((portal_adopted_doctors / active_doctors) * 100.0, 1)
        if active_doctors > 0
        else 0.0
    )

    # 3. Today's tokens by status
    today_tokens_stmt = select(
        func.count(QueueBooking.id).label("total"),
        func.coalesce(
            func.sum(case((QueueBooking.status == "completed", 1), else_=0)), 0
        ).label("completed"),
        func.coalesce(
            func.sum(case((QueueBooking.status == "in_consultation", 1), else_=0)), 0
        ).label("in_consultation"),
        func.coalesce(
            func.sum(
                case((QueueBooking.status.in_(("booked", "checked_in")), 1), else_=0)
            ),
            0,
        ).label("waiting"),
        func.coalesce(
            func.sum(
                case(
                    (QueueBooking.status.in_(("cancelled", "missed", "no_show")), 1),
                    else_=0,
                )
            ),
            0,
        ).label("cancelled_or_missed"),
    ).where(QueueBooking.booking_date == today)
    if scoped_clinic_ids is not None:
        today_tokens_stmt = today_tokens_stmt.where(
            QueueBooking.clinic_id.in_(scoped_clinic_ids)
        )
    today_tokens_row = db.execute(today_tokens_stmt).one()

    # 4. System support tickets in scope
    ticket_stmt = select(
        func.count(SupportTicket.id).label("total"),
        func.coalesce(
            func.sum(case((SupportTicket.status == "open", 1), else_=0)), 0
        ).label("open_count"),
        func.coalesce(
            func.sum(case((SupportTicket.status == "replied", 1), else_=0)), 0
        ).label("replied_count"),
    ).where(SupportTicket.target_type == "system")
    if scoped_clinic_ids is not None:
        ticket_stmt = ticket_stmt.where(
            or_(
                SupportTicket.requester_clinic_id.in_(scoped_clinic_ids),
                SupportTicket.target_clinic_id.in_(scoped_clinic_ids),
            )
        )
    ticket_row = db.execute(ticket_stmt).one()
    unreplied_tickets = int(ticket_row.open_count or 0)
    replied_tickets = int(ticket_row.replied_count or 0)
    open_tickets = unreplied_tickets + replied_tickets

    # 5. 14-day token throughput & completion trend
    trend_stmt = (
        select(
            QueueBooking.booking_date.label("bdate"),
            func.count(QueueBooking.id).label("total"),
            func.coalesce(
                func.sum(case((QueueBooking.status == "completed", 1), else_=0)), 0
            ).label("completed"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            QueueBooking.status.in_(
                                ("booked", "checked_in", "in_consultation")
                            ),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ).label("active"),
            func.coalesce(
                func.sum(
                    case(
                        (
                            QueueBooking.status.in_(
                                ("cancelled", "missed", "no_show")
                            ),
                            1,
                        ),
                        else_=0,
                    )
                ),
                0,
            ).label("cancelled_or_missed"),
        )
        .where(
            QueueBooking.booking_date >= start_14d,
            QueueBooking.booking_date <= today,
        )
        .group_by(QueueBooking.booking_date)
    )
    if scoped_clinic_ids is not None:
        trend_stmt = trend_stmt.where(QueueBooking.clinic_id.in_(scoped_clinic_ids))
    trend_map = {row.bdate: row for row in db.execute(trend_stmt).all()}

    token_trend_14d: list[DashboardTokenTrendPoint] = []
    tokens_14d_total = 0
    tokens_14d_completed = 0
    for d in trend_days:
        row = trend_map.get(d)
        total = int(row.total) if row else 0
        completed = int(row.completed) if row else 0
        active = int(row.active) if row else 0
        cancelled_or_missed = int(row.cancelled_or_missed) if row else 0
        tokens_14d_total += total
        tokens_14d_completed += completed
        token_trend_14d.append(
            DashboardTokenTrendPoint(
                date=d.isoformat(),
                label=d.strftime("%b %d"),
                total=total,
                completed=completed,
                active=active,
                cancelledOrMissed=cancelled_or_missed,
            )
        )

    # 6. Booking channel mix (14-day window)
    channel_stmt = (
        select(
            QueueBooking.booking_source.label("source"),
            func.count(QueueBooking.id).label("cnt"),
        )
        .where(
            QueueBooking.booking_date >= start_14d,
            QueueBooking.booking_date <= today,
        )
        .group_by(QueueBooking.booking_source)
    )
    if scoped_clinic_ids is not None:
        channel_stmt = channel_stmt.where(QueueBooking.clinic_id.in_(scoped_clinic_ids))
    raw_channel_counts = {
        row.source: int(row.cnt) for row in db.execute(channel_stmt).all()
    }
    grouped_channels = {
        "qr": raw_channel_counts.get("qr_guest", 0)
        + raw_channel_counts.get("qr_patient", 0),
        "portal": raw_channel_counts.get("portal_guest", 0),
        "walk_in": raw_channel_counts.get("walk_in", 0),
        "phone": raw_channel_counts.get("phone", 0),
    }
    channel_total = sum(grouped_channels.values())
    booking_channel_mix = [
        DashboardBookingChannelItem(
            channel=ch,
            label=label,
            count=grouped_channels[ch],
            sharePct=(
                round((grouped_channels[ch] / channel_total) * 100.0, 1)
                if channel_total > 0
                else 0.0
            ),
        )
        for ch, label in channel_meta
    ]

    # 7. Top active clinics today
    top_clinics_stmt = (
        select(
            ClinicRegistration.id.label("clinic_id"),
            ClinicRegistration.clinic_name.label("clinic_name"),
            ClinicRegistration.city.label("city"),
            ClinicRegistration.clinic_type.label("clinic_type"),
            ClinicRegistration.status.label("status"),
            func.count(QueueBooking.id).label("tokens_today"),
            func.coalesce(
                func.sum(case((QueueBooking.status == "completed", 1), else_=0)), 0
            ).label("completed_today"),
            func.coalesce(
                func.sum(case((QueueBooking.status == "in_consultation", 1), else_=0)),
                0,
            ).label("in_consultation_today"),
            func.coalesce(
                func.sum(
                    case(
                        (QueueBooking.status.in_(("booked", "checked_in")), 1),
                        else_=0,
                    )
                ),
                0,
            ).label("waiting_today"),
        )
        .join(ClinicRegistration, ClinicRegistration.id == QueueBooking.clinic_id)
        .where(QueueBooking.booking_date == today)
        .group_by(
            ClinicRegistration.id,
            ClinicRegistration.clinic_name,
            ClinicRegistration.city,
            ClinicRegistration.clinic_type,
            ClinicRegistration.status,
        )
        .order_by(
            desc(func.count(QueueBooking.id)),
            desc(
                func.coalesce(
                    func.sum(case((QueueBooking.status == "completed", 1), else_=0)), 0
                )
            ),
            ClinicRegistration.clinic_name.asc(),
        )
        .limit(6)
    )
    if scoped_clinic_ids is not None:
        top_clinics_stmt = top_clinics_stmt.where(
            QueueBooking.clinic_id.in_(scoped_clinic_ids)
        )
    top_active_clinics = [
        DashboardTopClinicItem(
            clinicId=str(r.clinic_id),
            clinicName=r.clinic_name,
            city=r.city,
            clinicType=r.clinic_type,
            status=r.status,
            tokensToday=int(r.tokens_today or 0),
            completedToday=int(r.completed_today or 0),
            inConsultationToday=int(r.in_consultation_today or 0),
            waitingToday=int(r.waiting_today or 0),
        )
        for r in db.execute(top_clinics_stmt).all()
    ]

    # 8. Clinics awaiting approval (oldest waiting first)
    pending_stmt = (
        select(ClinicRegistration)
        .where(ClinicRegistration.status == "pending")
        .order_by(ClinicRegistration.created_at.asc())
        .limit(6)
    )
    if scoped_clinic_ids is not None:
        pending_stmt = pending_stmt.where(ClinicRegistration.id.in_(scoped_clinic_ids))
    pending_rows = db.scalars(pending_stmt).all()
    pending_approval_clinics = []
    for c in pending_rows:
        created = c.created_at
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        pending_approval_clinics.append(
            DashboardPendingClinicItem(
                clinicId=str(c.id),
                clinicName=c.clinic_name,
                city=c.city,
                state=c.state,
                clinicType=c.clinic_type,
                phone=c.phone,
                createdAt=created.isoformat(),
            )
        )

    return DashboardOperationsSummary(
        scopeType=scope_type,
        isScoped=is_scoped,
        asOfDate=today.isoformat(),
        totalClinics=int(clinic_row.total or 0),
        activeClinics=int(clinic_row.active or 0),
        pendingClinics=int(clinic_row.pending or 0),
        suspendedClinics=int(clinic_row.suspended or 0),
        individualClinics=int(clinic_row.individual or 0),
        groupClinics=int(clinic_row.group or 0),
        totalDoctors=int(doctor_row.total or 0),
        activeDoctors=active_doctors,
        portalAdoptedDoctors=portal_adopted_doctors,
        portalAdoptionRate=portal_adoption_rate,
        tokensTodayTotal=int(today_tokens_row.total or 0),
        tokensTodayCompleted=int(today_tokens_row.completed or 0),
        tokensTodayInConsultation=int(today_tokens_row.in_consultation or 0),
        tokensTodayWaiting=int(today_tokens_row.waiting or 0),
        tokensTodayCancelledOrMissed=int(today_tokens_row.cancelled_or_missed or 0),
        openSupportTickets=open_tickets,
        unrepliedSupportTickets=unreplied_tickets,
        repliedSupportTickets=replied_tickets,
        totalSupportTickets=int(ticket_row.total or 0),
        tokensLast14DaysTotal=tokens_14d_total,
        tokensLast14DaysCompleted=tokens_14d_completed,
        tokenTrend14d=token_trend_14d,
        bookingChannelMix=booking_channel_mix,
        topActiveClinicsToday=top_active_clinics,
        pendingApprovalClinics=pending_approval_clinics,
    )


@router.get("/summary", response_model=DashboardSummary)
def get_dashboard_summary(
    ctx: AuthContext = Depends(require_permission("dashboard", "view")),
    db: Session = Depends(get_db),
) -> DashboardSummary:
    sync_expired_sessions(db, ctx.user.id)
    now = utcnow()
    start_of_day = now.replace(hour=0, minute=0, second=0, microsecond=0)
    last_24h = now - timedelta(hours=24)

    active_sessions_count = (
        db.scalar(
            select(func.count(AdminSession.id)).where(
                AdminSession.admin_user_id == ctx.user.id,
                AdminSession.status == "active",
            )
        )
        or 0
    )

    total_logins_today = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.success.is_(True),
                AdminLoginAttempt.created_at >= start_of_day,
            )
        )
        or 0
    )

    failed_attempts_24h = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.success.is_(False),
                AdminLoginAttempt.created_at >= last_24h,
            )
        )
        or 0
    )

    suspicious_events_count = (
        db.scalar(
            select(func.count(AdminLoginAttempt.id)).where(
                AdminLoginAttempt.is_suspicious.is_(True)
            )
        )
        or 0
    )

    audit_events_total = db.scalar(select(func.count(AdminAuditLog.id))) or 0

    recent_logs = (
        db.scalars(
            select(AdminAuditLog)
            .options(joinedload(AdminAuditLog.admin_user))
            .order_by(desc(AdminAuditLog.created_at))
            .limit(8)
        )
        .unique()
        .all()
    )

    recent_attempts = db.scalars(
        select(AdminLoginAttempt)
        .order_by(desc(AdminLoginAttempt.created_at))
        .limit(8)
    ).all()

    last_login = ctx.user.last_login_at
    if last_login is not None and last_login.tzinfo is None:
        last_login = last_login.replace(tzinfo=timezone.utc)

    operations = _build_operations_summary(db, ctx)

    return DashboardSummary(
        activeSessionsCount=int(active_sessions_count),
        totalLoginsToday=int(total_logins_today),
        failedAttempts24h=int(failed_attempts_24h),
        suspiciousEventsCount=int(suspicious_events_count),
        auditEventsTotal=int(audit_events_total),
        accountStatus=ctx.user.status,
        roleName=ctx.user.role.role_name if ctx.user.role else "superadmin",
        roleId=ctx.user.role_id,
        lastLoginAt=last_login.isoformat() if last_login else None,
        securityPolicy=SecurityPolicy(
            maxFailedAttempts=settings.max_failed_attempts,
            lockoutDurationMinutes=settings.lockout_duration_minutes,
            sessionIdleTimeoutMinutes=settings.session_idle_timeout_minutes,
            sessionAbsoluteTimeoutHours=settings.session_absolute_timeout_hours,
            rateLimitPerMinute=settings.rate_limit_per_minute,
        ),
        recentAuditLogs=[serialize_audit_log(r) for r in recent_logs],
        recentLoginAttempts=[serialize_login_attempt(a) for a in recent_attempts],
        operations=operations,
    )
