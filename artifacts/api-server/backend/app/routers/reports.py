from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import AuthContext, require_permission
from app.services.reports_service import (
    build_efficiency_report,
    build_feedback_report,
    build_growth_report,
    build_specialization_report,
    build_throughput_report,
    export_efficiency_csv,
    export_feedback_csv,
    export_growth_csv,
    export_specialization_csv,
    export_throughput_csv,
    get_report_filter_options,
)

router = APIRouter(prefix="/reports", tags=["reports"])


@router.get("/filters")
def list_report_filters(
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return get_report_filter_options(db, ctx.user)


@router.get("/growth")
def get_growth_report(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    granularity: Literal["auto", "daily", "weekly", "monthly"] = Query(default="auto"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return build_growth_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        granularity=granularity,
    )


@router.get("/growth/export")
def download_growth_report_csv(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    report = build_growth_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
    )
    return export_growth_csv(report)


@router.get("/throughput")
def get_throughput_report(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    granularity: Literal["auto", "daily", "weekly", "monthly"] = Query(default="auto"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return build_throughput_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
        granularity=granularity,
    )


@router.get("/throughput/export")
def download_throughput_report_csv(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    report = build_throughput_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
    )
    return export_throughput_csv(report)


@router.get("/efficiency")
def get_efficiency_report(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    granularity: Literal["auto", "daily", "weekly", "monthly"] = Query(default="auto"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return build_efficiency_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
        granularity=granularity,
    )


@router.get("/efficiency/export")
def download_efficiency_report_csv(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    table: Literal["clinics", "sessions"] = Query(default="clinics"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    report = build_efficiency_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
    )
    return export_efficiency_csv(report, table=table)


@router.get("/specialization")
def get_specialization_report(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return build_specialization_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
    )


@router.get("/specialization/export")
def download_specialization_report_csv(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    clinicId: str | None = Query(default=None, max_length=64),
    specialization: str | None = Query(default=None, max_length=120),
    bookingSource: str | None = Query(default=None, max_length=32),
    table: Literal["specializations", "slot_windows"] = Query(default="specializations"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    report = build_specialization_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        clinic_id=clinicId,
        specialization=specialization,
        booking_source=bookingSource,
    )
    return export_specialization_csv(report, table=table)


@router.get("/feedback")
def get_feedback_report(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    role: Literal["all", "patient", "clinic", "doctor"] = Query(default="all"),
    clinicId: str | None = Query(default=None, max_length=64),
    rating: int | None = Query(default=None, ge=1, le=5),
    status: Literal["all", "pending", "approved", "rejected"] = Query(default="all"),
    granularity: Literal["auto", "daily", "weekly", "monthly"] = Query(default="auto"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "view")),
    db: Session = Depends(get_db),
) -> dict:
    return build_feedback_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        role=role,
        clinic_id=clinicId,
        rating=rating,
        status=status,
        granularity=granularity,
    )


@router.get("/feedback/export")
def download_feedback_report_csv(
    startDate: str | None = Query(default=None, max_length=10),
    endDate: str | None = Query(default=None, max_length=10),
    role: Literal["all", "patient", "clinic", "doctor"] = Query(default="all"),
    clinicId: str | None = Query(default=None, max_length=64),
    rating: int | None = Query(default=None, ge=1, le=5),
    status: Literal["all", "pending", "approved", "rejected"] = Query(default="all"),
    ctx: AuthContext = Depends(require_permission("reports_analytics", "download")),
    db: Session = Depends(get_db),
) -> Response:
    report = build_feedback_report(
        db,
        user=ctx.user,
        start_date=startDate,
        end_date=endDate,
        role=role,
        clinic_id=clinicId,
        rating=rating,
        status=status,
    )
    return export_feedback_csv(report)
