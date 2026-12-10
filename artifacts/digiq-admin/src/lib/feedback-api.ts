import { adminFetchJson, buildAdminApiError, NETWORK_ERROR_MESSAGE } from '@/lib/auth';

export type FeedbackRole = 'patient' | 'clinic' | 'doctor';
export type FeedbackAuthorRole = FeedbackRole;
export type FeedbackModerationStatus = 'pending' | 'approved' | 'rejected';
export type FeedbackSource = 'post_booking' | 'portal' | 'daily_prompt';

// ---------------------------------------------------------------------------
// Portal Feedback Types & APIs (Patient, Clinic, Doctor)
// ---------------------------------------------------------------------------

export interface PortalFeedbackItem {
  id: string;
  authorRole: FeedbackRole;
  roleLabel: string;
  rating: number;
  comment: string | null;
  source: FeedbackSource;
  moderationStatus: FeedbackModerationStatus;
  moderationStatusLabel: string;
  clinicId: string | null;
  clinicName: string | null;
  branchId: string | null;
  branchName: string | null;
  bookingId: string | null;
  bookingTokenCode: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PortalFeedbackSummary {
  total: number;
  averageRating: number | null;
  approved: number;
  pending: number;
  rejected: number;
}

export interface PortalFeedbackListResponse {
  items: PortalFeedbackItem[];
  total: number;
  summary: PortalFeedbackSummary;
}

export interface FeedbackPromptStatusResponse {
  shouldPrompt: boolean;
  promptDate: string;
  status: 'eligible' | 'dismissed' | 'submitted';
  lastActionAt: string | null;
}

export interface FeedbackMutationResponse {
  feedback: PortalFeedbackItem;
  message: string;
}

export interface FeedbackDeleteResponse {
  id: string;
  deleted: boolean;
  message: string;
}

export interface PostBookingFeedbackPayload {
  bookingId: string;
  rating: number;
  comment?: string | null;
  tokenCode?: string | null;
  patientPhone?: string | null;
  authorName?: string | null;
}

export interface PatientPortalFeedbackPayload {
  rating: number;
  comment?: string | null;
  bookingId?: string | null;
  clinicId?: string | null;
  source?: 'post_booking' | 'portal';
}

export interface ClinicFeedbackPayload {
  rating: number;
  comment?: string | null;
  source?: 'portal' | 'daily_prompt';
}

export interface DoctorFeedbackPayload {
  rating: number;
  comment?: string | null;
  clinicId?: string | null;
  source?: 'portal' | 'daily_prompt';
}

export class FeedbackApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    code?: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'FeedbackApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const CSRF_COOKIES: Record<FeedbackRole, string> = {
  patient: 'digiq_patient_csrf_token',
  clinic: 'digiq_clinic_csrf_token',
  doctor: 'digiq_doctor_csrf_token',
};

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function getBasePath(role: FeedbackRole): string {
  const base = import.meta.env.BASE_URL;
  if (role === 'patient') return `${base}api/patient`;
  if (role === 'clinic') return `${base}api/clinic-portal`;
  return `${base}api/doctor-portal`;
}

async function feedbackFetch<T>(
  role: FeedbackRole,
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set('Accept', 'application/json');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(CSRF_COOKIES[role]);
    if (csrf && !headers.has('X-CSRF-Token')) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(`${getBasePath(role)}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body?.detail && typeof body.detail === 'object' ? body.detail : null;
    throw new FeedbackApiError(
      body?.error || detail?.error || 'Feedback request failed. Please try again.',
      res.status,
      body?.code || detail?.code,
      body?.retryAfterSeconds ?? detail?.retryAfterSeconds,
    );
  }
  return body as T;
}

export const patientFeedbackApi = {
  list: () => feedbackFetch<PortalFeedbackListResponse>('patient', '/feedback'),

  create: (payload: PatientPortalFeedbackPayload) =>
    feedbackFetch<FeedbackMutationResponse>('patient', '/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  remove: (feedbackId: string) =>
    feedbackFetch<FeedbackDeleteResponse>(
      'patient',
      `/feedback/${encodeURIComponent(feedbackId)}`,
      { method: 'DELETE' },
    ),

  submitPostBooking: (payload: PostBookingFeedbackPayload) =>
    feedbackFetch<FeedbackMutationResponse>('patient', '/public/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};

export const clinicFeedbackApi = {
  getPromptStatus: () =>
    feedbackFetch<FeedbackPromptStatusResponse>('clinic', '/feedback/prompt-status'),

  dismissPrompt: () =>
    feedbackFetch<FeedbackPromptStatusResponse>('clinic', '/feedback/prompt-dismiss', {
      method: 'POST',
    }),

  list: () => feedbackFetch<PortalFeedbackListResponse>('clinic', '/feedback'),

  create: (payload: ClinicFeedbackPayload) =>
    feedbackFetch<FeedbackMutationResponse>('clinic', '/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  remove: (feedbackId: string) =>
    feedbackFetch<FeedbackDeleteResponse>(
      'clinic',
      `/feedback/${encodeURIComponent(feedbackId)}`,
      { method: 'DELETE' },
    ),
};

export const doctorFeedbackApi = {
  getPromptStatus: () =>
    feedbackFetch<FeedbackPromptStatusResponse>('doctor', '/feedback/prompt-status'),

  dismissPrompt: () =>
    feedbackFetch<FeedbackPromptStatusResponse>('doctor', '/feedback/prompt-dismiss', {
      method: 'POST',
    }),

  list: () => feedbackFetch<PortalFeedbackListResponse>('doctor', '/feedback'),

  create: (payload: DoctorFeedbackPayload) =>
    feedbackFetch<FeedbackMutationResponse>('doctor', '/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  remove: (feedbackId: string) =>
    feedbackFetch<FeedbackDeleteResponse>(
      'doctor',
      `/feedback/${encodeURIComponent(feedbackId)}`,
      { method: 'DELETE' },
    ),
};

// ---------------------------------------------------------------------------
// Admin Moderation & Public Approved Feedback Types & APIs
// ---------------------------------------------------------------------------

export interface FeedbackRoleStat {
  count: number;
  averageRating: number | null;
}

export interface FeedbackStarDistributionItem {
  rating: number;
  count: number;
  sharePct: number;
}

export interface FeedbackRatingSummary {
  totalCount: number;
  overallAverageRating: number | null;
  statusCounts: {
    pending: number;
    approved: number;
    rejected: number;
  };
  byRole: {
    patient: FeedbackRoleStat;
    clinic: FeedbackRoleStat;
    doctor: FeedbackRoleStat;
  };
  starDistribution: FeedbackStarDistributionItem[];
}

export interface AdminFeedbackItem {
  id: string;
  authorRole: FeedbackAuthorRole;
  roleLabel: string;
  authorName: string;
  authorPhone: string | null;
  authorCity: string | null;
  patientId: string | null;
  clinicId: string | null;
  clinicName: string | null;
  branchId: string | null;
  branchName: string | null;
  doctorAccountId: string | null;
  clinicDoctorId: string | null;
  bookingId: string | null;
  bookingTokenCode: string | null;
  source: string;
  rating: number;
  comment: string | null;
  moderationStatus: FeedbackModerationStatus;
  moderationStatusLabel: string;
  moderatedById: string | null;
  moderatedByName: string | null;
  moderatedAt: string | null;
  moderationNote: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  deletedByRole: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AdminFeedbackListResponse {
  items: AdminFeedbackItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  summary: FeedbackRatingSummary;
}

export interface PublicFeedbackItem {
  id: string;
  displayName: string;
  role: FeedbackAuthorRole;
  roleLabel: string;
  rating: number;
  comment: string | null;
  clinicName: string | null;
  city: string | null;
  createdAt: string | null;
}

export interface PublicFeedbackResponse {
  items: PublicFeedbackItem[];
  total: number;
  summary: {
    totalApproved: number;
    overallAverageRating: number | null;
  };
}

export interface AdminFeedbackListParams {
  role?: 'all' | FeedbackAuthorRole;
  rating?: number | null;
  status?: 'all' | FeedbackModerationStatus;
  clinicId?: string;
  search?: string;
  includeDeleted?: boolean;
  page?: number;
  pageSize?: number;
}

const ADMIN_FEEDBACK_BASE = `${import.meta.env.BASE_URL}api/admin/feedback`;
const PUBLIC_FEEDBACK_URL = `${import.meta.env.BASE_URL}api/public/feedback`;

export function fetchAdminFeedbackSummary(): Promise<FeedbackRatingSummary> {
  return adminFetchJson<FeedbackRatingSummary>(
    `${ADMIN_FEEDBACK_BASE}/summary`,
    {},
    'Failed to load feedback rating summary.',
  );
}

export function fetchAdminFeedbackList(
  params: AdminFeedbackListParams = {},
): Promise<AdminFeedbackListResponse> {
  const qs = new URLSearchParams();
  if (params.role && params.role !== 'all') qs.set('role', params.role);
  if (params.rating !== undefined && params.rating !== null) {
    qs.set('rating', String(params.rating));
  }
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  if (params.clinicId && params.clinicId !== 'all') qs.set('clinicId', params.clinicId);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  if (params.includeDeleted) qs.set('includeDeleted', 'true');
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return adminFetchJson<AdminFeedbackListResponse>(
    `${ADMIN_FEEDBACK_BASE}${suffix}`,
    {},
    'Failed to load submitted feedback.',
  );
}

export function moderateAdminFeedback(
  feedbackId: string,
  payload: { status: FeedbackModerationStatus; note?: string | null },
): Promise<{ feedback: AdminFeedbackItem; message: string }> {
  return adminFetchJson<{ feedback: AdminFeedbackItem; message: string }>(
    `${ADMIN_FEEDBACK_BASE}/${feedbackId}/moderation`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    'Failed to update feedback moderation status.',
  );
}

export function deleteAdminFeedback(
  feedbackId: string,
): Promise<{ id: string; deleted: boolean; message: string }> {
  return adminFetchJson<{ id: string; deleted: boolean; message: string }>(
    `${ADMIN_FEEDBACK_BASE}/${feedbackId}`,
    {
      method: 'DELETE',
    },
    'Failed to remove feedback entry.',
  );
}

export async function fetchPublicApprovedFeedback(params?: {
  role?: 'all' | FeedbackAuthorRole;
  limit?: number;
}): Promise<PublicFeedbackResponse> {
  const qs = new URLSearchParams();
  if (params?.role && params.role !== 'all') qs.set('role', params.role);
  if (params?.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';

  let res: Response;
  try {
    res = await fetch(`${PUBLIC_FEEDBACK_URL}${suffix}`, { method: 'GET' });
  } catch {
    throw new Error(NETWORK_ERROR_MESSAGE);
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    throw buildAdminApiError(res.status, body, 'Failed to load approved reviews.');
  }

  return (await res.json()) as PublicFeedbackResponse;
}
