const API_BASE = `${import.meta.env.BASE_URL}api/clinic-auth`;

export const CLINIC_ME_QUERY_KEY = ['clinic-auth', 'me'] as const;

export interface ClinicProfile {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: 'individual' | 'group';
  phone: string;
  email: string | null;
  pincode: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  status: 'active' | 'pending' | 'suspended';
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface ClinicBranchSummary {
  id: string;
  clinicId: string;
  branchName: string;
  branchCode: string | null;
  loginId: string | null;
  loginEnabled: boolean;
  hasPassword: boolean;
  phone: string | null;
  email: string | null;
  pincode: string;
  country: string;
  state: string;
  city: string;
  addressLine1: string;
  addressLine2: string | null;
  isPrimary: boolean;
  status: 'active' | 'inactive';
  lastLoginAt: string | null;
  credentialsSentAt: string | null;
}

export interface ClinicLoginResponse {
  clinic: ClinicProfile;
  sessionScope?: 'clinic' | 'branch';
  branch?: ClinicBranchSummary | null;
  sessionId: string;
  csrfToken: string;
  message: string;
}

export interface CurrentClinicResponse {
  clinic: ClinicProfile;
  sessionScope?: 'clinic' | 'branch';
  branch?: ClinicBranchSummary | null;
  currentSessionId: string;
  csrfToken: string;
  sessionExpiresAt: string;
}

export interface ClinicLogoutResponse {
  message: string;
  revokedSessionId?: string;
}

export interface ClinicAuthErrorPayload {
  error?: string;
  code?: string;
  lockedUntil?: string | null;
  retryAfterSeconds?: number | null;
  remainingAttempts?: number | null;
  details?: string[];
}

export interface ClinicOtpChannelStatus {
  attempted: boolean;
  sent: boolean;
  reason?: string | null;
}

export interface ClinicOtpSendResponse {
  challengeId: string;
  phone: string;
  maskedEmail?: string | null;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  channels: {
    sms: ClinicOtpChannelStatus;
    email?: ClinicOtpChannelStatus;
  };
  message: string;
  devOtp?: string;
}

export interface ClinicForgotPasswordEmailResponse {
  message: string;
  expiresInSeconds: number;
  devResetUrl?: string;
  devResetToken?: string;
}

export interface ClinicForgotPasswordMobileVerifyResponse {
  verified: boolean;
  resetToken: string;
  phone: string;
  clinicName: string;
  expiresInSeconds: number;
}

export interface ClinicResetTokenValidationResponse {
  valid: boolean;
  clinicName: string;
  channel: 'email' | 'sms';
}

export interface ClinicResetPasswordResponse {
  message: string;
}

export interface ClinicChangePasswordResponse {
  message: string;
  revokedSessionCount?: number;
}

export class ClinicAuthApiError extends Error {
  status: number;
  data: ClinicAuthErrorPayload;

  constructor(status: number, data: ClinicAuthErrorPayload) {
    super(data.error || 'Request failed. Please try again.');
    this.name = 'ClinicAuthApiError';
    this.status = status;
    this.data = data;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie.split('; ');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = decodeURIComponent(part.slice(0, idx));
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1));
    }
  }
  return null;
}

async function parseJsonSafe(res: Response): Promise<ClinicAuthErrorPayload> {
  try {
    return (await res.json()) as ClinicAuthErrorPayload;
  } catch {
    return {};
  }
}

export async function loginClinic(payload: {
  identifier: string;
  password: string;
  rememberMe: boolean;
}): Promise<ClinicLoginResponse> {
  const res = await fetch(`${API_BASE}/login`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicLoginResponse;
}

export async function fetchCurrentClinic(): Promise<CurrentClinicResponse | null> {
  const res = await fetch(`${API_BASE}/me`, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });

  if (res.status === 401) {
    return null;
  }

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as CurrentClinicResponse;
}

export async function logoutClinic(csrfToken?: string): Promise<ClinicLogoutResponse> {
  const token = csrfToken || readCookie('digiq_clinic_csrf_token') || '';
  const res = await fetch(`${API_BASE}/logout`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      'X-CSRF-Token': token,
    },
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicLogoutResponse;
}

export async function sendClinicLoginOtp(identifier: string): Promise<ClinicOtpSendResponse> {
  const res = await fetch(`${API_BASE}/otp/send`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ identifier }),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicOtpSendResponse;
}

export async function verifyClinicLoginOtp(payload: {
  challengeId: string;
  otp: string;
  rememberMe: boolean;
}): Promise<ClinicLoginResponse> {
  const res = await fetch(`${API_BASE}/otp/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicLoginResponse;
}

export async function requestClinicPasswordResetEmail(
  email: string,
): Promise<ClinicForgotPasswordEmailResponse> {
  const res = await fetch(`${API_BASE}/forgot-password/email`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ email }),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicForgotPasswordEmailResponse;
}

export async function sendClinicPasswordResetOtp(phone: string): Promise<ClinicOtpSendResponse> {
  const res = await fetch(`${API_BASE}/forgot-password/mobile/send`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ phone }),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicOtpSendResponse;
}

export async function verifyClinicPasswordResetOtp(payload: {
  challengeId: string;
  otp: string;
}): Promise<ClinicForgotPasswordMobileVerifyResponse> {
  const res = await fetch(`${API_BASE}/forgot-password/mobile/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicForgotPasswordMobileVerifyResponse;
}

export async function validateClinicResetToken(
  token: string,
): Promise<ClinicResetTokenValidationResponse> {
  const res = await fetch(`${API_BASE}/reset-password/validate?token=${encodeURIComponent(token)}`, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'application/json' },
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicResetTokenValidationResponse;
}

export async function resetClinicPassword(payload: {
  resetToken: string;
  password: string;
  confirmPassword: string;
}): Promise<ClinicResetPasswordResponse> {
  const res = await fetch(`${API_BASE}/reset-password`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicResetPasswordResponse;
}

export async function changeClinicPassword(
  payload: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  },
  csrfToken?: string,
): Promise<ClinicChangePasswordResponse> {
  const token = csrfToken || readCookie('digiq_clinic_csrf_token') || '';
  const res = await fetch(`${API_BASE}/change-password`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': token,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const data = await parseJsonSafe(res);
    throw new ClinicAuthApiError(res.status, data);
  }

  return (await res.json()) as ClinicChangePasswordResponse;
}
