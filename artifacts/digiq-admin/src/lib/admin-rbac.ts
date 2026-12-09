import { triggerUnauthorized } from '@/lib/auth';

export type AdminActionKey = 'view' | 'add' | 'edit' | 'status' | 'download';

export type AdminModuleKey =
  | 'dashboard'
  | 'clinics'
  | 'doctors'
  | 'specializations'
  | 'support_tickets'
  | 'email_templates'
  | 'sms_templates'
  | 'communication_settings'
  | 'communication_logs'
  | 'notifications'
  | 'audit_logs'
  | 'sessions'
  | 'admin_users'
  | 'role_master'
  | 'reports_analytics'
  | 'settings';

export type AdminPermissionMatrix = Record<string, Record<AdminActionKey, boolean>>;

export type ClinicScopeType = 'all' | 'pincode' | 'city' | 'custom';

export interface AdminClinicScope {
  scopeType: ClinicScopeType;
  values: string[];
  clinicIds: string[];
}

export interface AdminRoleRecord {
  id: number;
  roleName: string;
  description: string | null;
  status: 'active' | 'inactive' | string;
  isSystem: boolean;
  clinicScope: AdminClinicScope;
  permissions: AdminPermissionMatrix;
  userCount: number;
  createdAt: string;
  updatedAt?: string | null;
}

export interface AdminUserRecord {
  id: string;
  name: string;
  email: string;
  roleId: number;
  roleName: string;
  roleStatus?: string;
  isSuperAdmin?: boolean;
  status: 'active' | 'inactive' | 'suspended' | 'invited' | string;
  invitedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string | null;
}

export interface AdminModuleMeta {
  key: AdminModuleKey;
  label: string;
  group: 'operations' | 'communications' | 'governance';
  route: string;
  actions: AdminActionKey[];
}

export interface AdminMetaClinicItem {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: 'individual' | 'group' | string;
  city: string;
  state: string;
  pincode: string;
  status: string;
  branchCount: number;
}

export interface AdminRbacMeta {
  modules: AdminModuleMeta[];
  cities: string[];
  pincodes: string[];
  clinics: AdminMetaClinicItem[];
}

export interface AdminSessionLike {
  user: { roleId: number; roleName: string };
  isSuperAdmin?: boolean;
  permissions?: AdminPermissionMatrix;
  clinicScope?: AdminClinicScope;
}

export function isAdminSuperAdmin(admin: AdminSessionLike | null | undefined): boolean {
  if (!admin) return false;
  if (admin.isSuperAdmin === true) return true;
  return admin.user.roleId === 1 && admin.user.roleName === 'superadmin';
}

export function hasAdminPermission(
  admin: AdminSessionLike | null | undefined,
  moduleKey: AdminModuleKey,
  action: AdminActionKey = 'view',
): boolean {
  if (!admin) return false;
  if (isAdminSuperAdmin(admin)) return true;
  return Boolean(admin.permissions?.[moduleKey]?.[action]);
}

const API_BASE = `${import.meta.env.BASE_URL}api`;

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export class AdminApiError extends Error {
  status: number;
  data: { error?: string; code?: string; retryAfterSeconds?: number | null } | null;

  constructor(
    message: string,
    status: number,
    data: { error?: string; code?: string; retryAfterSeconds?: number | null } | null = null,
  ) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function adminFetch<T>(
  path: string,
  options: RequestInit & { publicEndpoint?: boolean } = {},
): Promise<T> {
  const { publicEndpoint, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);
  if (!headers.has('Accept')) headers.set('Accept', 'application/json');
  if (rest.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (rest.method || 'GET').toUpperCase();
  if (!publicEndpoint && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrf = readCsrfCookie();
    if (csrf) headers.set('X-CSRF-Token', csrf);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers,
    credentials: 'include',
  });

  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401 && !publicEndpoint) {
      triggerUnauthorized();
    }
    const errMsg =
      (typeof data?.error === 'string' && data.error) ||
      (typeof data?.detail === 'string' && data.detail) ||
      `Request failed (${res.status})`;
    throw new AdminApiError(
      errMsg,
      res.status,
      data as { error?: string; code?: string; retryAfterSeconds?: number | null } | null,
    );
  }

  return data as T;
}

// --- Admin Users & Roles API ---

export function fetchAdminUsersAndRoles() {
  return adminFetch<{ users: AdminUserRecord[]; roles: AdminRoleRecord[] }>('/admin-users');
}

export function fetchAdminRoles() {
  return adminFetch<{ roles: AdminRoleRecord[] }>('/admin-users/roles');
}

export function fetchAdminRbacMeta() {
  return adminFetch<AdminRbacMeta>('/admin-users/meta');
}

export function createAdminUser(payload: { name: string; email: string; roleId: number }) {
  return adminFetch<{
    user: AdminUserRecord;
    emailSent: boolean;
    emailError: string | null;
    message: string;
  }>('/admin-users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateAdminUser(
  userId: string,
  payload: { name: string; email: string; roleId: number },
) {
  return adminFetch<{ user: AdminUserRecord; message: string }>(`/admin-users/${userId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function updateAdminUserStatus(
  userId: string,
  status: 'active' | 'inactive' | 'suspended',
) {
  return adminFetch<{ user: AdminUserRecord; message: string }>(
    `/admin-users/${userId}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    },
  );
}

export function resendAdminUserInvite(userId: string) {
  return adminFetch<{
    user: AdminUserRecord;
    emailSent: boolean;
    emailError: string | null;
    message: string;
  }>(`/admin-users/${userId}/resend-invite`, {
    method: 'POST',
  });
}

export interface RoleSavePayload {
  roleName: string;
  description: string | null;
  status: 'active' | 'inactive';
  clinicScope: AdminClinicScope;
  permissions: AdminPermissionMatrix;
}

export function createAdminRole(payload: RoleSavePayload) {
  return adminFetch<{ role: AdminRoleRecord; message: string }>('/admin-users/roles', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateAdminRole(roleId: number, payload: RoleSavePayload) {
  return adminFetch<{ role: AdminRoleRecord; message: string }>(`/admin-users/roles/${roleId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function updateAdminRoleStatus(roleId: number, status: 'active' | 'inactive') {
  return adminFetch<{ role: AdminRoleRecord; message: string }>(
    `/admin-users/roles/${roleId}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    },
  );
}

// --- Public Auth Token APIs ---

export function requestAdminForgotPassword(email: string) {
  return adminFetch<{ message: string }>('/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
    publicEndpoint: true,
  });
}

export interface AdminTokenValidationResult {
  valid: boolean;
  purpose: 'invite' | 'password_reset';
  name: string;
  email: string;
  roleName: string;
  expiresAt: string | null;
}

export function validateAdminEmailToken(token: string, purpose: 'invite' | 'password_reset') {
  const qs = new URLSearchParams({ token, purpose });
  return adminFetch<AdminTokenValidationResult>(`/auth/token/validate?${qs.toString()}`, {
    publicEndpoint: true,
  });
}

export function completeAdminSetPassword(payload: {
  token: string;
  password: string;
  confirmPassword: string;
}) {
  return adminFetch<{ message: string }>('/auth/set-password', {
    method: 'POST',
    body: JSON.stringify(payload),
    publicEndpoint: true,
  });
}

export function completeAdminResetPassword(payload: {
  token: string;
  password: string;
  confirmPassword: string;
}) {
  return adminFetch<{ message: string; revokedCount?: number }>('/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(payload),
    publicEndpoint: true,
  });
}
