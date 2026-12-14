import os
import secrets
from dataclasses import dataclass, field


def _get_int_env(name: str, default: int) -> int:
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _get_bool_env(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _build_allowed_origins() -> list[str]:
    origins: list[str] = []
    explicit = os.getenv("DIGIQ_CORS_ORIGINS", "")
    if explicit:
        origins.extend([o.strip() for o in explicit.split(",") if o.strip()])

    replit_domains = os.getenv("REPLIT_DOMAINS", "")
    for domain in replit_domains.split(","):
        d = domain.strip()
        if d:
            origins.append(f"https://{d}")
            origins.append(f"http://{d}")

    dev_domain = os.getenv("REPLIT_DEV_DOMAIN", "").strip()
    if dev_domain:
        origins.append(f"https://{dev_domain}")
        origins.append(f"http://{dev_domain}")

    origins.extend(["http://localhost:80", "http://127.0.0.1:80", "http://localhost:5173"])
    # Deduplicate while preserving order
    return list(dict.fromkeys(origins))


@dataclass(frozen=True)
class Settings:
    database_url: str = field(default_factory=lambda: os.getenv("DATABASE_URL", ""))
    session_secret: str = field(
        default_factory=lambda: os.getenv("SESSION_SECRET") or secrets.token_hex(32)
    )
    environment: str = field(
        default_factory=lambda: os.getenv("NODE_ENV") or os.getenv("DIGIQ_ENV", "development")
    )
    port: int = field(default_factory=lambda: _get_int_env("PORT", 8080))
    session_cookie_name: str = "digiq_session"
    csrf_cookie_name: str = "digiq_csrf_token"
    clinic_session_cookie_name: str = "digiq_clinic_session"
    clinic_csrf_cookie_name: str = "digiq_clinic_csrf_token"
    patient_session_cookie_name: str = "digiq_patient_session"
    patient_csrf_cookie_name: str = "digiq_patient_csrf_token"
    doctor_session_cookie_name: str = "digiq_doctor_session"
    doctor_csrf_cookie_name: str = "digiq_doctor_csrf_token"
    front_desk_session_cookie_name: str = "digiq_frontdesk_session"
    front_desk_csrf_cookie_name: str = "digiq_frontdesk_csrf_token"
    cookie_secure: bool = field(
        default_factory=lambda: _get_bool_env(
            "DIGIQ_COOKIE_SECURE",
            (os.getenv("NODE_ENV") or os.getenv("DIGIQ_ENV", "development")) == "production",
        )
    )
    max_failed_attempts: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_MAX_FAILED_ATTEMPTS", 5)
    )
    lockout_duration_minutes: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_LOCKOUT_MINUTES", 15)
    )
    session_idle_timeout_minutes: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_SESSION_IDLE_MINUTES", 30)
    )
    session_absolute_timeout_hours: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_SESSION_ABSOLUTE_HOURS", 8)
    )
    session_remember_me_days: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_SESSION_REMEMBER_DAYS", 7)
    )
    rate_limit_per_minute: int = field(
        default_factory=lambda: _get_int_env("DIGIQ_RATE_LIMIT_PER_MINUTE", 10)
    )
    appointment_reminder_enabled: bool = field(
        default_factory=lambda: _get_bool_env("DIGIQ_APPOINTMENT_REMINDER_ENABLED", True)
    )
    appointment_reminder_lead_minutes: int = field(
        default_factory=lambda: max(5, _get_int_env("DIGIQ_APPOINTMENT_REMINDER_LEAD_MINUTES", 60))
    )
    appointment_reminder_poll_seconds: int = field(
        default_factory=lambda: max(10, _get_int_env("DIGIQ_APPOINTMENT_REMINDER_POLL_SECONDS", 60))
    )
    appointment_reminder_batch_size: int = field(
        default_factory=lambda: max(1, _get_int_env("DIGIQ_APPOINTMENT_REMINDER_BATCH_SIZE", 50))
    )
    daily_summary_enabled: bool = field(
        default_factory=lambda: _get_bool_env("DIGIQ_DAILY_SUMMARY_ENABLED", True)
    )
    daily_summary_hour_ist: int = field(
        default_factory=lambda: min(23, max(0, _get_int_env("DIGIQ_DAILY_SUMMARY_HOUR_IST", 20)))
    )
    daily_summary_poll_seconds: int = field(
        default_factory=lambda: max(10, _get_int_env("DIGIQ_DAILY_SUMMARY_POLL_SECONDS", 300))
    )
    trial_expiry_alerts_enabled: bool = field(
        default_factory=lambda: _get_bool_env("DIGIQ_TRIAL_EXPIRY_ALERTS_ENABLED", True)
    )
    trial_expiry_poll_seconds: int = field(
        default_factory=lambda: max(30, _get_int_env("DIGIQ_TRIAL_EXPIRY_POLL_SECONDS", 300))
    )
    plan_expiry_alerts_enabled: bool = field(
        default_factory=lambda: _get_bool_env("DIGIQ_PLAN_EXPIRY_ALERTS_ENABLED", True)
    )
    plan_expiry_poll_seconds: int = field(
        default_factory=lambda: max(30, _get_int_env("DIGIQ_PLAN_EXPIRY_POLL_SECONDS", 300))
    )
    allowed_origins: list[str] = field(default_factory=_build_allowed_origins)


settings = Settings()
