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

export interface ClinicLoginResponse {
  clinic: ClinicProfile;
  sessionId: string;
  csrfToken: string;
  message: string;
}

export interface CurrentClinicResponse {
  clinic: ClinicProfile;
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
