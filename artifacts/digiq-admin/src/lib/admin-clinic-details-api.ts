import { adminApiUrl } from '@/lib/auth';
import {
  ClinicApiError,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicPatientLookupResponse,
  type ClinicProfile,
  type ClinicQueueSession,
  type ClinicQueueToken,
  type ClinicSlotQueueResponse,
  type DoctorAvailabilityCalendarResponse,
  type DoctorUnavailability,
  type DoctorUnavailabilityBulkDeletePayload,
  type DoctorUnavailabilityPayload,
  type ManualTokenPayload,
  type QueueSessionActionPayload,
  type QueueSessionActionResponse,
  type QueueSessionOnlineBookingPayload,
  type QueueSessionOnlineBookingResponse,
  type QueueTokenStatus,
  type TokenActionPayload,
} from '@/lib/clinic-api';
import type { ClinicQueueApiAdapter } from '@/components/clinic-queue-workspace';
import type { DoctorUnavailabilityApiAdapter } from '@/components/doctor-unavailability-dialog';
import type {
  ClinicQuotaUsageResponse,
  QuotaTopupCreditItem,
} from '@/components/quota-usage-card';

const ADMIN_CLINICS_API = adminApiUrl('/clinics');

function readAdminCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function adminRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readAdminCsrfCookie();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  const res = await fetch(`${ADMIN_CLINICS_API}${path}`, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.detail && typeof data.detail === 'object' ? data.detail : data;
    const message =
      detail?.error ||
      data?.error ||
      (typeof data?.detail === 'string' ? data.detail : null) ||
      `Request failed (${res.status})`;
    const code = detail?.code || data?.code;
    throw new ClinicApiError(message, res.status, code, detail);
  }
  return data as T;
}

function extractFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = header.match(/filename\*?=(?:UTF-8''|"?)([^";\r\n]+)"?/i);
  if (!match || !match[1]) return fallback;
  try {
    return decodeURIComponent(match[1].replace(/^"|"$/g, ''));
  } catch {
    return match[1].replace(/^"|"$/g, '');
  }
}

async function adminDownloadCsv(path: string, fallbackFilename: string): Promise<string> {
  const res = await fetch(`${ADMIN_CLINICS_API}${path}`, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const detail = data?.detail && typeof data.detail === 'object' ? data.detail : data;
    const message =
      detail?.error ||
      data?.error ||
      (typeof data?.detail === 'string' ? data.detail : null) ||
      `Export failed (${res.status})`;
    const code = detail?.code || data?.code;
    throw new ClinicApiError(message, res.status, code, detail);
  }
  const blob = await res.blob();
  const filename = extractFilenameFromDisposition(
    res.headers.get('Content-Disposition'),
    fallbackFilename,
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}

export interface AdminClinicProfile extends ClinicProfile {
  phoneVerifiedAt: string | null;
  emailVerifiedAt: string | null;
  updatedAt: string | null;
}

export interface AdminClinicDetailsStats {
  branchCount: number;
  activeBranchCount: number;
  doctorCount: number;
  activeDoctorCount: number;
  totalSlots: number;
  totalBookings: number;
  todayBookings: number;
  uniquePatients: number;
}

export interface AdminClinicDetailsResponse {
  clinic: AdminClinicProfile;
  shareUrl: string;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
  quotaUsage?: ClinicQuotaUsageResponse;
  stats: AdminClinicDetailsStats;
}

export interface AdminTokenHistoryItem {
  id: string;
  tokenNumber: number;
  tokenCode: string;
  queuePosition: number;
  bookingDate: string;
  slotId: string | null;
  slotStartTime: string;
  slotEndTime: string;
  slotLabel: string | null;
  doctorId: string;
  doctorName: string;
  doctorSpecialization: string | null;
  branchId: string | null;
  branchName: string | null;
  patientId: string | null;
  patientName: string;
  patientPhone: string;
  patientAge: number | null;
  patientGender: string | null;
  notes: string | null;
  bookingSource: 'qr_guest' | 'qr_patient' | 'portal_guest' | 'phone' | 'walk_in';
  bookingSourceLabel: string;
  status: QueueTokenStatus;
  isOverbooked: boolean;
  overbookReason: string | null;
  missCount: number;
  lastMissedAt: string | null;
  isLate: boolean;
  lateInsertedAt: string | null;
  tentativeTime: string;
  tentativeTimeDisplay: string;
  recommendedArrivalTime: string;
  recommendedArrivalTimeDisplay: string;
  checkedInAt: string | null;
  consultationStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string | null;
}

export interface AdminTokenHistoryResponse {
  items: AdminTokenHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
  startDate: string;
  endDate: string;
  summary: {
    total: number;
    completed: number;
    waiting: number;
    inConsultation: number;
    missed: number;
    cancelled: number;
  };
}

export interface AdminClinicPatientItem {
  patientKey: string;
  patientId: string | null;
  fullName: string;
  phone: string;
  email: string | null;
  age: number | null;
  gender: string | null;
  hasAccount: boolean;
  accountStatus: string;
  accountCreatedAt: string | null;
  lastLoginAt: string | null;
  firstBookedAt: string | null;
  lastBookedAt: string | null;
  lastBookingDate: string | null;
  totalBookings: number;
  completedBookings: number;
  activeBookings: number;
  missedBookings: number;
  cancelledBookings: number;
  doctorsVisited: string[];
  branchesVisited: string[];
}

export interface AdminClinicPatientsResponse {
  items: AdminClinicPatientItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface AdminPatientSessionItem {
  id: string;
  deviceName: string | null;
  browser: string | null;
  operatingSystem: string | null;
  ipAddress: string | null;
  createdAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface AdminPatient360Response {
  patient: {
    patientKey: string;
    patientId: string | null;
    fullName: string;
    phone: string;
    email: string | null;
    age: number | null;
    gender: string | null;
    hasAccount: boolean;
    accountStatus: string;
    accountCreatedAt: string | null;
    firstLoginAt: string | null;
    lastLoginAt: string | null;
    sessionCount: number;
    recentSessions: AdminPatientSessionItem[];
    firstBookedAt: string | null;
    lastBookedAt: string | null;
  };
  summary: {
    totalBookings: number;
    completed: number;
    active: number;
    missed: number;
    cancelled: number;
    uniqueDoctors: number;
    uniqueBranches: number;
  };
  appointments: AdminTokenHistoryItem[];
}

export const adminClinicDetailsApi = {
  getClinicDetails(clinicId: string): Promise<AdminClinicDetailsResponse> {
    return adminRequest<AdminClinicDetailsResponse>(`/${encodeURIComponent(clinicId)}/details`);
  },

  getQuotaUsage(clinicId: string, month?: string): Promise<ClinicQuotaUsageResponse> {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return adminRequest<ClinicQuotaUsageResponse>(`/${encodeURIComponent(clinicId)}/quota-usage${qs}`);
  },

  assignPlan(
    clinicId: string,
    planId: string | null,
    options?: {
      planStartedAt?: string | null;
      planExpiresAt?: string | null;
    },
  ): Promise<{ clinic: AdminClinicProfile; quotaUsage: ClinicQuotaUsageResponse; message: string }> {
    return adminRequest(`/${encodeURIComponent(clinicId)}/plan`, {
      method: 'PUT',
      body: JSON.stringify({
        planId,
        ...(options?.planStartedAt ? { planStartedAt: options.planStartedAt } : {}),
        ...(options?.planExpiresAt ? { planExpiresAt: options.planExpiresAt } : {}),
      }),
    });
  },

  creditQuotaTopup(
    clinicId: string,
    payload: {
      channel: 'sms' | 'email';
      topupPackId?: string | null;
      quantity?: number | null;
      amount?: number | null;
      label?: string | null;
      note?: string | null;
      usageMonth?: string | null;
    },
  ): Promise<{ credit: QuotaTopupCreditItem; quotaUsage: ClinicQuotaUsageResponse; message: string }> {
    return adminRequest(`/${encodeURIComponent(clinicId)}/quota-topups`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getTokenHistory(
    clinicId: string,
    params: {
      doctorId?: string | null;
      slotId?: string | null;
      branchId?: string | null;
      startDate?: string | null;
      endDate?: string | null;
      status?: string | null;
      search?: string | null;
      page?: number;
      pageSize?: number;
    },
  ): Promise<AdminTokenHistoryResponse> {
    const qs = new URLSearchParams();
    if (params.doctorId) qs.set('doctorId', params.doctorId);
    if (params.slotId) qs.set('slotId', params.slotId);
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return adminRequest<AdminTokenHistoryResponse>(
      `/${encodeURIComponent(clinicId)}/token-history${query ? `?${query}` : ''}`,
    );
  },

  exportTokenHistoryCsv(
    clinicId: string,
    params: {
      doctorId?: string | null;
      slotId?: string | null;
      branchId?: string | null;
      startDate?: string | null;
      endDate?: string | null;
      status?: string | null;
      search?: string | null;
    },
    fallbackFilename = 'token-history.csv',
  ): Promise<string> {
    const qs = new URLSearchParams();
    if (params.doctorId) qs.set('doctorId', params.doctorId);
    if (params.slotId) qs.set('slotId', params.slotId);
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    const query = qs.toString();
    return adminDownloadCsv(
      `/${encodeURIComponent(clinicId)}/token-history/export${query ? `?${query}` : ''}`,
      fallbackFilename,
    );
  },

  listPatients(
    clinicId: string,
    params: {
      branchId?: string | null;
      search?: string | null;
      page?: number;
      pageSize?: number;
    },
  ): Promise<AdminClinicPatientsResponse> {
    const qs = new URLSearchParams();
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return adminRequest<AdminClinicPatientsResponse>(
      `/${encodeURIComponent(clinicId)}/patients${query ? `?${query}` : ''}`,
    );
  },

  exportPatientsCsv(
    clinicId: string,
    params: {
      branchId?: string | null;
      search?: string | null;
    },
    fallbackFilename = 'clinic-patients.csv',
  ): Promise<string> {
    const qs = new URLSearchParams();
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    const query = qs.toString();
    return adminDownloadCsv(
      `/${encodeURIComponent(clinicId)}/patients/export${query ? `?${query}` : ''}`,
      fallbackFilename,
    );
  },

  getPatient360(
    clinicId: string,
    patientKey: string,
    branchId?: string | null,
  ): Promise<AdminPatient360Response> {
    const qs = new URLSearchParams();
    if (branchId) qs.set('branchId', branchId);
    const query = qs.toString();
    return adminRequest<AdminPatient360Response>(
      `/${encodeURIComponent(clinicId)}/patients/${encodeURIComponent(patientKey)}${query ? `?${query}` : ''}`,
    );
  },
};

export function createAdminClinicQueueApi(clinicId: string): ClinicQueueApiAdapter {
  const base = `/${encodeURIComponent(clinicId)}/queue`;
  return {
    getSlotQueue(params: {
      doctorId: string;
      date?: string | null;
      slotId?: string | null;
      branchId?: string | null;
    }): Promise<ClinicSlotQueueResponse> {
      const qs = new URLSearchParams({ doctorId: params.doctorId });
      if (params.date) qs.set('date', params.date);
      if (params.slotId) qs.set('slotId', params.slotId);
      if (params.branchId) qs.set('branchId', params.branchId);
      return adminRequest<ClinicSlotQueueResponse>(`${base}/slot?${qs.toString()}`);
    },
    getDoctorAvailability(
      params: {
        doctorId: string;
        branchId?: string | null;
        days?: number;
      },
      options?: { signal?: AbortSignal },
    ): Promise<DoctorAvailabilityCalendarResponse> {
      const qs = new URLSearchParams({ doctorId: params.doctorId });
      if (params.branchId) qs.set('branchId', params.branchId);
      if (params.days != null) qs.set('days', String(params.days));
      return adminRequest<DoctorAvailabilityCalendarResponse>(
        `${base}/availability?${qs.toString()}`,
        { signal: options?.signal },
      );
    },
    lookupQueuePatient(
      phone: string,
      options?: { signal?: AbortSignal },
    ): Promise<ClinicPatientLookupResponse> {
      const qs = new URLSearchParams({ phone });
      return adminRequest<ClinicPatientLookupResponse>(
        `${base}/patient-lookup?${qs.toString()}`,
        { signal: options?.signal },
      );
    },
    createManualToken(
      payload: ManualTokenPayload,
    ): Promise<{ token: ClinicQueueToken; message: string }> {
      return adminRequest<{ token: ClinicQueueToken; message: string }>(`${base}/tokens`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    performTokenAction(
      bookingId: string,
      payload: TokenActionPayload,
    ): Promise<{ token: ClinicQueueToken; message: string }> {
      return adminRequest<{ token: ClinicQueueToken; message: string }>(
        `${base}/tokens/${encodeURIComponent(bookingId)}/action`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },
    updateQueueSessionStatus(
      payload: QueueSessionActionPayload,
    ): Promise<QueueSessionActionResponse> {
      return adminRequest<QueueSessionActionResponse>(
        `${base}/session/status`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },
    updateQueueSessionOnlineBooking(
      payload: QueueSessionOnlineBookingPayload,
    ): Promise<QueueSessionOnlineBookingResponse> {
      return adminRequest<QueueSessionOnlineBookingResponse>(
        `${base}/session/online-booking`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },
  };
}

export function createAdminDoctorUnavailabilityApi(
  clinicId: string,
): DoctorUnavailabilityApiAdapter {
  const base = `/${encodeURIComponent(clinicId)}/doctors`;
  return {
    createDoctorUnavailability(
      doctorId: string,
      payload: DoctorUnavailabilityPayload,
    ): Promise<{ created: DoctorUnavailability[]; doctor: ClinicDoctor }> {
      return adminRequest<{ created: DoctorUnavailability[]; doctor: ClinicDoctor }>(
        `${base}/${encodeURIComponent(doctorId)}/unavailabilities`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
    },
    deleteDoctorUnavailability(
      doctorId: string,
      unavailabilityId: string,
    ): Promise<{ deleted: boolean; id: string; doctor: ClinicDoctor }> {
      return adminRequest<{ deleted: boolean; id: string; doctor: ClinicDoctor }>(
        `${base}/${encodeURIComponent(doctorId)}/unavailabilities/${encodeURIComponent(unavailabilityId)}`,
        {
          method: 'DELETE',
        },
      );
    },
    bulkDeleteDoctorUnavailabilities(
      doctorId: string,
      payload: DoctorUnavailabilityBulkDeletePayload,
    ): Promise<{
      deleted: boolean;
      deletedIds: string[];
      deletedCount: number;
      doctor: ClinicDoctor;
    }> {
      return adminRequest<{
        deleted: boolean;
        deletedIds: string[];
        deletedCount: number;
        doctor: ClinicDoctor;
      }>(`${base}/${encodeURIComponent(doctorId)}/unavailabilities/bulk-delete`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
  };
}
