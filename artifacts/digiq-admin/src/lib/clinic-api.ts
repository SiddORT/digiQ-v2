const PORTAL_API = `${import.meta.env.BASE_URL}api/clinic-portal`;
const REG_API = `${import.meta.env.BASE_URL}api/clinic-registration`;
const CLINIC_CSRF_COOKIE = 'digiq_clinic_csrf_token';

export type ClinicType = 'individual' | 'group';
export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export const DAYS_OF_WEEK: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface DoctorSlot {
  id: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label: string | null;
  displayOrder: number;
}

export interface DoctorSlotPayload {
  id?: string | null;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label?: string | null;
}

export interface DoctorUnavailability {
  id: string;
  doctorId: string;
  date: string;
  isFullDay: boolean;
  slotId: string | null;
  slotStartTime: string | null;
  slotEndTime: string | null;
  slotLabel: string | null;
  reason: string | null;
  createdAt: string | null;
}

export interface DoctorUnavailabilityPayload {
  date: string;
  isFullDay: boolean;
  slotIds?: string[];
  reason?: string | null;
}

export interface TodayAvailability {
  status: 'available' | 'partial_unavailable' | 'unavailable_today' | 'off_today';
  label: string;
  reason: string | null;
}

export interface ClinicProfile {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: ClinicType;
  phone: string;
  email: string | null;
  pincode: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  status: string;
  createdAt: string | null;
}

export interface ClinicStats {
  doctorCount: number;
  activeDoctorCount: number;
  branchCount: number;
  activeBranchCount: number;
}

export interface ClinicMeResponse {
  clinic: ClinicProfile;
  csrfToken: string;
  sessionExpiresAt: string | null;
  shareUrl: string;
  stats: ClinicStats;
}

export interface ClinicDoctor {
  id: string;
  clinicId: string;
  branchId: string | null;
  branchName: string | null;
  fullName: string;
  specialization: string;
  qualification: string | null;
  registrationNumber: string | null;
  phone: string | null;
  email: string | null;
  experienceYears: number | null;
  consultationFee: number | null;
  avgConsultationMinutes: number | null;
  bio: string | null;
  status: 'active' | 'inactive';
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots: DoctorSlot[];
  upcomingUnavailabilities: DoctorUnavailability[];
  todayAvailability: TodayAvailability;
  doctorSharePath: string | null;
  doctorShareUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DoctorPayload {
  fullName: string;
  specialization: string;
  qualification?: string | null;
  registrationNumber?: string | null;
  phone?: string | null;
  email?: string | null;
  experienceYears?: number | null;
  consultationFee?: number | null;
  avgConsultationMinutes?: number | null;
  bio?: string | null;
  branchId?: string | null;
  status: 'active' | 'inactive';
  clinicDays?: DayOfWeek[] | null;
  clinicStartTime?: string | null;
  clinicEndTime?: string | null;
  slots?: DoctorSlotPayload[] | null;
}

export interface ClinicBranch {
  id: string;
  clinicId: string;
  branchName: string;
  branchCode: string | null;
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
  doctorCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface BranchPayload {
  branchName: string;
  branchCode?: string | null;
  phone?: string | null;
  email?: string | null;
  pincode: string;
  country: string;
  state: string;
  city: string;
  addressLine1: string;
  addressLine2?: string | null;
  isPrimary: boolean;
  status: 'active' | 'inactive';
}

export interface ClinicQrResponse {
  clinicName: string;
  slug: string;
  clinicType: ClinicType;
  shareUrl: string;
  branch: ClinicBranch | null;
  activeDoctorCount: number;
  tagline: string;
}

export interface PincodeLookupResponse {
  pincode: string;
  country: string;
  state: string;
  city: string;
  countries: string[];
  states: string[];
  cities: string[];
}

export interface PublicDoctorSummary {
  id: string;
  fullName: string;
  specialization: string;
  qualification: string | null;
  experienceYears: number | null;
  consultationFee: number | null;
  avgConsultationMinutes: number | null;
  bio: string | null;
  branchId: string | null;
  branchName: string | null;
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots: DoctorSlot[];
  upcomingUnavailabilities: DoctorUnavailability[];
  todayAvailability: TodayAvailability;
  doctorSharePath: string;
}

export interface PublicClinicResponse {
  clinic: {
    clinicName: string;
    slug: string;
    clinicType: ClinicType;
    phone: string;
    pincode: string | null;
    country: string | null;
    state: string | null;
    city: string | null;
    addressLine1: string | null;
    addressLine2: string | null;
  };
  selectedBranchId: string | null;
  branches: ClinicBranch[];
  doctors: PublicDoctorSummary[];
}

export interface PublicDoctorUpcomingDaySlot {
  id: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label: string | null;
  isUnavailable: boolean;
  unavailabilityReason: string | null;
}

export interface PublicDoctorUpcomingDay {
  date: string;
  dayOfWeek: DayOfWeek;
  isToday: boolean;
  isWorkingDay: boolean;
  isFullDayUnavailable: boolean;
  unavailabilityReason: string | null;
  slots: PublicDoctorUpcomingDaySlot[];
}

export interface PublicDoctorResponse {
  clinic: PublicClinicResponse['clinic'];
  branch: ClinicBranch | null;
  doctor: PublicDoctorSummary;
  upcomingDays: PublicDoctorUpcomingDay[];
}

export interface DoctorQrResponse {
  clinicName: string;
  slug: string;
  clinicType: ClinicType;
  doctor: ClinicDoctor;
  branch: ClinicBranch | null;
  shareUrl: string;
  tagline: string;
}

export class ClinicApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function clinicFetch<T>(
  path: string,
  options: RequestInit = {},
  baseUrl: string = PORTAL_API,
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(CLINIC_CSRF_COOKIE);
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ClinicApiError(
      body?.error || 'Request failed. Please try again.',
      res.status,
      body?.code,
    );
  }
  return body as T;
}

export const clinicApi = {
  login: (identifier: string, password: string, rememberMe = false) =>
    clinicFetch<{
      clinic: ClinicProfile;
      sessionId: string;
      csrfToken: string;
      sessionExpiresAt: string;
      shareUrl: string;
      message: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password, rememberMe }),
    }),

  me: () => clinicFetch<ClinicMeResponse>('/auth/me'),

  logout: () => clinicFetch<{ message: string }>('/auth/logout', { method: 'POST' }),

  listDoctors: (params?: { search?: string; status?: string; branchId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return clinicFetch<{
      doctors: ClinicDoctor[];
      totalCount: number;
      activeCount: number;
    }>(`/doctors${suffix}`);
  },

  createDoctor: (payload: DoctorPayload) =>
    clinicFetch<{ doctor: ClinicDoctor }>('/doctors', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateDoctor: (id: string, payload: DoctorPayload) =>
    clinicFetch<{ doctor: ClinicDoctor }>(`/doctors/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteDoctor: (id: string) =>
    clinicFetch<{ deleted: boolean; id: string }>(`/doctors/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listDoctorUnavailabilities: (doctorId: string, includePast = false) => {
    const qs = includePast ? '?includePast=true' : '';
    return clinicFetch<{
      doctorId: string;
      unavailabilities: DoctorUnavailability[];
    }>(`/doctors/${encodeURIComponent(doctorId)}/unavailabilities${qs}`);
  },

  createDoctorUnavailability: (doctorId: string, payload: DoctorUnavailabilityPayload) =>
    clinicFetch<{ created: DoctorUnavailability[]; doctor: ClinicDoctor }>(
      `/doctors/${encodeURIComponent(doctorId)}/unavailabilities`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  deleteDoctorUnavailability: (doctorId: string, unavailabilityId: string) =>
    clinicFetch<{ deleted: boolean; id: string; doctor: ClinicDoctor }>(
      `/doctors/${encodeURIComponent(doctorId)}/unavailabilities/${encodeURIComponent(unavailabilityId)}`,
      {
        method: 'DELETE',
      },
    ),

  getDoctorQrInfo: (doctorId: string) =>
    clinicFetch<DoctorQrResponse>(`/doctors/${encodeURIComponent(doctorId)}/qr`),

  listBranches: () =>
    clinicFetch<{
      clinicType: ClinicType;
      branches: ClinicBranch[];
      totalCount: number;
      activeCount: number;
    }>('/branches'),

  createBranch: (payload: BranchPayload) =>
    clinicFetch<{ branch: ClinicBranch }>('/branches', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateBranch: (id: string, payload: BranchPayload) =>
    clinicFetch<{ branch: ClinicBranch }>(`/branches/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteBranch: (id: string) =>
    clinicFetch<{ deleted: boolean; id: string }>(`/branches/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getQrInfo: (branchId?: string | null) => {
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<ClinicQrResponse>(`/qr${qs}`);
  },

  getPublicClinic: (slug: string, branchId?: string | null) => {
    const qs = branchId ? `?branch=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<PublicClinicResponse>(`/public/${encodeURIComponent(slug)}${qs}`);
  },

  getPublicDoctor: (slug: string, doctorId: string) =>
    clinicFetch<PublicDoctorResponse>(
      `/public/${encodeURIComponent(slug)}/doctors/${encodeURIComponent(doctorId)}`,
    ),

  lookupPincode: (pincode: string) =>
    clinicFetch<PincodeLookupResponse>(`/pincode/${encodeURIComponent(pincode)}`, {}, REG_API),
};
