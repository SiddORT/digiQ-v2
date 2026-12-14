import type {
  ClinicBookingLockInfo,
  ClinicPatientLookupResponse,
  ClinicQueueSession,
  ClinicQueueToken,
  ClinicSlotQueueResponse,
  ClinicTrialInfo,
  DayOfWeek,
  DoctorAvailabilityCalendarResponse,
  DoctorSlot,
  DoctorSlotPayload,
  DoctorUnavailability,
  QueueTokensListResponse,
  QueueTokensQueryParams,
  TodayAvailability,
} from '@/lib/clinic-api';

const AUTH_API = `${import.meta.env.BASE_URL}api/doctor-auth`;
const PORTAL_API = `${import.meta.env.BASE_URL}api/doctor-portal`;
const DOCTOR_CSRF_COOKIE = 'digiq_doctor_csrf_token';

export const DOCTOR_ME_QUERY_KEY = ['doctor-auth', 'me'] as const;
export const DOCTOR_OVERVIEW_QUERY_KEY = ['doctor-portal', 'overview'] as const;

export type PortalLinkStatus =
  | 'not_invited'
  | 'invite_sent'
  | 'pending_acceptance'
  | 'accepted'
  | 'declined';

export interface DoctorAccount {
  id: string;
  phone: string;
  salutation?: string | null;
  fullName: string;
  displayName?: string;
  email: string | null;
  status: 'pending' | 'active' | 'suspended';
  dailySummaryEnabled?: boolean;
  dailySummaryHourIst?: number | null;
  effectiveDailySummaryHourIst?: number;
  defaultDailySummaryHourIst?: number;
  phoneVerifiedAt: string | null;
  activatedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DoctorMeResponse {
  doctor: DoctorAccount;
  acceptedClinicCount: number;
  pendingInvitationCount: number;
  currentSessionId: string;
  csrfToken: string;
  sessionExpiresAt: string;
}

export interface DoctorLoginResponse {
  doctor: DoctorAccount;
  sessionId: string;
  csrfToken: string;
  message: string;
}

export interface DoctorInviteValidationResponse {
  valid: boolean;
  doctorName: string;
  specialization: string | null;
  clinicName: string;
  phone: string;
  maskedPhone: string;
  alreadyActivated: boolean;
  expiresAt: string | null;
}

export interface DoctorOtpChannelStatus {
  attempted: boolean;
  sent: boolean;
  reason?: string | null;
}

export interface DoctorOtpSendResponse {
  challengeId: string;
  phone: string;
  maskedPhone: string;
  maskedEmail?: string | null;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  channels: {
    sms: DoctorOtpChannelStatus;
    email?: DoctorOtpChannelStatus;
  };
  message: string;
  devOtp?: string;
}

export interface DoctorInviteOtpVerifyResponse {
  verified: boolean;
  setupToken: string;
  phone: string;
  expiresInSeconds: number;
  message: string;
}

export interface DoctorForgotPasswordVerifyResponse {
  verified: boolean;
  resetToken: string;
  phone: string;
  doctorName: string;
  expiresInSeconds: number;
}

export interface DoctorLiveOpdSummary {
  date: string;
  currentTokenCode: string | null;
  currentPatientName: string | null;
  nextTokenCode: string | null;
  waitingCount: number;
  checkedInCount: number;
  completedCount: number;
  totalBookedCount: number;
  opdStatus: 'active' | 'paused' | 'stopped' | 'ended';
  opdStatusReason: string | null;
}

export interface DoctorClinicBranchOverview {
  branchId: string | null;
  branchName: string;
  branchCode: string | null;
  city: string | null;
  status: string;
  branchStatus?: string;
  slots: DoctorSlot[];
  upcomingUnavailabilities: DoctorUnavailability[];
  todayAvailability: TodayAvailability;
  liveOpd: DoctorLiveOpdSummary;
}

export interface DoctorClinicOverview {
  clinicDoctorId: string;
  clinicId: string;
  clinicName: string;
  clinicSlug: string;
  clinicType: 'individual' | 'group';
  clinicCity: string | null;
  clinicState: string | null;
  clinicPhone: string;
  clinicStatus: string;
  clinicTrial?: ClinicTrialInfo;
  clinicBookingLock?: ClinicBookingLockInfo;
  doctorName: string;
  specialization: string;
  qualification: string | null;
  consultationFee: number | null;
  avgConsultationMinutes: number;
  doctorStatus: 'active' | 'inactive';
  portalLinkStatus: PortalLinkStatus;
  acceptedAt: string | null;
  branches: DoctorClinicBranchOverview[];
  slots: DoctorSlot[];
  upcomingUnavailabilities: DoctorUnavailability[];
  todayAvailability: TodayAvailability;
  liveOpd: DoctorLiveOpdSummary;
}

export interface DoctorPendingInvitation {
  clinicDoctorId: string;
  clinicId: string;
  clinicName: string;
  clinicType: 'individual' | 'group';
  clinicCity: string | null;
  clinicPhone: string;
  specialization: string;
  branchNames: string[];
  slotCount: number;
  portalLinkStatus: PortalLinkStatus;
  invitedAt: string | null;
}

export interface DoctorPortalOverviewResponse {
  doctor: DoctorAccount;
  clinics: DoctorClinicOverview[];
  pendingInvitations: DoctorPendingInvitation[];
  summary: {
    acceptedClinicCount: number;
    pendingInvitationCount: number;
    todayWaitingCount: number;
    todayCompletedCount: number;
    todayTotalBookings: number;
    totalUniquePatients: number;
  };
}

export interface DoctorPatientVisit {
  bookingId: string;
  bookingDate: string;
  tokenCode: string;
  tokenNumber: number;
  status: string;
  slotStartTime: string;
  slotEndTime: string;
  slotLabel: string | null;
  clinicDoctorId: string;
  clinicName: string;
  branchId?: string | null;
  branchName: string | null;
  bookingSource: string;
  notes: string | null;
  completedAt: string | null;
  createdAt: string | null;
}

export interface DoctorPatientActiveToken {
  bookingId: string;
  tokenCode: string;
  tokenNumber: number;
  status: string;
  bookingDate: string;
  slotStartTime: string;
  slotEndTime: string;
  slotLabel: string | null;
  clinicDoctorId: string;
  clinicName: string;
  branchId?: string | null;
  branchName: string | null;
}

export interface DoctorPatientRecord {
  patientKey: string;
  patientId: string | null;
  patientName: string;
  patientPhone: string;
  patientEmail?: string | null;
  patientAge: number | null;
  patientGender: string | null;
  currentActiveToken: DoctorPatientActiveToken | null;
  visitCount: number;
  completedVisits: number;
  cancelledVisits: number;
  lastVisitDate: string;
  clinicsVisited: string[];
  visits: DoctorPatientVisit[];
}

export interface DoctorPatientsResponse {
  patients: DoctorPatientRecord[];
  totalPatients: number;
  activeTokenPatients: number;
}

export type DoctorAnalyticsPreset =
  | 'today'
  | 'last_7_days'
  | 'last_30_days'
  | 'this_month'
  | 'custom';

export type DoctorAnalyticsGranularity = 'day' | 'week' | 'month';

export interface DoctorOpdSummaryParams {
  preset: DoctorAnalyticsPreset;
  startDate?: string;
  endDate?: string;
  granularity?: DoctorAnalyticsGranularity;
  clinicDoctorId?: string;
}

export interface DoctorOpdSummaryClinicOption {
  clinicDoctorId: string;
  clinicId: string;
  clinicName: string;
  clinicCity: string | null;
}

export interface DoctorOpdOutcomeItem {
  key: 'completed' | 'cancelled' | 'no_show' | 'missed' | 'pending';
  label: string;
  count: number;
  ratePct: number;
}

export interface DoctorOpdTrendPoint {
  bucketKey: string;
  label: string;
  totalBookings: number;
  completed: number;
  cancelled: number;
  noShow: number;
  missed: number;
  pending: number;
  uniquePatients: number;
  avgActualMinutes: number | null;
}

export interface DoctorOpdClinicBreakdownRow {
  clinicDoctorId: string;
  clinicId: string;
  clinicName: string;
  clinicCity: string | null;
  specialization: string;
  totalBookings: number;
  completed: number;
  cancelled: number;
  noShow: number;
  missed: number;
  pending: number;
  completionRatePct: number;
  dropoffRatePct: number;
  configuredSlotMinutes: number;
  avgActualConsultationMinutes: number | null;
  measuredConsultations: number;
  uniquePatients: number;
  newPatients: number;
  repeatPatients: number;
  repeatRatePct: number;
}

export interface DoctorOpdSlotBreakdownRow {
  slotKey: string;
  clinicDoctorId: string;
  clinicId: string;
  clinicName: string;
  clinicCity: string | null;
  slotLabel: string;
  slotStartTime: string;
  slotEndTime: string;
  timeWindow: string;
  sessionPeriod: 'morning' | 'afternoon' | 'evening';
  totalBookings: number;
  completed: number;
  cancelled: number;
  noShow: number;
  missed: number;
  pending: number;
  dropoffCount: number;
  completionRatePct: number;
  dropoffRatePct: number;
  configuredSlotMinutes: number;
  avgActualConsultationMinutes: number | null;
  measuredConsultations: number;
  paceDeltaMinutes: number | null;
}

export interface DoctorOpdSummaryResponse {
  filters: {
    preset: DoctorAnalyticsPreset;
    startDate: string;
    endDate: string;
    granularity: DoctorAnalyticsGranularity;
    clinicDoctorId: string | null;
    selectedClinicName: string | null;
  };
  clinics: DoctorOpdSummaryClinicOption[];
  summary: {
    totalBookings: number;
    completedCount: number;
    cancelledCount: number;
    noShowCount: number;
    missedCount: number;
    pendingCount: number;
    dropoffCount: number;
    completionRatePct: number;
    cancellationRatePct: number;
    noShowRatePct: number;
    missedRatePct: number;
    dropoffRatePct: number;
    configuredSlotMinutes: number;
    avgActualConsultationMinutes: number | null;
    measuredConsultationCount: number;
    paceDeltaMinutes: number | null;
    uniquePatients: number;
    newPatients: number;
    repeatPatients: number;
    repeatRatePct: number;
  };
  outcomes: DoctorOpdOutcomeItem[];
  trend: DoctorOpdTrendPoint[];
  clinicBreakdown: DoctorOpdClinicBreakdownRow[];
  slotBreakdown: DoctorOpdSlotBreakdownRow[];
}

export interface DoctorApiErrorPayload {
  error?: string;
  code?: string;
  lockedUntil?: string | null;
  retryAfterSeconds?: number | null;
  remainingAttempts?: number | null;
  details?: string[];
}

export class DoctorApiError extends Error {
  status: number;
  code?: string;
  data: DoctorApiErrorPayload;

  constructor(status: number, data: DoctorApiErrorPayload) {
    super(data.error || 'Request failed. Please try again.');
    this.name = 'DoctorApiError';
    this.status = status;
    this.code = data.code;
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
    if (key === name) return decodeURIComponent(part.slice(idx + 1));
  }
  return null;
}

async function doctorFetch<T>(
  path: string,
  init: RequestInit = {},
  base: string = PORTAL_API,
): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const csrf = readCookie(DOCTOR_CSRF_COOKIE);
    if (csrf && !headers['X-CSRF-Token']) {
      headers['X-CSRF-Token'] = csrf;
    }
  }
  const res = await fetch(`${base}${path}`, {
    ...init,
    method,
    credentials: 'include',
    headers,
  });
  const body = (await res.json().catch(() => ({}))) as DoctorApiErrorPayload;
  if (!res.ok) {
    throw new DoctorApiError(res.status, body);
  }
  return body as T;
}

export const doctorAuthApi = {
  validateInvite: (token: string) =>
    doctorFetch<DoctorInviteValidationResponse>(
      `/invite/validate?token=${encodeURIComponent(token)}`,
      { method: 'GET' },
      AUTH_API,
    ),

  sendInviteOtp: (inviteToken: string) =>
    doctorFetch<DoctorOtpSendResponse>(
      '/invite/otp/send',
      { method: 'POST', body: JSON.stringify({ inviteToken }) },
      AUTH_API,
    ),

  verifyInviteOtp: (payload: { inviteToken: string; challengeId: string; otp: string }) =>
    doctorFetch<DoctorInviteOtpVerifyResponse>(
      '/invite/otp/verify',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  completeInvite: (payload: {
    inviteToken: string;
    setupToken: string;
    password: string;
    confirmPassword: string;
    rememberMe: boolean;
  }) =>
    doctorFetch<DoctorLoginResponse>(
      '/invite/complete',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  login: (payload: { phone: string; password: string; rememberMe: boolean }) =>
    doctorFetch<DoctorLoginResponse>(
      '/login',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  sendLoginOtp: (phone: string) =>
    doctorFetch<DoctorOtpSendResponse>(
      '/otp/send',
      { method: 'POST', body: JSON.stringify({ phone }) },
      AUTH_API,
    ),

  verifyLoginOtp: (payload: { challengeId: string; otp: string; rememberMe: boolean }) =>
    doctorFetch<DoctorLoginResponse>(
      '/otp/verify',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  sendForgotPasswordOtp: (phone: string) =>
    doctorFetch<DoctorOtpSendResponse>(
      '/forgot-password/send',
      { method: 'POST', body: JSON.stringify({ phone }) },
      AUTH_API,
    ),

  verifyForgotPasswordOtp: (payload: { challengeId: string; otp: string }) =>
    doctorFetch<DoctorForgotPasswordVerifyResponse>(
      '/forgot-password/verify',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  resetPassword: (payload: { resetToken: string; password: string; confirmPassword: string }) =>
    doctorFetch<{ message: string }>(
      '/reset-password',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  changePassword: (payload: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    doctorFetch<{ message: string; revokedSessionCount?: number }>(
      '/change-password',
      { method: 'POST', body: JSON.stringify(payload) },
      AUTH_API,
    ),

  me: async (): Promise<DoctorMeResponse | null> => {
    try {
      return await doctorFetch<DoctorMeResponse>('/me', { method: 'GET' }, AUTH_API);
    } catch (err) {
      if (err instanceof DoctorApiError && err.status === 401) {
        return null;
      }
      throw err;
    }
  },

  logout: () =>
    doctorFetch<{ message: string }>('/logout', { method: 'POST' }, AUTH_API),
};

export const doctorPortalApi = {
  getOverview: () => doctorFetch<DoctorPortalOverviewResponse>('/overview'),

  updatePreferences: (payload: {
    dailySummaryEnabled?: boolean;
    dailySummaryHourIst?: number | null;
  }) =>
    doctorFetch<{ doctor: DoctorAccount; message: string }>('/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateProfile: (payload: {
    salutation: string | null;
    fullName: string;
  }) =>
    doctorFetch<{ doctor: DoctorAccount; syncedClinicCount: number; message: string }>('/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  respondInvitation: (clinicDoctorId: string, action: 'accept' | 'decline') =>
    doctorFetch<{
      clinicDoctorId: string;
      portalLinkStatus: PortalLinkStatus;
      message: string;
    }>(`/invitations/${encodeURIComponent(clinicDoctorId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  updateSchedule: (
    clinicDoctorId: string,
    payload: {
      branchId?: string | null;
      avgConsultationMinutes?: number;
      slots: DoctorSlotPayload[];
    },
  ) =>
    doctorFetch<{
      clinicDoctorId: string;
      branchId: string | null;
      avgConsultationMinutes: number;
      slots: DoctorSlot[];
      message: string;
    }>(`/clinics/${encodeURIComponent(clinicDoctorId)}/schedule`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listUnavailabilities: (clinicDoctorId: string, branchId?: string | null) => {
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    return doctorFetch<{
      clinicDoctorId: string;
      branchId: string | null;
      unavailabilities: DoctorUnavailability[];
    }>(`/clinics/${encodeURIComponent(clinicDoctorId)}/unavailabilities${qs}`);
  },

  createUnavailability: (
    clinicDoctorId: string,
    payload: {
      date: string;
      endDate?: string | null;
      isFullDay: boolean;
      slotIds?: string[];
      reason?: string | null;
      branchId?: string | null;
    },
  ) =>
    doctorFetch<{ created: DoctorUnavailability[]; message: string }>(
      `/clinics/${encodeURIComponent(clinicDoctorId)}/unavailabilities`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  deleteUnavailability: (clinicDoctorId: string, unavailabilityId: string) =>
    doctorFetch<{ deleted: boolean; id: string; message: string }>(
      `/clinics/${encodeURIComponent(clinicDoctorId)}/unavailabilities/${encodeURIComponent(unavailabilityId)}`,
      { method: 'DELETE' },
    ),

  getSlotQueue: (
    params: {
      clinicDoctorId: string;
      date?: string;
      slotId?: string | null;
      branchId?: string | null;
    },
    options?: { signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    qs.set('clinicDoctorId', params.clinicDoctorId);
    if (params.date) qs.set('date', params.date);
    if (params.slotId) qs.set('slotId', params.slotId);
    if (params.branchId) qs.set('branchId', params.branchId);
    return doctorFetch<ClinicSlotQueueResponse>(`/queue/slot?${qs.toString()}`, {
      signal: options?.signal,
    });
  },

  getDoctorAvailability: (
    params: {
      clinicDoctorId: string;
      branchId?: string | null;
      days?: number;
    },
    options?: { signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    qs.set('clinicDoctorId', params.clinicDoctorId);
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.days != null) qs.set('days', String(params.days));
    return doctorFetch<DoctorAvailabilityCalendarResponse>(
      `/queue/availability?${qs.toString()}`,
      { signal: options?.signal },
    );
  },

  lookupQueuePatient: (
    phone: string,
    options?: { clinicDoctorId?: string | null; signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    qs.set('phone', phone);
    if (options?.clinicDoctorId) qs.set('clinicDoctorId', options.clinicDoctorId);
    return doctorFetch<ClinicPatientLookupResponse>(
      `/queue/patient-lookup?${qs.toString()}`,
      { signal: options?.signal },
    );
  },

  createManualToken: (payload: {
    clinicDoctorId: string;
    branchId?: string | null;
    bookingDate: string;
    slotId: string;
    bookingSource: 'walk_in' | 'phone';
    patientName: string;
    patientPhone: string;
    patientEmail?: string | null;
    patientAge?: number | null;
    patientGender?: string | null;
    notes?: string | null;
    markArrived?: boolean;
    confirmOverbook?: boolean;
    overbookReason?: string | null;
  }) =>
    doctorFetch<{ token: ClinicQueueToken; message: string }>('/queue/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listQueueTokens: (
    params?: Omit<QueueTokensQueryParams, 'doctorId'> & { clinicDoctorId?: string | null },
  ) => {
    const qs = new URLSearchParams();
    if (params?.clinicDoctorId && params.clinicDoctorId !== 'all') {
      qs.set('clinicDoctorId', params.clinicDoctorId);
    }
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.slotId && params.slotId !== 'all') qs.set('slotId', params.slotId);
    if (params?.timeFrom) qs.set('timeFrom', params.timeFrom);
    if (params?.timeTo) qs.set('timeTo', params.timeTo);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.bookingSource && params.bookingSource !== 'all') {
      qs.set('bookingSource', params.bookingSource);
    }
    if (params?.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return doctorFetch<QueueTokensListResponse>(`/queue/tokens${suffix}`);
  },

  performTokenAction: (
    bookingId: string,
    payload: {
      action: 'arrived' | 'start_consultation' | 'complete' | 'missed' | 'late_insert' | 'cancel';
      targetPosition?: number | null;
      reason?: string | null;
      priorityOverride?: boolean;
    },
  ) =>
    doctorFetch<{ token: ClinicQueueToken; message: string }>(
      `/queue/tokens/${encodeURIComponent(bookingId)}/action`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  updateSessionStatus: (payload: {
    clinicDoctorId: string;
    branchId?: string | null;
    bookingDate: string;
    slotId: string;
    action: 'start' | 'pause' | 'resume' | 'stop' | 'end';
    reason?: string | null;
    cancelMode?: 'none' | 'all' | 'selected';
    cancelBookingIds?: string[];
  }) =>
    doctorFetch<{
      session: ClinicQueueSession;
      cancelledCount?: number;
      cancelledTokenCodes?: string[];
      message: string;
    }>('/queue/session/status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSessionRoom: (payload: {
    clinicDoctorId: string;
    branchId?: string | null;
    bookingDate: string;
    slotId: string;
    roomId: string | null;
    notifyWaitingPatients?: boolean;
  }) =>
    doctorFetch<{
      session: ClinicQueueSession;
      updatedBookingsCount: number;
      notifiedPatientsCount?: number;
      notificationsQueued?: boolean;
      message: string;
    }>('/queue/session/room', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateSessionOnlineBooking: (payload: {
    clinicDoctorId: string;
    branchId?: string | null;
    bookingDate: string;
    slotId: string;
    enabled: boolean;
    reason?: string | null;
  }) =>
    doctorFetch<{
      session: ClinicQueueSession;
      message: string;
    }>('/queue/session/online-booking', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listPatients: (params?: { clinicDoctorId?: string; search?: string; activeOnly?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.clinicDoctorId && params.clinicDoctorId !== 'all') {
      qs.set('clinicDoctorId', params.clinicDoctorId);
    }
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.activeOnly) qs.set('activeOnly', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return doctorFetch<DoctorPatientsResponse>(`/patients${suffix}`);
  },

  getOpdSummary: (params: DoctorOpdSummaryParams) => {
    const qs = new URLSearchParams();
    qs.set('preset', params.preset);
    if (params.preset === 'custom') {
      if (params.startDate) qs.set('startDate', params.startDate);
      if (params.endDate) qs.set('endDate', params.endDate);
    }
    if (params.granularity) qs.set('granularity', params.granularity);
    if (params.clinicDoctorId && params.clinicDoctorId !== 'all') {
      qs.set('clinicDoctorId', params.clinicDoctorId);
    }
    return doctorFetch<DoctorOpdSummaryResponse>(`/analytics/opd-summary?${qs.toString()}`);
  },

  downloadOpdSummaryCsv: async (params: DoctorOpdSummaryParams): Promise<{ filename: string }> => {
    const qs = new URLSearchParams();
    qs.set('preset', params.preset);
    if (params.preset === 'custom') {
      if (params.startDate) qs.set('startDate', params.startDate);
      if (params.endDate) qs.set('endDate', params.endDate);
    }
    if (params.granularity) qs.set('granularity', params.granularity);
    if (params.clinicDoctorId && params.clinicDoctorId !== 'all') {
      qs.set('clinicDoctorId', params.clinicDoctorId);
    }
    const res = await fetch(`${PORTAL_API}/analytics/opd-summary/export?${qs.toString()}`, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'text/csv' },
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as DoctorApiErrorPayload;
      throw new DoctorApiError(res.status, errBody);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match?.[1] || 'my-opd-summary.csv';
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return { filename };
  },
};

export function portalLinkStatusLabel(status?: string | null): string {
  switch (status) {
    case 'accepted':
      return 'Portal Active';
    case 'invite_sent':
      return 'Invite Sent';
    case 'pending_acceptance':
      return 'Pending Acceptance';
    case 'declined':
      return 'Declined';
    default:
      return 'Not Invited';
  }
}

export type { DayOfWeek };
