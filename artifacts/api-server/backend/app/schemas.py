from typing import Literal
from pydantic import BaseModel, ConfigDict, EmailStr, Field


class CamelModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class HealthStatus(CamelModel):
    status: str
    service: str = "digiq-fastapi"
    database: str = "connected"


class ErrorResponse(CamelModel):
    error: str
    code: str | None = None
    lockedUntil: str | None = None
    retryAfterSeconds: int | None = None


class ActionMessageResponse(CamelModel):
    message: str
    revokedCount: int | None = None
    revokedSessionId: str | None = None


class LoginInput(CamelModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)
    rememberMe: bool = False


class ForgotPasswordInput(CamelModel):
    email: EmailStr


class ChangePasswordInput(CamelModel):
    currentPassword: str = Field(min_length=1, max_length=256)
    newPassword: str = Field(min_length=12, max_length=256)


class AdminClinicScopeSchema(CamelModel):
    scopeType: Literal["all", "pincode", "city", "custom"] = "all"
    values: list[str] = Field(default_factory=list)
    clinicIds: list[str] = Field(default_factory=list)


class AdminRoleSchema(CamelModel):
    id: int
    roleName: str
    description: str | None = None
    status: str = "active"
    isSystem: bool = False
    clinicScope: AdminClinicScopeSchema = Field(default_factory=AdminClinicScopeSchema)
    permissions: dict[str, dict[str, bool]] = Field(default_factory=dict)
    userCount: int = 0
    createdAt: str
    updatedAt: str | None = None


class AdminUserSchema(CamelModel):
    id: str
    name: str
    email: str
    roleId: int
    roleName: str
    roleStatus: str = "active"
    isSuperAdmin: bool = False
    status: str
    invitedAt: str | None = None
    createdAt: str
    updatedAt: str
    lastLoginAt: str | None = None


class AuthResponse(CamelModel):
    user: AdminUserSchema
    sessionId: str
    csrfToken: str
    message: str


class CurrentAdminResponse(CamelModel):
    user: AdminUserSchema
    currentSessionId: str
    csrfToken: str
    sessionExpiresAt: str
    isSuperAdmin: bool = False
    permissions: dict[str, dict[str, bool]] = Field(default_factory=dict)
    clinicScope: AdminClinicScopeSchema = Field(default_factory=AdminClinicScopeSchema)


class AdminSessionItem(CamelModel):
    id: str
    deviceName: str
    browser: str
    operatingSystem: str
    ipAddress: str
    createdAt: str
    lastActivityAt: str
    expiresAt: str
    revokedAt: str | None = None
    status: Literal["active", "revoked", "expired"]
    isCurrent: bool


class SessionListResponse(CamelModel):
    sessions: list[AdminSessionItem]
    activeCount: int
    totalCount: int


class LoginAttemptItem(CamelModel):
    id: str
    adminUserId: str | None = None
    email: str
    ipAddress: str
    browser: str | None = None
    operatingSystem: str | None = None
    success: bool
    failureReason: str | None = None
    isSuspicious: bool
    createdAt: str


class LoginAttemptListResponse(CamelModel):
    items: list[LoginAttemptItem]
    total: int
    failedCount: int
    suspiciousCount: int


class AuditLogItem(CamelModel):
    id: str
    adminUserId: str | None = None
    adminEmail: str | None = None
    adminName: str | None = None
    action: str
    status: Literal["success", "failure", "warning"]
    description: str
    ipAddress: str | None = None
    userAgent: str | None = None
    createdAt: str


class AuditLogListResponse(CamelModel):
    items: list[AuditLogItem]
    total: int
    availableActions: list[str]


class SecurityPolicy(CamelModel):
    maxFailedAttempts: int
    lockoutDurationMinutes: int
    sessionIdleTimeoutMinutes: int
    sessionAbsoluteTimeoutHours: int
    rateLimitPerMinute: int


class DashboardSummary(CamelModel):
    activeSessionsCount: int
    totalLoginsToday: int
    failedAttempts24h: int
    suspiciousEventsCount: int
    auditEventsTotal: int
    accountStatus: str
    roleName: str
    roleId: int
    lastLoginAt: str | None = None
    securityPolicy: SecurityPolicy
    recentAuditLogs: list[AuditLogItem]
    recentLoginAttempts: list[LoginAttemptItem]


class AdminUserListResponse(CamelModel):
    users: list[AdminUserSchema]
    roles: list[AdminRoleSchema]
