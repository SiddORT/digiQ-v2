import uuid
from datetime import date, datetime, timezone
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base
from app.services.token_qr_service import generate_check_in_code


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class AdminRole(Base):
    __tablename__ = "admin_roles"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_admin_roles_status"),
        CheckConstraint(
            "clinic_scope_type IN ('all', 'pincode', 'city', 'custom')",
            name="ck_admin_roles_clinic_scope_type",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    role_name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", server_default="active")
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    clinic_scope_type: Mapped[str] = mapped_column(String(32), nullable=False, default="all", server_default="all")
    clinic_scope_values_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default="[]")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    users: Mapped[list["AdminUser"]] = relationship("AdminUser", back_populates="role")
    permissions: Mapped[list["AdminRolePermission"]] = relationship(
        "AdminRolePermission", back_populates="role", cascade="all, delete-orphan"
    )
    scoped_clinics: Mapped[list["AdminRoleClinic"]] = relationship(
        "AdminRoleClinic", back_populates="role", cascade="all, delete-orphan"
    )


class AdminRolePermission(Base):
    __tablename__ = "admin_role_permissions"
    __table_args__ = (
        UniqueConstraint("role_id", "module_key", name="uq_admin_role_permissions_role_module"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    role_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("admin_roles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    module_key: Mapped[str] = mapped_column(String(64), nullable=False)
    can_view: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    can_add: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    can_edit: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    can_status: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    can_download: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    role: Mapped["AdminRole"] = relationship("AdminRole", back_populates="permissions")


class AdminRoleClinic(Base):
    __tablename__ = "admin_role_clinics"
    __table_args__ = (
        UniqueConstraint("role_id", "clinic_id", name="uq_admin_role_clinics_role_clinic"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    role_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("admin_roles.id", ondelete="CASCADE"), nullable=False, index=True
    )
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    role: Mapped["AdminRole"] = relationship("AdminRole", back_populates="scoped_clinics")
    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")


class AdminUser(Base):
    __tablename__ = "admin_users"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'inactive', 'suspended', 'invited')",
            name="ck_admin_users_status",
        ),
        Index(
            "uq_admin_users_single_superadmin",
            "role_id",
            unique=True,
            postgresql_where=text("role_id = 1"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    role_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("admin_roles.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", server_default="active")
    invited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invited_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    role: Mapped["AdminRole"] = relationship("AdminRole", back_populates="users")
    sessions: Mapped[list["AdminSession"]] = relationship(
        "AdminSession", back_populates="admin_user", cascade="all, delete-orphan"
    )
    email_tokens: Mapped[list["AdminEmailToken"]] = relationship(
        "AdminEmailToken",
        back_populates="admin_user",
        foreign_keys="[AdminEmailToken.admin_user_id]",
        cascade="all, delete-orphan",
    )
    login_attempts: Mapped[list["AdminLoginAttempt"]] = relationship(
        "AdminLoginAttempt", back_populates="admin_user"
    )
    audit_logs: Mapped[list["AdminAuditLog"]] = relationship(
        "AdminAuditLog", back_populates="admin_user"
    )


class AdminEmailToken(Base):
    __tablename__ = "admin_email_tokens"
    __table_args__ = (
        CheckConstraint(
            "purpose IN ('invite', 'password_reset')",
            name="ck_admin_email_tokens_purpose",
        ),
        Index("ix_admin_email_tokens_user_purpose", "admin_user_id", "purpose"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    admin_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    purpose: Mapped[str] = mapped_column(String(32), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    admin_user: Mapped["AdminUser"] = relationship(
        "AdminUser", back_populates="email_tokens", foreign_keys=[admin_user_id]
    )


class AdminSession(Base):
    __tablename__ = "admin_sessions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_admin_sessions_status"),
        Index("ix_admin_sessions_user_status", "admin_user_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    admin_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    session_token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(128), nullable=False)
    device_name: Mapped[str] = mapped_column(String(160), nullable=False)
    browser: Mapped[str] = mapped_column(String(120), nullable=False)
    operating_system: Mapped[str] = mapped_column(String(120), nullable=False)
    ip_address: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )

    admin_user: Mapped["AdminUser"] = relationship("AdminUser", back_populates="sessions")


class AdminLoginAttempt(Base):
    __tablename__ = "admin_login_attempts"
    __table_args__ = (Index("ix_admin_login_attempts_ip_created", "ip_address", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    admin_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    ip_address: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    browser: Mapped[str | None] = mapped_column(String(120), nullable=True)
    operating_system: Mapped[str | None] = mapped_column(String(120), nullable=True)
    success: Mapped[bool] = mapped_column(Boolean, nullable=False, index=True)
    failure_reason: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_suspicious: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    admin_user: Mapped["AdminUser | None"] = relationship("AdminUser", back_populates="login_attempts")


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_logs"
    __table_args__ = (
        CheckConstraint("status IN ('success', 'failure', 'warning')", name="ck_admin_audit_logs_status"),
        Index("ix_admin_audit_logs_action_created", "action", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    admin_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="success", server_default="success", index=True
    )
    description: Mapped[str] = mapped_column(Text, nullable=False)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    user_agent: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    admin_user: Mapped["AdminUser | None"] = relationship("AdminUser", back_populates="audit_logs")


class CommunicationChannelSetting(Base):
    __tablename__ = "communication_channel_settings"
    __table_args__ = (
        CheckConstraint("channel IN ('sms', 'waba', 'smtp')", name="ck_comm_channel_settings_channel"),
    )

    channel: Mapped[str] = mapped_column(String(16), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    config_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}", server_default="{}")
    secret_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}", server_default="{}")
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )


class CommunicationTemplate(Base):
    __tablename__ = "communication_templates"
    __table_args__ = (
        CheckConstraint("channel IN ('email', 'sms')", name="ck_comm_templates_channel"),
        Index("uq_comm_templates_channel_key", "channel", "template_key", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    channel: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    template_key: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(160), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    subject: Mapped[str | None] = mapped_column(String(255), nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default="")
    dlt_template_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    variables_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default="[]")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )


class ClinicRegistration(Base):
    __tablename__ = "clinic_registrations"
    __table_args__ = (
        CheckConstraint("clinic_type IN ('individual', 'group')", name="ck_clinic_registrations_type"),
        CheckConstraint("status IN ('active', 'pending', 'suspended')", name="ck_clinic_registrations_status"),
        CheckConstraint(
            "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
            name="ck_clinic_registrations_daily_summary_hour_ist",
        ),
        CheckConstraint(
            "early_queue_start_buffer_minutes >= 0 AND early_queue_start_buffer_minutes <= 120",
            name="ck_clinic_registrations_early_queue_start_buffer_minutes",
        ),
        CheckConstraint(
            "kiosk_success_reset_seconds >= 2 AND kiosk_success_reset_seconds <= 60",
            name="ck_clinic_registrations_kiosk_success_reset_seconds",
        ),
        CheckConstraint(
            "kiosk_error_reset_seconds >= 2 AND kiosk_error_reset_seconds <= 60",
            name="ck_clinic_registrations_kiosk_error_reset_seconds",
        ),
        CheckConstraint(
            "trial_status IS NULL OR trial_status IN ('active', 'expired', 'converted')",
            name="ck_clinic_registrations_trial_status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    phone: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    email: Mapped[str | None] = mapped_column(String(255), unique=True, nullable=True, index=True)
    clinic_name: Mapped[str] = mapped_column(String(180), nullable=False)
    slug: Mapped[str] = mapped_column(String(160), unique=True, nullable=False, index=True)
    token_prefix: Mapped[str | None] = mapped_column(String(12), nullable=True)
    clinic_type: Mapped[str] = mapped_column(String(24), nullable=False)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    pincode: Mapped[str | None] = mapped_column(String(12), nullable=True)
    country: Mapped[str | None] = mapped_column(String(80), nullable=True)
    state: Mapped[str | None] = mapped_column(String(120), nullable=True)
    city: Mapped[str | None] = mapped_column(String(120), nullable=True)
    address_line_1: Mapped[str | None] = mapped_column(String(255), nullable=True)
    address_line_2: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", server_default="active")
    daily_summary_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    daily_summary_hour_ist: Mapped[int | None] = mapped_column(Integer, nullable=True)
    early_queue_start_buffer_minutes: Mapped[int] = mapped_column(
        Integer, nullable=False, default=30, server_default="30"
    )
    kiosk_success_reset_seconds: Mapped[int] = mapped_column(
        Integer, nullable=False, default=8, server_default="8"
    )
    kiosk_error_reset_seconds: Mapped[int] = mapped_column(
        Integer, nullable=False, default=6, server_default="6"
    )
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    phone_verified_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consent_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    trial_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    trial_ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    trial_status: Mapped[str | None] = mapped_column(String(24), nullable=True, index=True)
    subscription_plan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("subscription_plans.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    plan_assigned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    plan_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    plan_expires_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    subscription_plan: Mapped["SubscriptionPlan | None"] = relationship(
        "SubscriptionPlan", foreign_keys=[subscription_plan_id]
    )
    sessions: Mapped[list["ClinicSession"]] = relationship(
        "ClinicSession", back_populates="clinic", cascade="all, delete-orphan"
    )
    auth_challenges: Mapped[list["ClinicAuthChallenge"]] = relationship(
        "ClinicAuthChallenge", back_populates="clinic", cascade="all, delete-orphan"
    )
    branches: Mapped[list["ClinicBranch"]] = relationship(
        "ClinicBranch", back_populates="clinic", cascade="all, delete-orphan"
    )
    doctors: Mapped[list["ClinicDoctor"]] = relationship(
        "ClinicDoctor", back_populates="clinic", cascade="all, delete-orphan"
    )
    opd_rooms: Mapped[list["ClinicOpdRoom"]] = relationship(
        "ClinicOpdRoom", back_populates="clinic", cascade="all, delete-orphan"
    )


class ClinicSession(Base):
    __tablename__ = "clinic_sessions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_clinic_sessions_status"),
        Index("ix_clinic_sessions_clinic_status", "clinic_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    session_token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(128), nullable=False)
    device_name: Mapped[str] = mapped_column(String(160), nullable=False)
    browser: Mapped[str] = mapped_column(String(120), nullable=False)
    operating_system: Mapped[str] = mapped_column(String(120), nullable=False)
    ip_address: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration", back_populates="sessions")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch", back_populates="sessions")


class ClinicAuthChallenge(Base):
    __tablename__ = "clinic_auth_challenges"
    __table_args__ = (
        CheckConstraint(
            "purpose IN ('login_otp', 'password_reset_otp', 'password_reset_link')",
            name="ck_clinic_auth_challenges_purpose",
        ),
        CheckConstraint(
            "channel IN ('sms', 'email')",
            name="ck_clinic_auth_challenges_channel",
        ),
        Index(
            "ix_clinic_auth_challenges_clinic_purpose_created",
            "clinic_id",
            "purpose",
            "created_at",
        ),
        Index(
            "ix_clinic_auth_challenges_dest_purpose_created",
            "destination",
            "purpose",
            "created_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    purpose: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    destination: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    code_hash: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    token_hash: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration", back_populates="auth_challenges")


class ClinicBranch(Base):
    __tablename__ = "clinic_branches"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_clinic_branches_status"),
        CheckConstraint(
            "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
            name="ck_clinic_branches_daily_summary_hour_ist",
        ),
        CheckConstraint(
            "kiosk_success_reset_seconds IS NULL OR (kiosk_success_reset_seconds >= 2 AND kiosk_success_reset_seconds <= 60)",
            name="ck_clinic_branches_kiosk_success_reset_seconds",
        ),
        CheckConstraint(
            "kiosk_error_reset_seconds IS NULL OR (kiosk_error_reset_seconds >= 2 AND kiosk_error_reset_seconds <= 60)",
            name="ck_clinic_branches_kiosk_error_reset_seconds",
        ),
        Index("ix_clinic_branches_clinic_status", "clinic_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_name: Mapped[str] = mapped_column(String(160), nullable=False)
    branch_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    token_prefix: Mapped[str | None] = mapped_column(String(12), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(24), nullable=True)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pincode: Mapped[str] = mapped_column(String(12), nullable=False)
    country: Mapped[str] = mapped_column(String(80), nullable=False)
    state: Mapped[str] = mapped_column(String(120), nullable=False)
    city: Mapped[str] = mapped_column(String(120), nullable=False)
    address_line_1: Mapped[str] = mapped_column(String(255), nullable=False)
    address_line_2: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    daily_summary_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    daily_summary_hour_ist: Mapped[int | None] = mapped_column(Integer, nullable=True)
    kiosk_success_reset_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    kiosk_error_reset_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    login_id: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True, index=True)
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    login_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    credentials_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration", back_populates="branches")
    doctors: Mapped[list["ClinicDoctor"]] = relationship("ClinicDoctor", back_populates="branch")
    doctor_mappings: Mapped[list["ClinicDoctorBranchMapping"]] = relationship(
        "ClinicDoctorBranchMapping", back_populates="branch", cascade="all, delete-orphan"
    )
    sessions: Mapped[list["ClinicSession"]] = relationship(
        "ClinicSession", back_populates="branch", cascade="all, delete-orphan"
    )
    opd_rooms: Mapped[list["ClinicOpdRoom"]] = relationship(
        "ClinicOpdRoom", back_populates="branch", cascade="all, delete-orphan"
    )


class ClinicOpdRoom(Base):
    __tablename__ = "clinic_opd_rooms"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_clinic_opd_rooms_status"),
        Index("ix_clinic_opd_rooms_clinic_status", "clinic_id", "status"),
        Index("ix_clinic_opd_rooms_clinic_branch_status", "clinic_id", "branch_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    room_name: Mapped[str] = mapped_column(String(80), nullable=False)
    room_code: Mapped[str | None] = mapped_column(String(24), nullable=True)
    floor_or_wing: Mapped[str | None] = mapped_column(String(80), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration", back_populates="opd_rooms")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch", back_populates="opd_rooms")
    slots: Mapped[list["ClinicDoctorSlot"]] = relationship("ClinicDoctorSlot", back_populates="room")


class DoctorSpecialization(Base):
    __tablename__ = "doctor_specializations"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_doctor_specializations_status"),
        Index("ix_doctor_specializations_status_name", "status", "name"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    doctors: Mapped[list["ClinicDoctor"]] = relationship("ClinicDoctor", back_populates="specialization_ref")


class DoctorAccount(Base):
    __tablename__ = "doctor_accounts"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'active', 'suspended')", name="ck_doctor_accounts_status"),
        CheckConstraint(
            "salutation IS NULL OR salutation IN ('Dr.', 'Prof.', 'Prof. Dr.', 'Mr.', 'Mrs.', 'Ms.')",
            name="ck_doctor_accounts_salutation",
        ),
        CheckConstraint(
            "daily_summary_hour_ist IS NULL OR (daily_summary_hour_ist >= 0 AND daily_summary_hour_ist <= 23)",
            name="ck_doctor_accounts_daily_summary_hour_ist",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    phone: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    salutation: Mapped[str | None] = mapped_column(String(24), nullable=True)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    phone_verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="pending", server_default="pending", index=True
    )
    daily_summary_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    daily_summary_hour_ist: Mapped[int | None] = mapped_column(Integer, nullable=True)
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    sessions: Mapped[list["DoctorSession"]] = relationship(
        "DoctorSession", back_populates="doctor_account", cascade="all, delete-orphan"
    )
    auth_challenges: Mapped[list["DoctorAuthChallenge"]] = relationship(
        "DoctorAuthChallenge", back_populates="doctor_account", cascade="all, delete-orphan"
    )
    clinic_doctors: Mapped[list["ClinicDoctor"]] = relationship(
        "ClinicDoctor", back_populates="doctor_account"
    )


class DoctorSession(Base):
    __tablename__ = "doctor_sessions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_doctor_sessions_status"),
        Index("ix_doctor_sessions_account_status", "doctor_account_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    session_token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(128), nullable=False)
    device_name: Mapped[str] = mapped_column(String(160), nullable=False)
    browser: Mapped[str] = mapped_column(String(120), nullable=False)
    operating_system: Mapped[str] = mapped_column(String(120), nullable=False)
    ip_address: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )

    doctor_account: Mapped["DoctorAccount"] = relationship("DoctorAccount", back_populates="sessions")


class DoctorAuthChallenge(Base):
    __tablename__ = "doctor_auth_challenges"
    __table_args__ = (
        CheckConstraint(
            "purpose IN ('invite_setup', 'invite_otp', 'password_reset_otp', 'login_otp')",
            name="ck_doctor_auth_challenges_purpose",
        ),
        CheckConstraint(
            "channel IN ('link', 'sms', 'email')",
            name="ck_doctor_auth_challenges_channel",
        ),
        Index(
            "ix_doctor_auth_challenges_account_purpose_created",
            "doctor_account_id",
            "purpose",
            "created_at",
        ),
        Index(
            "ix_doctor_auth_challenges_dest_purpose_created",
            "destination",
            "purpose",
            "created_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    clinic_doctor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="SET NULL"), nullable=True, index=True
    )
    purpose: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    destination: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    code_hash: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    token_hash: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    doctor_account: Mapped["DoctorAccount"] = relationship("DoctorAccount", back_populates="auth_challenges")
    clinic_doctor: Mapped["ClinicDoctor | None"] = relationship("ClinicDoctor")


class ClinicDoctor(Base):
    __tablename__ = "clinic_doctors"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_clinic_doctors_status"),
        CheckConstraint(
            "salutation IS NULL OR salutation IN ('Dr.', 'Prof.', 'Prof. Dr.', 'Mr.', 'Mrs.', 'Ms.')",
            name="ck_clinic_doctors_salutation",
        ),
        CheckConstraint(
            "portal_link_status IN ('not_invited', 'invite_sent', 'pending_acceptance', 'accepted', 'declined')",
            name="ck_clinic_doctors_portal_link_status",
        ),
        Index("ix_clinic_doctors_clinic_status", "clinic_id", "status"),
        Index("ix_clinic_doctors_account_link_status", "doctor_account_id", "portal_link_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    specialization_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_specializations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    doctor_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    portal_link_status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="not_invited", server_default="not_invited", index=True
    )
    invited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    invite_responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    salutation: Mapped[str | None] = mapped_column(String(24), nullable=True)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    token_prefix: Mapped[str | None] = mapped_column(String(12), nullable=True)
    specialization: Mapped[str] = mapped_column(String(120), nullable=False)
    qualification: Mapped[str | None] = mapped_column(String(160), nullable=True)
    registration_number: Mapped[str | None] = mapped_column(String(80), nullable=True)
    phone_country_code: Mapped[str | None] = mapped_column(
        String(12), nullable=True, default="+91", server_default="+91"
    )
    phone: Mapped[str | None] = mapped_column(String(24), nullable=True)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    clinic_days: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    clinic_start_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    clinic_end_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    experience_years: Mapped[int | None] = mapped_column(Integer, nullable=True)
    consultation_fee: Mapped[int | None] = mapped_column(Integer, nullable=True)
    avg_consultation_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True, default=15, server_default="15")
    bio: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration | None"] = relationship("ClinicRegistration", back_populates="doctors")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch", back_populates="doctors")
    specialization_ref: Mapped["DoctorSpecialization | None"] = relationship(
        "DoctorSpecialization", back_populates="doctors"
    )
    doctor_account: Mapped["DoctorAccount | None"] = relationship(
        "DoctorAccount", back_populates="clinic_doctors"
    )
    slots: Mapped[list["ClinicDoctorSlot"]] = relationship(
        "ClinicDoctorSlot",
        back_populates="doctor",
        cascade="all, delete-orphan",
        order_by="ClinicDoctorSlot.display_order, ClinicDoctorSlot.start_time",
    )
    unavailabilities: Mapped[list["ClinicDoctorUnavailability"]] = relationship(
        "ClinicDoctorUnavailability",
        back_populates="doctor",
        cascade="all, delete-orphan",
        order_by="ClinicDoctorUnavailability.unavailable_date, ClinicDoctorUnavailability.slot_start_time",
    )
    branch_mappings: Mapped[list["ClinicDoctorBranchMapping"]] = relationship(
        "ClinicDoctorBranchMapping",
        back_populates="doctor",
        cascade="all, delete-orphan",
        order_by="ClinicDoctorBranchMapping.created_at",
    )


class ClinicDoctorBranchMapping(Base):
    __tablename__ = "clinic_doctor_branch_mappings"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_doctor_branch_mappings_status"),
        UniqueConstraint("doctor_id", "branch_id", name="uq_doctor_branch_mapping"),
        Index("ix_doctor_branch_mappings_branch_status", "branch_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=False, index=True
    )
    clinic_days: Mapped[list[str] | None] = mapped_column(JSONB, nullable=True)
    clinic_start_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    clinic_end_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor", back_populates="branch_mappings")
    branch: Mapped["ClinicBranch"] = relationship("ClinicBranch", back_populates="doctor_mappings")


class ClinicDoctorSlot(Base):
    __tablename__ = "clinic_doctor_slots"
    __table_args__ = (
        CheckConstraint(
            "day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')",
            name="ck_clinic_doctor_slots_day_of_week",
        ),
        Index("ix_clinic_doctor_slots_doctor_day_start", "doctor_id", "day_of_week", "start_time"),
        Index("ix_clinic_doctor_slots_doctor_branch_day", "doctor_id", "branch_id", "day_of_week"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    room_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"), nullable=True, index=True
    )
    day_of_week: Mapped[str] = mapped_column(String(10), nullable=False)
    start_time: Mapped[str] = mapped_column(String(10), nullable=False)
    end_time: Mapped[str] = mapped_column(String(10), nullable=False)
    label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    display_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    online_booking_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor", back_populates="slots")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    room: Mapped["ClinicOpdRoom | None"] = relationship("ClinicOpdRoom", back_populates="slots")
    unavailabilities: Mapped[list["ClinicDoctorUnavailability"]] = relationship(
        "ClinicDoctorUnavailability", back_populates="slot", cascade="all, delete-orphan"
    )


class ClinicDoctorUnavailability(Base):
    __tablename__ = "clinic_doctor_unavailabilities"
    __table_args__ = (
        Index("ix_clinic_doctor_unavailabilities_doctor_date", "doctor_id", "unavailable_date"),
        Index(
            "ix_clinic_doctor_unavailabilities_doctor_branch_date",
            "doctor_id",
            "branch_id",
            "unavailable_date",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    unavailable_date: Mapped[date] = mapped_column(Date, nullable=False)
    slot_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctor_slots.id", ondelete="CASCADE"), nullable=True, index=True
    )
    slot_start_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    slot_end_time: Mapped[str | None] = mapped_column(String(10), nullable=True)
    slot_label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    is_full_day: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default=text("true"))
    reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor", back_populates="unavailabilities")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    slot: Mapped["ClinicDoctorSlot | None"] = relationship("ClinicDoctorSlot", back_populates="unavailabilities")


class ClinicRegistrationOtpChallenge(Base):
    __tablename__ = "clinic_registration_otp_challenges"
    __table_args__ = (
        Index("ix_clinic_reg_otp_phone_created", "phone", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    phone: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    otp_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verification_token_hash: Mapped[str | None] = mapped_column(
        String(128), unique=True, nullable=True, index=True
    )
    verification_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )


class CommunicationLog(Base):
    __tablename__ = "communication_logs"
    __table_args__ = (
        CheckConstraint("channel IN ('sms', 'email')", name="ck_comm_logs_channel"),
        CheckConstraint("owner_type IN ('clinic', 'patient', 'doctor', 'admin')", name="ck_comm_logs_owner_type"),
        CheckConstraint("status IN ('sent', 'failed', 'queued')", name="ck_comm_logs_status"),
        Index("ix_comm_logs_channel_created", "channel", "created_at"),
        Index("ix_comm_logs_owner_type_created", "owner_type", "created_at"),
        Index("ix_comm_logs_status_created", "status", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    channel: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    recipient: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    owner_name: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    owner_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    template_key: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    subject: Mapped[str | None] = mapped_column(String(255), nullable=True)
    message_preview: Mapped[str | None] = mapped_column(Text, nullable=True)
    provider: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="sent", server_default="sent", index=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    gateway_response: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )


class PatientAccount(Base):
    __tablename__ = "patient_accounts"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'suspended')", name="ck_patient_accounts_status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    phone: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    gender: Mapped[str | None] = mapped_column(String(24), nullable=True)
    age: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    consent_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    sessions: Mapped[list["PatientSession"]] = relationship(
        "PatientSession", back_populates="patient", cascade="all, delete-orphan"
    )
    bookings: Mapped[list["QueueBooking"]] = relationship(
        "QueueBooking", back_populates="patient"
    )


class PatientSession(Base):
    __tablename__ = "patient_sessions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    patient_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patient_accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(128), nullable=False)
    remember_me: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(Text, nullable=True)
    device_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    browser: Mapped[str | None] = mapped_column(String(120), nullable=True)
    operating_system: Mapped[str | None] = mapped_column(String(120), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)

    patient: Mapped["PatientAccount"] = relationship("PatientAccount", back_populates="sessions")


class PatientOtpChallenge(Base):
    __tablename__ = "patient_otp_challenges"
    __table_args__ = (
        CheckConstraint(
            "purpose IN ('patient_login', 'guest_booking')",
            name="ck_patient_otp_challenges_purpose",
        ),
        Index("ix_patient_otp_phone_purpose_created", "phone", "purpose", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    purpose: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    phone: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    otp_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    attempt_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=5, server_default="5")
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    verification_token_hash: Mapped[str | None] = mapped_column(
        String(128), unique=True, nullable=True, index=True
    )
    verification_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )


class QueueBooking(Base):
    __tablename__ = "queue_bookings"
    __table_args__ = (
        CheckConstraint(
            "booking_source IN ('qr_guest', 'qr_patient', 'portal_guest', 'walk_in', 'phone')",
            name="ck_queue_bookings_source",
        ),
        CheckConstraint(
            "status IN ('booked', 'checked_in', 'in_consultation', 'completed', 'missed', 'cancelled', 'no_show')",
            name="ck_queue_bookings_status",
        ),
        Index(
            "ix_queue_bookings_slot_lookup",
            "doctor_id",
            "branch_id",
            "booking_date",
            "slot_start_time",
            "slot_end_time",
        ),
        Index("ix_queue_bookings_clinic_date_status", "clinic_id", "booking_date", "status"),
        Index("ix_queue_bookings_patient_date", "patient_id", "booking_date"),
        Index("ix_queue_bookings_phone_date", "patient_phone", "booking_date"),
        Index(
            "ix_queue_bookings_due_reminder",
            "booking_date",
            "status",
            postgresql_where=text("reminder_sent_at IS NULL"),
        ),
        Index(
            "uq_queue_bookings_room_date_token_code",
            "room_id",
            "booking_date",
            "token_code",
            unique=True,
            postgresql_where=text(
                "room_id IS NOT NULL AND token_code !~ '^([A-Z0-9]{2,6}-[A-Z0-9]{2,6}-[0-9]{2,}|T-[0-9]{2,})$'"
            ),
        ),
        Index(
            "uq_queue_bookings_unassigned_no_branch_token",
            "clinic_id",
            "booking_date",
            "token_code",
            unique=True,
            postgresql_where=text(
                "room_id IS NULL AND branch_id IS NULL AND token_code !~ '^([A-Z0-9]{2,6}-[A-Z0-9]{2,6}-[0-9]{2,}|T-[0-9]{2,})$'"
            ),
        ),
        Index(
            "uq_queue_bookings_unassigned_with_branch_token",
            "clinic_id",
            "branch_id",
            "booking_date",
            "token_code",
            unique=True,
            postgresql_where=text(
                "room_id IS NULL AND branch_id IS NOT NULL AND token_code !~ '^([A-Z0-9]{2,6}-[A-Z0-9]{2,6}-[0-9]{2,}|T-[0-9]{2,})$'"
            ),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    slot_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctor_slots.id", ondelete="SET NULL"), nullable=True, index=True
    )
    room_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"), nullable=True, index=True
    )
    room_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    patient_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patient_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    booking_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    slot_start_time: Mapped[str] = mapped_column(String(10), nullable=False)
    slot_end_time: Mapped[str] = mapped_column(String(10), nullable=False)
    slot_label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    token_number: Mapped[int] = mapped_column(Integer, nullable=False)
    token_code: Mapped[str] = mapped_column(String(24), nullable=False)
    check_in_code: Mapped[str] = mapped_column(
        String(43), nullable=False, unique=True, index=True, default=generate_check_in_code
    )
    queue_position: Mapped[int] = mapped_column(Integer, nullable=False)
    booking_source: Mapped[str] = mapped_column(
        String(32), nullable=False, default="qr_guest", server_default="qr_guest"
    )
    patient_name: Mapped[str] = mapped_column(String(160), nullable=False)
    patient_phone: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    patient_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    patient_age: Mapped[int | None] = mapped_column(Integer, nullable=True)
    patient_gender: Mapped[str | None] = mapped_column(String(24), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    avg_consultation_minutes: Mapped[int] = mapped_column(
        Integer, nullable=False, default=15, server_default="15"
    )
    tentative_time: Mapped[str] = mapped_column(String(10), nullable=False)
    recommended_arrival_time: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="booked", server_default="booked", index=True
    )
    checked_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    called_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    consultation_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_overbooked: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    overbook_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    miss_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    last_missed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_late: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=text("false"))
    late_inserted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    rescheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reschedule_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    previous_schedule_summary: Mapped[str | None] = mapped_column(String(255), nullable=True)
    reschedule_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_priority_override: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    priority_override_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    priority_override_by: Mapped[str | None] = mapped_column(String(160), nullable=True)
    priority_override_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    reminder_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    turn_alerts_sent: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor")
    slot: Mapped["ClinicDoctorSlot | None"] = relationship("ClinicDoctorSlot")
    room: Mapped["ClinicOpdRoom | None"] = relationship("ClinicOpdRoom")
    patient: Mapped["PatientAccount | None"] = relationship("PatientAccount", back_populates="bookings")


class QueueSession(Base):
    __tablename__ = "queue_sessions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'paused', 'stopped', 'ended')",
            name="ck_queue_sessions_status",
        ),
        Index(
            "ix_queue_sessions_clinic_date_status",
            "clinic_id",
            "queue_date",
            "status",
        ),
        Index(
            "uq_queue_sessions_slot_no_branch",
            "doctor_id",
            "queue_date",
            "slot_start_time",
            "slot_end_time",
            unique=True,
            postgresql_where=text("branch_id IS NULL"),
        ),
        Index(
            "uq_queue_sessions_slot_with_branch",
            "doctor_id",
            "branch_id",
            "queue_date",
            "slot_start_time",
            "slot_end_time",
            unique=True,
            postgresql_where=text("branch_id IS NOT NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    slot_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctor_slots.id", ondelete="SET NULL"), nullable=True, index=True
    )
    room_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_opd_rooms.id", ondelete="SET NULL"), nullable=True, index=True
    )
    queue_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    slot_start_time: Mapped[str] = mapped_column(String(10), nullable=False)
    slot_end_time: Mapped[str] = mapped_column(String(10), nullable=False)
    slot_label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )
    status_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    paused_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    stopped_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    online_booking_enabled_override: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    online_booking_closed_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    online_booking_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor")
    slot: Mapped["ClinicDoctorSlot | None"] = relationship("ClinicDoctorSlot")
    room: Mapped["ClinicOpdRoom | None"] = relationship("ClinicOpdRoom")


class InAppNotification(Base):
    __tablename__ = "in_app_notifications"
    __table_args__ = (
        CheckConstraint(
            "recipient_scope IN ('super_admin', 'clinic', 'patient')",
            name="ck_in_app_notifications_recipient_scope",
        ),
        Index(
            "ix_in_app_notifications_scope_read_created",
            "recipient_scope",
            "is_read",
            "created_at",
        ),
        Index(
            "ix_in_app_notifications_clinic_read_created",
            "clinic_id",
            "is_read",
            "created_at",
        ),
        Index(
            "ix_in_app_notifications_clinic_branch_read_created",
            "clinic_id",
            "branch_id",
            "is_read",
            "created_at",
        ),
        Index(
            "ix_in_app_notifications_patient_read_created",
            "patient_id",
            "is_read",
            "created_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    recipient_scope: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    patient_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patient_accounts.id", ondelete="CASCADE"), nullable=True, index=True
    )
    event_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(180), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    metadata_json: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    is_read: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false"), index=True
    )
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    clinic: Mapped["ClinicRegistration | None"] = relationship("ClinicRegistration")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    patient: Mapped["PatientAccount | None"] = relationship("PatientAccount")


class SupportTicket(Base):
    __tablename__ = "support_tickets"
    __table_args__ = (
        CheckConstraint(
            "requester_type IN ('patient', 'clinic')",
            name="ck_support_tickets_requester_type",
        ),
        CheckConstraint(
            "target_type IN ('clinic', 'system')",
            name="ck_support_tickets_target_type",
        ),
        CheckConstraint(
            "status IN ('open', 'replied', 'resolved')",
            name="ck_support_tickets_status",
        ),
        CheckConstraint(
            "resolved_by_type IS NULL OR resolved_by_type IN ('patient', 'clinic', 'super_admin')",
            name="ck_support_tickets_resolved_by_type",
        ),
        Index(
            "ix_support_tickets_target_status_created",
            "target_type",
            "status",
            "created_at",
        ),
        Index(
            "ix_support_tickets_target_clinic_status",
            "target_clinic_id",
            "target_branch_id",
            "status",
        ),
        Index(
            "ix_support_tickets_req_patient_created",
            "requester_patient_id",
            "created_at",
        ),
        Index(
            "ix_support_tickets_req_clinic_created",
            "requester_clinic_id",
            "requester_branch_id",
            "created_at",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    ticket_number: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    requester_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    target_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    category_key: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    category_label: Mapped[str] = mapped_column(String(120), nullable=False)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="open", server_default="open", index=True
    )
    requester_patient_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patient_accounts.id", ondelete="CASCADE"), nullable=True, index=True
    )
    requester_clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    requester_branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    target_clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    target_branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    booking_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("queue_bookings.id", ondelete="SET NULL"), nullable=True, index=True
    )
    metadata_json: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolved_by_type: Mapped[str | None] = mapped_column(String(24), nullable=True)
    resolved_by_label: Mapped[str | None] = mapped_column(String(180), nullable=True)
    last_reply_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    clinic_last_read_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    requester_patient: Mapped["PatientAccount | None"] = relationship(
        "PatientAccount", foreign_keys=[requester_patient_id]
    )
    requester_clinic: Mapped["ClinicRegistration | None"] = relationship(
        "ClinicRegistration", foreign_keys=[requester_clinic_id]
    )
    requester_branch: Mapped["ClinicBranch | None"] = relationship(
        "ClinicBranch", foreign_keys=[requester_branch_id]
    )
    target_clinic: Mapped["ClinicRegistration | None"] = relationship(
        "ClinicRegistration", foreign_keys=[target_clinic_id]
    )
    target_branch: Mapped["ClinicBranch | None"] = relationship(
        "ClinicBranch", foreign_keys=[target_branch_id]
    )
    booking: Mapped["QueueBooking | None"] = relationship("QueueBooking", foreign_keys=[booking_id])
    replies: Mapped[list["SupportTicketReply"]] = relationship(
        "SupportTicketReply",
        back_populates="ticket",
        cascade="all, delete-orphan",
        order_by="SupportTicketReply.created_at",
    )
    all_attachments: Mapped[list["SupportTicketAttachment"]] = relationship(
        "SupportTicketAttachment",
        back_populates="ticket",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    attachments: Mapped[list["SupportTicketAttachment"]] = relationship(
        "SupportTicketAttachment",
        primaryjoin="and_(SupportTicket.id == SupportTicketAttachment.ticket_id, SupportTicketAttachment.reply_id.is_(None))",
        order_by="SupportTicketAttachment.created_at",
        viewonly=True,
    )


class SupportTicketReply(Base):
    __tablename__ = "support_ticket_replies"
    __table_args__ = (
        CheckConstraint(
            "sender_type IN ('patient', 'clinic', 'super_admin')",
            name="ck_support_ticket_replies_sender_type",
        ),
        Index("ix_support_ticket_replies_ticket_created", "ticket_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    ticket_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("support_tickets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sender_type: Mapped[str] = mapped_column(String(24), nullable=False)
    sender_label: Mapped[str] = mapped_column(String(180), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    ticket: Mapped["SupportTicket"] = relationship("SupportTicket", back_populates="replies")
    attachments: Mapped[list["SupportTicketAttachment"]] = relationship(
        "SupportTicketAttachment",
        back_populates="reply",
        cascade="all, delete-orphan",
        order_by="SupportTicketAttachment.created_at",
    )


class SupportTicketAttachment(Base):
    __tablename__ = "support_ticket_attachments"
    __table_args__ = (
        Index("ix_support_ticket_attachments_ticket_reply", "ticket_id", "reply_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    ticket_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("support_tickets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    reply_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("support_ticket_replies.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), nullable=False)
    file_size: Mapped[int] = mapped_column(Integer, nullable=False)
    content: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    ticket: Mapped["SupportTicket"] = relationship("SupportTicket", back_populates="all_attachments")
    reply: Mapped["SupportTicketReply | None"] = relationship(
        "SupportTicketReply", back_populates="attachments"
    )


class SubscriptionPlan(Base):
    __tablename__ = "subscription_plans"
    __table_args__ = (
        CheckConstraint(
            "target_type IN ('individual', 'group', 'both')",
            name="ck_subscription_plans_target_type",
        ),
        CheckConstraint(
            "pricing_model IN ('free_plan', 'per_patient_tiered', 'fixed_monthly_quota')",
            name="ck_subscription_plans_pricing_model",
        ),
        CheckConstraint(
            "billing_cycle IN ('monthly', 'quarterly', 'yearly')",
            name="ck_subscription_plans_billing_cycle",
        ),
        CheckConstraint(
            "status IN ('active', 'inactive')",
            name="ck_subscription_plans_status",
        ),
        CheckConstraint("base_amount >= 0", name="ck_subscription_plans_base_amount"),
        CheckConstraint(
            "monthly_sms_quota IS NULL OR monthly_sms_quota >= 0",
            name="ck_subscription_plans_monthly_sms_quota",
        ),
        CheckConstraint(
            "monthly_email_quota IS NULL OR monthly_email_quota >= 0",
            name="ck_subscription_plans_monthly_email_quota",
        ),
        CheckConstraint(
            "sms_topup_per_unit_price IS NULL OR sms_topup_per_unit_price >= 0",
            name="ck_subscription_plans_sms_topup_rate",
        ),
        CheckConstraint(
            "email_topup_per_unit_price IS NULL OR email_topup_per_unit_price >= 0",
            name="ck_subscription_plans_email_topup_rate",
        ),
        CheckConstraint(
            "trial_days IS NULL OR trial_days >= 0",
            name="ck_subscription_plans_trial_days",
        ),
        CheckConstraint(
            "setup_fee IS NULL OR setup_fee >= 0",
            name="ck_subscription_plans_setup_fee",
        ),
        CheckConstraint(
            "max_clinics IS NULL OR max_clinics >= 1",
            name="ck_subscription_plans_max_clinics",
        ),
        CheckConstraint(
            "max_doctors IS NULL OR max_doctors >= 1",
            name="ck_subscription_plans_max_doctors",
        ),
        Index("ix_subscription_plans_status_order", "status", "display_order"),
        Index("ix_subscription_plans_target_billing", "target_type", "billing_cycle"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    plan_code: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True, index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    target_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    pricing_model: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default="per_patient_tiered",
        server_default="per_patient_tiered",
        index=True,
    )
    billing_cycle: Mapped[str] = mapped_column(
        String(24), nullable=False, default="monthly", server_default="monthly", index=True
    )
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="INR", server_default="INR")
    base_amount: Mapped[float] = mapped_column(
        Numeric(12, 2), nullable=False, default=0, server_default="0"
    )
    monthly_sms_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    monthly_email_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sms_topup_per_unit_price: Mapped[float | None] = mapped_column(Numeric(10, 4), nullable=True)
    email_topup_per_unit_price: Mapped[float | None] = mapped_column(Numeric(10, 4), nullable=True)
    trial_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    setup_fee: Mapped[float | None] = mapped_column(Numeric(12, 2), nullable=True)
    max_clinics: Mapped[int | None] = mapped_column(Integer, nullable=True)
    max_doctors: Mapped[int | None] = mapped_column(Integer, nullable=True)
    features_json: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    custom_highlights_json: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    is_recommended: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    display_order: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0", index=True
    )
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="active", server_default="active", index=True
    )
    created_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    updated_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    patient_tiers: Mapped[list["SubscriptionPlanPatientTier"]] = relationship(
        "SubscriptionPlanPatientTier",
        back_populates="plan",
        cascade="all, delete-orphan",
        order_by="SubscriptionPlanPatientTier.tier_order, SubscriptionPlanPatientTier.min_patients",
    )
    topup_packs: Mapped[list["SubscriptionPlanTopupPack"]] = relationship(
        "SubscriptionPlanTopupPack",
        back_populates="plan",
        cascade="all, delete-orphan",
        order_by="SubscriptionPlanTopupPack.channel, SubscriptionPlanTopupPack.pack_order, SubscriptionPlanTopupPack.quantity",
    )


class SubscriptionPlanPatientTier(Base):
    __tablename__ = "subscription_plan_patient_tiers"
    __table_args__ = (
        CheckConstraint("min_patients >= 1", name="ck_plan_tiers_min_patients"),
        CheckConstraint(
            "max_patients IS NULL OR max_patients >= min_patients",
            name="ck_plan_tiers_max_patients",
        ),
        CheckConstraint("price_per_patient >= 0", name="ck_plan_tiers_price_per_patient"),
        Index("ix_plan_tiers_plan_order", "plan_id", "tier_order"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    plan_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("subscription_plans.id", ondelete="CASCADE"), nullable=False, index=True
    )
    tier_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    min_patients: Mapped[int] = mapped_column(Integer, nullable=False)
    max_patients: Mapped[int | None] = mapped_column(Integer, nullable=True)
    price_per_patient: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    plan: Mapped["SubscriptionPlan"] = relationship("SubscriptionPlan", back_populates="patient_tiers")


class SubscriptionPlanTopupPack(Base):
    __tablename__ = "subscription_plan_topup_packs"
    __table_args__ = (
        CheckConstraint("channel IN ('sms', 'email')", name="ck_plan_topup_packs_channel"),
        CheckConstraint("quantity >= 1", name="ck_plan_topup_packs_quantity"),
        CheckConstraint("price >= 0", name="ck_plan_topup_packs_price"),
        Index("ix_plan_topup_packs_plan_channel_order", "plan_id", "channel", "pack_order"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    plan_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("subscription_plans.id", ondelete="CASCADE"), nullable=False, index=True
    )
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    pack_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    label: Mapped[str | None] = mapped_column(String(80), nullable=True)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    price: Mapped[float] = mapped_column(Numeric(12, 2), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    plan: Mapped["SubscriptionPlan"] = relationship("SubscriptionPlan", back_populates="topup_packs")


class WebsiteEnquiry(Base):
    __tablename__ = "website_enquiries"
    __table_args__ = (
        CheckConstraint(
            "inquiry_type IN ('demo', 'pricing', 'onboarding', 'enterprise', 'support', 'other')",
            name="ck_website_enquiries_inquiry_type",
        ),
        CheckConstraint(
            "clinic_type IS NULL OR clinic_type IN ('individual', 'group', 'hospital', 'other')",
            name="ck_website_enquiries_clinic_type",
        ),
        CheckConstraint(
            "status IN ('new', 'in_review', 'replied', 'converted', 'closed')",
            name="ck_website_enquiries_status",
        ),
        CheckConstraint(
            "ack_email_status IS NULL OR ack_email_status IN ('sent', 'failed', 'skipped')",
            name="ck_website_enquiries_ack_email_status",
        ),
        Index("ix_website_enquiries_status_created", "status", "created_at"),
        Index("ix_website_enquiries_inquiry_type_created", "inquiry_type", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    enquiry_number: Mapped[str] = mapped_column(String(32), unique=True, nullable=False, index=True)
    full_name: Mapped[str] = mapped_column(String(140), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    phone: Mapped[str | None] = mapped_column(String(24), nullable=True, index=True)
    clinic_name: Mapped[str | None] = mapped_column(String(180), nullable=True)
    clinic_type: Mapped[str | None] = mapped_column(String(24), nullable=True)
    state: Mapped[str | None] = mapped_column(String(120), nullable=True)
    city: Mapped[str | None] = mapped_column(String(120), nullable=True)
    inquiry_type: Mapped[str] = mapped_column(
        String(32), nullable=False, default="demo", server_default="demo", index=True
    )
    plan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("subscription_plans.id", ondelete="SET NULL"), nullable=True, index=True
    )
    plan_name: Mapped[str | None] = mapped_column(String(120), nullable=True)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(String(40), nullable=False, default="website", server_default="website")
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="new", server_default="new", index=True
    )
    admin_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    ack_email_status: Mapped[str | None] = mapped_column(String(24), nullable=True)
    ack_email_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_replied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    last_replied_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    plan: Mapped["SubscriptionPlan | None"] = relationship("SubscriptionPlan")
    last_replied_by: Mapped["AdminUser | None"] = relationship(
        "AdminUser", foreign_keys=[last_replied_by_id]
    )
    replies: Mapped[list["WebsiteEnquiryReply"]] = relationship(
        "WebsiteEnquiryReply",
        back_populates="enquiry",
        cascade="all, delete-orphan",
        order_by="WebsiteEnquiryReply.created_at.desc()",
    )


class WebsiteEnquiryReply(Base):
    __tablename__ = "website_enquiry_replies"
    __table_args__ = (
        CheckConstraint(
            "delivery_status IN ('sent', 'failed')",
            name="ck_website_enquiry_replies_delivery_status",
        ),
        Index("ix_website_enquiry_replies_enquiry_created", "enquiry_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    enquiry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("website_enquiries.id", ondelete="CASCADE"), nullable=False, index=True
    )
    sender_admin_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True, index=True
    )
    sender_name: Mapped[str] = mapped_column(String(140), nullable=False)
    sender_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    to_email: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(255), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    delivery_status: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    enquiry: Mapped["WebsiteEnquiry"] = relationship("WebsiteEnquiry", back_populates="replies")
    sender_admin: Mapped["AdminUser | None"] = relationship("AdminUser", foreign_keys=[sender_admin_id])


class FeedbackEntry(Base):
    __tablename__ = "feedback_entries"
    __table_args__ = (
        CheckConstraint(
            "author_role IN ('patient', 'clinic', 'doctor')",
            name="ck_feedback_entries_author_role",
        ),
        CheckConstraint(
            "rating >= 1 AND rating <= 5",
            name="ck_feedback_entries_rating",
        ),
        CheckConstraint(
            "moderation_status IN ('pending', 'approved', 'rejected')",
            name="ck_feedback_entries_moderation_status",
        ),
        CheckConstraint(
            "source IN ('post_booking', 'portal', 'daily_prompt')",
            name="ck_feedback_entries_source",
        ),
        CheckConstraint(
            "deleted_by_role IS NULL OR deleted_by_role IN ('patient', 'clinic', 'doctor', 'admin')",
            name="ck_feedback_entries_deleted_by_role",
        ),
        Index("ix_feedback_entries_role_status_created", "author_role", "moderation_status", "created_at"),
        Index(
            "ix_feedback_entries_public_carousel",
            "moderation_status",
            "is_deleted",
            "moderated_at",
            "created_at",
        ),
        Index("ix_feedback_entries_patient_active", "patient_id", "is_deleted", "created_at"),
        Index("ix_feedback_entries_clinic_active", "clinic_id", "is_deleted", "created_at"),
        Index("ix_feedback_entries_doctor_active", "doctor_account_id", "is_deleted", "created_at"),
        Index("ix_feedback_entries_booking_active", "booking_id", "is_deleted"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    author_role: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    patient_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("patient_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="SET NULL"), nullable=True, index=True
    )
    doctor_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_accounts.id", ondelete="SET NULL"), nullable=True, index=True
    )
    clinic_doctor_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="SET NULL"), nullable=True, index=True
    )
    booking_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("queue_bookings.id", ondelete="SET NULL"), nullable=True, index=True
    )
    author_name: Mapped[str] = mapped_column(String(160), nullable=False)
    author_phone: Mapped[str | None] = mapped_column(String(24), nullable=True)
    author_city: Mapped[str | None] = mapped_column(String(120), nullable=True)
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="portal", server_default="portal")
    rating: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    moderation_status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="pending", server_default="pending", index=True
    )
    moderated_by_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("admin_users.id", ondelete="SET NULL"), nullable=True
    )
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    moderation_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_deleted: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false"), index=True
    )
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_by_role: Mapped[str | None] = mapped_column(String(24), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    patient: Mapped["PatientAccount | None"] = relationship("PatientAccount", foreign_keys=[patient_id])
    clinic: Mapped["ClinicRegistration | None"] = relationship("ClinicRegistration", foreign_keys=[clinic_id])
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch", foreign_keys=[branch_id])
    doctor_account: Mapped["DoctorAccount | None"] = relationship("DoctorAccount", foreign_keys=[doctor_account_id])
    clinic_doctor: Mapped["ClinicDoctor | None"] = relationship("ClinicDoctor", foreign_keys=[clinic_doctor_id])
    booking: Mapped["QueueBooking | None"] = relationship("QueueBooking", foreign_keys=[booking_id])
    moderated_by: Mapped["AdminUser | None"] = relationship("AdminUser", foreign_keys=[moderated_by_id])


class FeedbackPromptState(Base):
    __tablename__ = "feedback_prompt_states"
    __table_args__ = (
        CheckConstraint(
            "actor_role IN ('clinic', 'doctor')",
            name="ck_feedback_prompt_states_actor_role",
        ),
        CheckConstraint(
            "action IN ('dismissed', 'submitted')",
            name="ck_feedback_prompt_states_action",
        ),
        Index(
            "uq_feedback_prompt_clinic_main",
            "clinic_id",
            "prompt_date",
            unique=True,
            postgresql_where=text("actor_role = 'clinic' AND branch_id IS NULL"),
        ),
        Index(
            "uq_feedback_prompt_clinic_branch",
            "clinic_id",
            "branch_id",
            "prompt_date",
            unique=True,
            postgresql_where=text("actor_role = 'clinic' AND branch_id IS NOT NULL"),
        ),
        Index(
            "uq_feedback_prompt_doctor",
            "doctor_account_id",
            "prompt_date",
            unique=True,
            postgresql_where=text("actor_role = 'doctor'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    actor_role: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    clinic_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=True, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    doctor_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("doctor_accounts.id", ondelete="CASCADE"), nullable=True, index=True
    )
    prompt_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(24), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration | None"] = relationship("ClinicRegistration", foreign_keys=[clinic_id])
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch", foreign_keys=[branch_id])
    doctor_account: Mapped["DoctorAccount | None"] = relationship("DoctorAccount", foreign_keys=[doctor_account_id])


class DailySummaryDispatch(Base):
    __tablename__ = "daily_summary_dispatches"
    __table_args__ = (
        CheckConstraint(
            "recipient_type IN ('clinic', 'branch', 'clinic_group', 'doctor')",
            name="ck_daily_summary_dispatches_recipient_type",
        ),
        CheckConstraint(
            "status IN ('claimed', 'sent', 'failed')",
            name="ck_daily_summary_dispatches_status",
        ),
        UniqueConstraint(
            "summary_date",
            "recipient_type",
            "recipient_id",
            name="uq_daily_summary_dispatches_date_type_recipient",
        ),
        Index(
            "ix_daily_summary_dispatches_date_status",
            "summary_date",
            "status",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    summary_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    recipient_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    recipient_id: Mapped[str] = mapped_column(String(128), nullable=False)
    recipient_email: Mapped[str] = mapped_column(String(255), nullable=False)
    template_key: Mapped[str] = mapped_column(String(80), nullable=False)
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="claimed", server_default="claimed"
    )
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    dispatched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )


class FrontDeskUser(Base):
    __tablename__ = "front_desk_users"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'inactive')", name="ck_front_desk_users_status"),
        Index("ix_front_desk_users_clinic_status", "clinic_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_registrations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    branch_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_branches.id", ondelete="CASCADE"), nullable=True, index=True
    )
    display_name: Mapped[str] = mapped_column(String(160), nullable=False)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", server_default="active")
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    branch: Mapped["ClinicBranch | None"] = relationship("ClinicBranch")
    doctor_assignments: Mapped[list["FrontDeskDoctorAssignment"]] = relationship(
        "FrontDeskDoctorAssignment", back_populates="front_desk_user", cascade="all, delete-orphan"
    )
    sessions: Mapped[list["FrontDeskSession"]] = relationship(
        "FrontDeskSession", back_populates="front_desk_user", cascade="all, delete-orphan"
    )


class FrontDeskDoctorAssignment(Base):
    __tablename__ = "front_desk_doctor_assignments"
    __table_args__ = (
        UniqueConstraint(
            "front_desk_user_id",
            "doctor_id",
            name="uq_front_desk_doctor_assignments_user_doctor",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    front_desk_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("front_desk_users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    doctor_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("clinic_doctors.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    front_desk_user: Mapped["FrontDeskUser"] = relationship(
        "FrontDeskUser", back_populates="doctor_assignments"
    )
    doctor: Mapped["ClinicDoctor"] = relationship("ClinicDoctor")


class FrontDeskSession(Base):
    __tablename__ = "front_desk_sessions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'revoked', 'expired')", name="ck_front_desk_sessions_status"),
        Index("ix_front_desk_sessions_user_status", "front_desk_user_id", "status"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    front_desk_user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("front_desk_users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    session_token_hash: Mapped[str] = mapped_column(String(128), unique=True, nullable=False, index=True)
    csrf_token: Mapped[str] = mapped_column(String(128), nullable=False)
    device_name: Mapped[str] = mapped_column(String(160), nullable=False)
    browser: Mapped[str] = mapped_column(String(120), nullable=False)
    operating_system: Mapped[str] = mapped_column(String(120), nullable=False)
    ip_address: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="active", server_default="active", index=True
    )

    front_desk_user: Mapped["FrontDeskUser"] = relationship("FrontDeskUser", back_populates="sessions")


class ClinicTrialMilestoneDispatch(Base):
    __tablename__ = "clinic_trial_milestone_dispatches"
    __table_args__ = (
        CheckConstraint("milestone_days IN (5, 3, 1)", name="ck_clinic_trial_milestone_dispatches_days"),
        UniqueConstraint(
            "clinic_id",
            "milestone_days",
            name="uq_clinic_trial_milestone_dispatches_clinic_days",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    milestone_days: Mapped[int] = mapped_column(Integer, nullable=False)
    clinic_in_app_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    clinic_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    admin_in_app_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    admin_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")


class ClinicPlanExpiryMilestoneDispatch(Base):
    __tablename__ = "clinic_plan_expiry_milestone_dispatches"
    __table_args__ = (
        CheckConstraint("milestone_days IN (5, 3, 1, 0)", name="ck_clinic_plan_expiry_dispatches_days"),
        UniqueConstraint(
            "clinic_id",
            "plan_expires_at",
            "milestone_days",
            name="uq_clinic_plan_expiry_dispatches_clinic_cycle_days",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    subscription_plan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("subscription_plans.id", ondelete="SET NULL"),
        nullable=True,
    )
    plan_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    milestone_days: Mapped[int] = mapped_column(Integer, nullable=False)
    clinic_in_app_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    clinic_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    admin_in_app_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    admin_email_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    subscription_plan: Mapped["SubscriptionPlan | None"] = relationship("SubscriptionPlan")


class ClinicMonthlyMessagingUsage(Base):
    __tablename__ = "clinic_monthly_messaging_usage"
    __table_args__ = (
        CheckConstraint("sms_sent_count >= 0", name="ck_clinic_monthly_usage_sms_sent"),
        CheckConstraint("email_sent_count >= 0", name="ck_clinic_monthly_usage_email_sent"),
        UniqueConstraint(
            "clinic_id",
            "usage_month",
            name="uq_clinic_monthly_messaging_usage_clinic_month",
        ),
        Index("ix_clinic_monthly_usage_month", "usage_month"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    usage_month: Mapped[str] = mapped_column(String(7), nullable=False)
    sms_sent_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    email_sent_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    sms_warning_alert_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    sms_exceeded_alert_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    email_warning_alert_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    email_exceeded_alert_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=utcnow,
        onupdate=utcnow,
        server_default=text("now()"),
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")


class ClinicMessagingTopupCredit(Base):
    __tablename__ = "clinic_messaging_topup_credits"
    __table_args__ = (
        CheckConstraint("channel IN ('sms', 'email')", name="ck_clinic_topup_credits_channel"),
        CheckConstraint("quantity >= 1", name="ck_clinic_topup_credits_quantity"),
        CheckConstraint("amount IS NULL OR amount >= 0", name="ck_clinic_topup_credits_amount"),
        Index(
            "ix_clinic_topup_credits_clinic_month_channel",
            "clinic_id",
            "usage_month",
            "channel",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    usage_month: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    amount: Mapped[float | None] = mapped_column(Numeric(12, 2), nullable=True)
    topup_pack_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("subscription_plan_topup_packs.id", ondelete="SET NULL"),
        nullable=True,
    )
    label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    credited_by_admin_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("admin_users.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    topup_pack: Mapped["SubscriptionPlanTopupPack | None"] = relationship("SubscriptionPlanTopupPack")
    credited_by_admin: Mapped["AdminUser | None"] = relationship("AdminUser")


class ClinicPlanUsageHistory(Base):
    __tablename__ = "clinic_plan_usage_history"
    __table_args__ = (
        CheckConstraint("sms_used >= 0", name="ck_clinic_plan_usage_history_sms_used"),
        CheckConstraint("email_used >= 0", name="ck_clinic_plan_usage_history_email_used"),
        CheckConstraint(
            "transition_reason IN ('trial_converted', 'plan_changed', 'plan_renewed', 'plan_removed')",
            name="ck_clinic_plan_usage_history_reason",
        ),
        Index("ix_clinic_plan_usage_history_clinic_created", "clinic_id", "created_at"),
        Index("ix_clinic_plan_usage_history_clinic_month", "clinic_id", "usage_month"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    clinic_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clinic_registrations.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    subscription_plan_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("subscription_plans.id", ondelete="SET NULL"),
        nullable=True,
    )
    plan_name: Mapped[str] = mapped_column(String(160), nullable=False)
    plan_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    pricing_model: Mapped[str | None] = mapped_column(String(32), nullable=True)
    is_free_trial: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    usage_month: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    period_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    period_ended_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()")
    )
    sms_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    email_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    sms_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    email_quota: Mapped[int | None] = mapped_column(Integer, nullable=True)
    transition_reason: Mapped[str] = mapped_column(String(32), nullable=False)
    changed_by_admin_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("admin_users.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, server_default=text("now()"), index=True
    )

    clinic: Mapped["ClinicRegistration"] = relationship("ClinicRegistration")
    subscription_plan: Mapped["SubscriptionPlan | None"] = relationship("SubscriptionPlan")
    changed_by_admin: Mapped["AdminUser | None"] = relationship("AdminUser")






