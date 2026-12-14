import type { CheckInArrivalResponse } from '@/lib/clinic-api';

import type { ClinicTrialInfo } from '@/lib/clinic-api';

const PATIENT_API = `${import.meta.env.BASE_URL}api/patient`;
const PATIENT_CSRF_COOKIE = 'digiq_patient_csrf_token';

export interface PatientAccount {
  id: string;
  phone: string;
  fullName: string;
  email: string | null;
  gender: string | null;
  age: number | null;
  status: 'active' | 'suspended';
  lastLoginAt: string | null;
  createdAt: string | null;
}

export interface PatientMeResponse {
  authenticated: boolean;
  patient: PatientAccount;
  csrfToken: string;
  sessionExpiresAt: string | null;
}

export interface PatientOtpSendResponse {
  challengeId: string;
  phone: string;
  accountExists: boolean;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  smsSent: boolean;
  smsReason: string | null;
  message: string;
  devOtp?: string;
}

export interface PatientOtpVerifyResponse {
  patient: PatientAccount;
  csrfToken: string;
  sessionExpiresAt: string | null;
  message: string;
}

export interface GuestOtpVerifyResponse {
  verified: boolean;
  phone: string;
  verificationToken: string;
  expiresInSeconds: number;
  signedIn?: boolean;
  accountCreated?: boolean;
  patient?: PatientAccount | null;
  csrfToken?: string | null;
  sessionExpiresAt?: string | null;
  message: string;
}

export interface PatientBookingSummary {
  total: number;
  booked: number;
  visited: number;
  cancelledOrMissed: number;
}

export type PatientBookingScope = 'all' | 'upcoming' | 'visited' | 'cancelled' | 'past';

export interface PublicClinicListItem {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: 'individual' | 'group';
  phone: string;
  city: string | null;
  state: string | null;
  addressLine1: string | null;
  activeDoctorCount: number;
  activeBranchCount: number;
}

export interface PublicBranchSummary {
  id: string;
  branchName: string;
  branchCode: string | null;
  phone: string | null;
  city: string;
  state: string;
  pincode: string;
  addressLine1: string;
  addressLine2: string | null;
  isPrimary: boolean;
}

export interface BookingAvailabilitySlot {
  id: string;
  dayOfWeek: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';
  startTime: string;
  endTime: string;
  label: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  floorOrWing?: string | null;
  totalSpots: number;
  bookedSpots: number;
  remainingSpots: number;
  isFull: boolean;
  isPast: boolean;
  isUnavailable: boolean;
  unavailabilityReason: string | null;
  queueStatus?: 'active' | 'paused' | 'stopped' | 'ended';
  queueStatusReason?: string | null;
  onlineBookingEnabled?: boolean;
  isOnlineBookingClosed?: boolean;
  onlineBookingClosedReason?: string | null;
  isBookable: boolean;
  nextTentativeTime: string | null;
  nextRecommendedArrivalTime: string | null;
}

export interface BookingAvailabilityDay {
  date: string;
  dayOfWeek: 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';
  isToday: boolean;
  isWorkingDay: boolean;
  isFullDayUnavailable: boolean;
  unavailabilityReason: string | null;
  hasBookableSlots: boolean;
  totalRemainingSpots: number;
  slots: BookingAvailabilitySlot[];
}

export interface DoctorAvailabilityResponse {
  clinic: {
    id: string;
    clinicName: string;
    slug: string;
    clinicType: 'individual' | 'group';
    phone: string;
    city: string | null;
    state: string | null;
    pincode: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
    trial?: ClinicTrialInfo;
  };
  trial?: ClinicTrialInfo;
  bookingLock?: {
    bookingLocked: boolean;
    reason: 'trial_expired' | 'plan_expired' | 'quota_exhausted' | null;
    code: string | null;
    title: string | null;
    message: string | null;
    publicMessage: string | null;
    exhaustedChannels: Array<'sms' | 'email'>;
  };
  bookingLocked?: boolean;
  bookingLockReason?: 'trial_expired' | 'plan_expired' | 'quota_exhausted' | null;
  bookingLockTitle?: string | null;
  bookingLockedMessage?: string | null;
  branch: PublicBranchSummary | null;
  mappedBranches: PublicBranchSummary[];
  doctor: {
    id: string;
    salutation?: string | null;
    fullName: string;
    displayName?: string;
    specialization: string;
    qualification: string | null;
    consultationFee: number | null;
    avgConsultationMinutes: number;
  };
  dateRange: {
    startDate: string;
    endDate: string;
    maxHorizonDays: number;
    baseHorizonDays: number;
    extensionIncrementDays: number;
    expansionThresholdPercent: number;
    extendedDays: number;
    isExtended: boolean;
    occupancyPercent: number;
    activeBookedSpots: number;
    activeCapacitySpots: number;
  };
  days: BookingAvailabilityDay[];
}

export type BookingStatus =
  | 'booked'
  | 'checked_in'
  | 'in_consultation'
  | 'completed'
  | 'missed'
  | 'cancelled'
  | 'no_show';

export interface QueueBookingItem {
  id: string;
  tokenNumber: number;
  tokenCode: string;
  queuePosition: number;
  bookingDate: string;
  slotId: string | null;
  slotStartTime: string;
  slotEndTime: string;
  slotLabel: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  floorOrWing?: string | null;
  bookingSource: 'qr_guest' | 'qr_patient' | 'portal_guest' | 'walk_in' | 'phone';
  patientName: string;
  patientPhone: string;
  patientAge: number | null;
  patientGender: string | null;
  notes: string | null;
  avgConsultationMinutes: number;
  tentativeTime: string;
  tentativeTimeDisplay: string;
  recommendedArrivalTime: string;
  recommendedArrivalTimeDisplay: string;
  earlyArrivalMinutes: number;
  arrivalNotice: string;
  checkInQrPayload?: string | null;
  status: BookingStatus;
  missCount?: number;
  isLate?: boolean;
  isOverbooked?: boolean;
  cancelReason?: string | null;
  queueStatus?: 'active' | 'paused' | 'stopped' | 'ended';
  queueStatusReason?: string | null;
  queueSessionUpdatedAt?: string | null;
  queueStarted?: boolean;
  queueStartedAt?: string | null;
  queueStartedAtDisplay?: string | null;
  lateStartMinutes?: number | null;
  isToday: boolean;
  isUpcoming: boolean;
  patientsAhead: number | null;
  currentlyServingToken: string | null;
  liveEstimatedTime?: string | null;
  liveEstimatedTimeDisplay?: string | null;
  liveRecommendedArrivalTime?: string | null;
  liveRecommendedArrivalTimeDisplay?: string | null;
  estimatedWaitMinutes?: number | null;
  delayMinutes?: number | null;
  scheduleStatus?:
    | 'on_time'
    | 'delayed'
    | 'early'
    | 'paused'
    | 'stopped'
    | 'ended'
    | 'not_started'
    | 'in_consultation'
    | null;
  scheduleStatusLabel?: string | null;
  remainingSpotsAfterBooking: number | null;
  clinic: {
    id: string;
    clinicName: string;
    slug: string;
    clinicType: 'individual' | 'group';
    phone: string;
    city: string | null;
    addressLine1: string | null;
  } | null;
  branch: {
    id: string;
    branchName: string;
    city: string | null;
    phone: string | null;
    addressLine1: string | null;
  } | null;
  doctor: {
    id: string;
    salutation?: string | null;
    fullName: string;
    displayName?: string;
    specialization: string;
    qualification: string | null;
    consultationFee: number | null;
    avgConsultationMinutes: number;
  } | null;
  createdAt: string | null;
  cancelledAt: string | null;
}

export interface UpdatePatientProfilePayload {
  fullName?: string;
  email?: string | null;
  age?: number | null;
  gender?: string | null;
}

export interface CreateSlotBookingPayload {
  branchId?: string | null;
  bookingDate: string;
  slotId: string;
  patientName?: string | null;
  patientPhone?: string | null;
  patientEmail?: string | null;
  patientAge?: number | null;
  patientGender?: string | null;
  notes?: string | null;
  guestVerificationToken?: string | null;
  bookingSource?: 'qr_guest' | 'qr_patient' | 'portal_guest';
  consentAccepted?: boolean;
}

export interface KioskInfoResponse {
  clinicName: string;
  branchName: string | null;
  successResetSeconds: number;
  errorResetSeconds: number;
}

export interface CreateSlotBookingResponse {
  booking: QueueBookingItem;
  message: string;
  patient?: PatientAccount;
  signedIn?: boolean;
  accountCreated?: boolean;
  csrfToken?: string | null;
  sessionExpiresAt?: string | null;
}

export class PatientApiError extends Error {
  status: number;
  code?: string;
  retryAfterSeconds?: number;
  remainingAttempts?: number;

  constructor(
    message: string,
    status: number,
    code?: string,
    retryAfterSeconds?: number,
    remainingAttempts?: number,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.remainingAttempts = remainingAttempts;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function patientFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(PATIENT_CSRF_COOKIE);
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(`${PATIENT_API}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new PatientApiError(
      body?.error || body?.detail?.error || 'Request failed. Please try again.',
      res.status,
      body?.code || body?.detail?.code,
      body?.retryAfterSeconds,
      body?.remainingAttempts,
    );
  }
  return body as T;
}

export const patientApi = {
  // Patient OTP auth
  sendLoginOtp: (phone: string) =>
    patientFetch<PatientOtpSendResponse>('/auth/otp/send', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  verifyLoginOtp: (payload: {
    challengeId: string;
    otp: string;
    fullName?: string;
    email?: string;
    rememberMe?: boolean;
    consentAccepted?: boolean;
  }) =>
    patientFetch<PatientOtpVerifyResponse>('/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: () => patientFetch<PatientMeResponse>('/auth/me'),

  updateProfile: (payload: UpdatePatientProfilePayload) =>
    patientFetch<{ patient: PatientAccount; message: string }>('/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    patientFetch<{ message: string }>('/auth/logout', {
      method: 'POST',
    }),

  listMyBookings: (scope: PatientBookingScope = 'all') =>
    patientFetch<{
      patient: PatientAccount;
      bookings: QueueBookingItem[];
      totalCount: number;
      summary: PatientBookingSummary;
    }>(`/bookings?scope=${scope}`),

  cancelMyBooking: (bookingId: string) =>
    patientFetch<{ booking: QueueBookingItem; message: string }>(
      `/bookings/${encodeURIComponent(bookingId)}/cancel`,
      { method: 'POST' },
    ),

  // Guest OTP
  sendGuestOtp: (phone: string, patientName?: string) =>
    patientFetch<PatientOtpSendResponse>('/guest/otp/send', {
      method: 'POST',
      body: JSON.stringify({ phone, patientName: patientName || undefined }),
    }),

  verifyGuestOtp: (challengeId: string, otp: string) =>
    patientFetch<GuestOtpVerifyResponse>('/guest/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ challengeId, otp }),
    }),

  // Public directory, 30-day availability & slot booking
  listPublicClinics: (search?: string) => {
    const qs = search?.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
    return patientFetch<{ clinics: PublicClinicListItem[]; totalCount: number }>(
      `/public/clinics${qs}`,
    );
  },

  getDoctorAvailability: (
    slug: string,
    doctorId: string,
    branchId?: string | null,
    days?: number,
  ) => {
    const params = new URLSearchParams();
    if (branchId) params.set('branch', branchId);
    if (typeof days === 'number') params.set('days', String(days));
    const query = params.toString();
    return patientFetch<DoctorAvailabilityResponse>(
      `/public/${encodeURIComponent(slug)}/doctors/${encodeURIComponent(doctorId)}/availability${query ? `?${query}` : ''}`,
    );
  },

  getKioskInfo: (slug: string, branchId?: string | null) =>
    patientFetch<KioskInfoResponse>(
      `/public/${encodeURIComponent(slug)}/kiosk${branchId ? `?branch=${encodeURIComponent(branchId)}` : ''}`,
    ),

  kioskScan: (slug: string, payload: { code: string; branchId?: string | null; phoneLast4?: string | null }) =>
    patientFetch<CheckInArrivalResponse>(`/public/${encodeURIComponent(slug)}/kiosk/scan`, {
      method: 'POST',
      body: JSON.stringify({
        code: payload.code,
        branchId: payload.branchId || undefined,
        phoneLast4: payload.phoneLast4 || undefined,
      }),
    }),

  createBooking: (slug: string, doctorId: string, payload: CreateSlotBookingPayload) =>
    patientFetch<CreateSlotBookingResponse>(
      `/public/${encodeURIComponent(slug)}/doctors/${encodeURIComponent(doctorId)}/book`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
};
