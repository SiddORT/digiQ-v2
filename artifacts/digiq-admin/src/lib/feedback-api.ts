export type FeedbackRole = 'patient' | 'clinic' | 'doctor';
export type FeedbackModerationStatus = 'pending' | 'approved' | 'rejected';
export type FeedbackSource = 'post_booking' | 'portal' | 'daily_prompt';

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
