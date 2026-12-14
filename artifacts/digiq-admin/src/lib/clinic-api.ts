const PORTAL_API = `${import.meta.env.BASE_URL}api/clinic-portal`;
const REG_API = `${import.meta.env.BASE_URL}api/clinic-registration`;
const CLINIC_CSRF_COOKIE = 'digiq_clinic_csrf_token';

export type ClinicType = 'individual' | 'group';
export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export const DAYS_OF_WEEK: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface ClinicOpdRoomBrief {
  id: string;
  roomName: string;
  roomCode: string | null;
  floorOrWing?: string | null;
  status?: 'active' | 'inactive';
}

export interface ClinicOpdRoom {
  id: string;
  clinicId: string;
  branchId: string | null;
  branchName: string | null;
  roomName: string;
  roomCode: string | null;
  floorOrWing: string | null;
  notes: string | null;
  status: 'active' | 'inactive';
  createdAt: string | null;
  updatedAt: string | null;
}

export interface OpdRoomPayload {
  roomName: string;
  roomCode?: string | null;
  floorOrWing?: string | null;
  notes?: string | null;
  branchId?: string | null;
  status: 'active' | 'inactive';
}

export interface DoctorSlot {
  id: string;
  branchId?: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  room?: ClinicOpdRoomBrief | null;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label: string | null;
  displayOrder: number;
  onlineBookingEnabled?: boolean;
}

export interface DoctorSlotPayload {
  id?: string | null;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label?: string | null;
  roomId?: string | null;
  onlineBookingEnabled?: boolean;
}

export interface DoctorUnavailability {
  id: string;
  doctorId: string;
  branchId?: string | null;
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
  endDate?: string | null;
  isFullDay: boolean;
  slotIds?: string[];
  reason?: string | null;
  branchId?: string | null;
}

export interface DoctorUnavailabilityBulkDeletePayload {
  ids?: string[];
  startDate?: string;
  endDate?: string | null;
  branchId?: string | null;
}

export interface TodayAvailability {
  status: 'available' | 'partial_unavailable' | 'unavailable_today' | 'off_today';
  label: string;
  reason: string | null;
}

export interface DoctorBranchMapping {
  id: string;
  branchId: string;
  branchName: string;
  branchCode: string | null;
  city: string | null;
  status: 'active' | 'inactive';
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots: DoctorSlot[];
  upcomingUnavailabilities: DoctorUnavailability[];
  todayAvailability: TodayAvailability;
  doctorSharePath: string | null;
  doctorShareUrl: string | null;
}

export interface CrossClinicOverlapBranchSlot {
  branchId: string;
  branchName: string;
  startTime: string;
  endTime: string;
}

export interface CrossClinicScheduleOverlap {
  dayOfWeek: DayOfWeek;
  overlapStartTime: string;
  overlapEndTime: string;
  clinicA: CrossClinicOverlapBranchSlot;
  clinicB: CrossClinicOverlapBranchSlot;
}

export interface DoctorBranchMappingPayload {
  branchId: string;
  status?: 'active' | 'inactive';
  clinicDays?: DayOfWeek[] | null;
  clinicStartTime?: string | null;
  clinicEndTime?: string | null;
  slots: DoctorSlotPayload[];
  confirmOverlaps?: boolean;
}

export interface ClinicProfile {
  id: string;
  clinicName: string;
  slug: string;
  tokenPrefix?: string | null;
  effectiveTokenPrefix?: string | null;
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
  dailySummaryEnabled?: boolean;
  dailySummaryHourIst?: number | null;
  effectiveDailySummaryHourIst?: number;
  defaultDailySummaryHourIst?: number;
  earlyQueueStartBufferMinutes?: number;
  defaultEarlyQueueStartBufferMinutes?: number;
  kioskSuccessResetSeconds?: number;
  kioskErrorResetSeconds?: number;
  defaultKioskSuccessResetSeconds?: number;
  defaultKioskErrorResetSeconds?: number;
  createdAt: string | null;
  subscriptionPlanId?: string | null;
  planStartedAt?: string | null;
  planExpiresAt?: string | null;
  planExpiry?: ClinicPlanExpiryInfo;
  bookingLock?: ClinicBookingLockInfo;
  trial?: ClinicTrialInfo;
}

export interface ClinicPlanExpiryInfo {
  hasPlan: boolean;
  planStatus: 'none' | 'active' | 'expiring_soon' | 'expired';
  planStartedAt: string | null;
  planExpiresAt: string | null;
  planStartDateDisplay: string | null;
  planExpiryDateDisplay: string | null;
  daysRemaining: number | null;
  isExpired: boolean;
  isExpiringSoon: boolean;
}

export interface ClinicBookingLockInfo {
  bookingLocked: boolean;
  reason: 'trial_expired' | 'plan_expired' | 'quota_exhausted' | null;
  code: string | null;
  title: string | null;
  message: string | null;
  publicMessage: string | null;
  exhaustedChannels: Array<'sms' | 'email'>;
}

export interface ClinicCommunicationLogItem {
  id: string;
  channel: 'sms' | 'email';
  recipient: string;
  ownerName: string;
  ownerType: 'clinic' | 'patient' | 'doctor' | 'admin';
  templateKey: string;
  eventLabel: string;
  subject: string;
  messagePreview: string;
  status: 'sent' | 'failed' | 'queued';
  errorMessage: string;
  createdAt: string | null;
}

export interface ClinicCommunicationLogsResponse {
  items: ClinicCommunicationLogItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    totalSent: number;
    totalFailed: number;
    totalSms: number;
    totalEmail: number;
  };
}

export interface ClinicTrialInfo {
  isFreeTrial: boolean;
  trialStatus: 'none' | 'active' | 'expiring_soon' | 'expired' | 'converted';
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  trialEndDateDisplay?: string | null;
  daysRemaining: number | null;
  isExpired: boolean;
  isExpiringSoon: boolean;
  isUrgentMilestone: boolean;
  bookingLocked: boolean;
  maxBranches: number | null;
  maxDoctors: number | null;
  trialDurationDays: number;
  limitMessage?: string | null;
  bookingLockedMessage?: string | null;
}

export interface ClinicStats {
  doctorCount: number;
  activeDoctorCount: number;
  branchCount: number;
  activeBranchCount: number;
}

import type { ClinicQuotaUsageResponse } from '@/components/quota-usage-card';

export interface ClinicTopupRequestPayload {
  channel: 'sms' | 'email';
  topupPackId?: string | null;
  quantity?: number | null;
  usageMonth?: string | null;
  note?: string | null;
}

export interface ClinicTopupRequestResponse {
  ticket: {
    id: string;
    ticketNumber: string;
    categoryKey: string;
    categoryLabel: string;
    subject: string;
    description: string;
    status: string;
    createdAt: string | null;
  };
  request: {
    channel: 'sms' | 'email';
    usageMonth: string;
    usageMonthLabel: string;
    topupPackId: string | null;
    packLabel: string;
    quantity: number;
    estimatedAmount: number | null;
    note: string | null;
  };
  message: string;
}

export interface ClinicMeResponse {
  clinic: ClinicProfile;
  sessionScope: 'clinic' | 'branch';
  branch: ClinicBranch | null;
  csrfToken: string;
  sessionExpiresAt: string | null;
  shareUrl: string;
  quotaUsage?: ClinicQuotaUsageResponse;
  stats: ClinicStats;
}

export interface ClinicDoctor {
  id: string;
  clinicId: string;
  branchId: string | null;
  branchName: string | null;
  branchMappings: DoctorBranchMapping[];
  scheduleOverlaps?: CrossClinicScheduleOverlap[];
  salutation?: string | null;
  fullName: string;
  displayName?: string;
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
  doctorAccountId?: string | null;
  portalLinkStatus?: 'not_invited' | 'invite_sent' | 'pending_acceptance' | 'accepted' | 'declined';
  portalAccountStatus?: 'pending' | 'active' | 'suspended' | null;
  invitedAt?: string | null;
  inviteRespondedAt?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DoctorPortalInviteResponse {
  doctor: ClinicDoctor;
  portalLinkStatus: 'not_invited' | 'invite_sent' | 'pending_acceptance' | 'accepted' | 'declined';
  accountExists: boolean;
  alreadyAccepted: boolean;
  phone: string;
  setupUrl: string | null;
  inviteToken?: string;
  loginUrl: string;
  expiresAt: string | null;
  delivery: {
    sms: { attempted: boolean; sent: boolean; reason?: string | null };
    email: { attempted: boolean; sent: boolean; reason?: string | null };
  };
  message: string;
}

export interface DoctorPayload {
  salutation?: string | null;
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
  branchMappings?: DoctorBranchMappingPayload[] | null;
  confirmOverlaps?: boolean;
}

export interface ClinicBranch {
  id: string;
  clinicId: string;
  branchName: string;
  branchCode: string | null;
  tokenPrefix?: string | null;
  effectiveTokenPrefix?: string | null;
  loginId: string | null;
  loginEnabled: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  credentialsSentAt: string | null;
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
  dailySummaryEnabled?: boolean;
  dailySummaryHourIst?: number | null;
  effectiveDailySummaryHourIst?: number;
  defaultDailySummaryHourIst?: number;
  kioskSuccessResetSeconds?: number | null;
  kioskErrorResetSeconds?: number | null;
  effectiveKioskSuccessResetSeconds?: number;
  effectiveKioskErrorResetSeconds?: number;
  doctorCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface BranchCredentialsPayload {
  loginId: string;
  password?: string | null;
  loginEnabled: boolean;
  sendEmail?: boolean;
  recipientEmail?: string | null;
}

export interface BranchCredentialsResponse {
  branch: ClinicBranch;
  emailSent: boolean;
  recipientEmail: string | null;
  emailError: string | null;
}

export interface BranchPayload {
  branchName: string;
  branchCode?: string | null;
  tokenPrefix?: string | null;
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
  salutation?: string | null;
  fullName: string;
  displayName?: string;
  specialization: string;
  qualification: string | null;
  experienceYears: number | null;
  consultationFee: number | null;
  avgConsultationMinutes: number | null;
  bio: string | null;
  branchId: string | null;
  branchName: string | null;
  branchMappings?: DoctorBranchMapping[];
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots: DoctorSlot[];
  todayRemainingSlots?: DoctorSlot[];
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
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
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
  mappedBranches?: ClinicBranch[];
  doctor: PublicDoctorSummary;
  upcomingDays: PublicDoctorUpcomingDay[];
}

export type WaitingRoomDisplayStatus =
  | 'serving'
  | 'active'
  | 'paused'
  | 'not_started'
  | 'ended'
  | 'unavailable';

export interface WaitingRoomDisplayOpd {
  key: string;
  slotId: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  qualification: string | null;
  branchId: string | null;
  branchName: string | null;
  room: {
    id: string;
    roomName: string;
    roomCode: string | null;
    floorOrWing: string | null;
  } | null;
  roomName: string | null;
  roomCode: string | null;
  floorOrWing: string | null;
  startTime: string;
  endTime: string;
  timeRangeDisplay: string;
  label: string | null;
  windowState: 'live' | 'upcoming' | 'ended';
  sessionStatus: QueueSessionStatus;
  displayStatus: WaitingRoomDisplayStatus;
  statusReason: string | null;
  startedAt: string | null;
  startedAtDisplay: string | null;
  isStarted: boolean;
  lateStartMinutes: number | null;
  nowServing: {
    tokenCode: string;
    tokenNumber: number;
  } | null;
  nextUp: Array<{
    tokenCode: string;
    tokenNumber: number;
    arrived: boolean;
    isMissedRequeued: boolean;
  }>;
  waitingCount: number;
  arrivedCount: number;
  completedCount: number;
}

export interface WaitingRoomDisplaySelectedSlot {
  slotId: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  branchId: string | null;
  branchName: string | null;
  roomName: string | null;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  timeRangeDisplay: string;
  label: string | null;
  isScheduledToday: boolean;
}

export interface WaitingRoomDisplayResponse {
  clinic: {
    clinicName: string;
    slug: string;
    clinicType: ClinicType;
    city: string | null;
    state: string | null;
  };
  selectedBranch: {
    id: string;
    branchName: string;
    branchCode: string | null;
    city: string | null;
  } | null;
  selectedSlot?: WaitingRoomDisplaySelectedSlot | null;
  branches: Array<{
    id: string;
    branchName: string;
    branchCode: string | null;
    city: string | null;
    isPrimary: boolean;
  }>;
  date: string;
  dayOfWeek: DayOfWeek;
  currentTimeIst: string;
  serverTimestamp: string | null;
  refreshIntervalSeconds: number;
  summary: {
    totalOpds: number;
    liveOpds: number;
    servingCount: number;
    pausedCount: number;
    notStartedCount: number;
    totalWaiting: number;
  };
  opds: WaitingRoomDisplayOpd[];
}

export function buildWaitingRoomDisplayUrls(
  slug: string,
  branchId?: string | null,
  slotId?: string | null,
): { relativeHref: string; fullUrl: string; displayPath: string } {
  const cleanBase = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
  const params = new URLSearchParams();
  if (branchId && branchId !== 'all') {
    params.set('branch', branchId);
  }
  if (slotId && slotId.trim()) {
    params.set('slot', slotId.trim());
  }
  const queryString = params.toString();
  const qs = queryString ? `?${queryString}` : '';
  const displayPath = `/c/${encodeURIComponent(slug)}/display${qs}`;
  const relativeHref = `${cleanBase}${displayPath}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const fullUrl = origin ? `${origin}${relativeHref}` : relativeHref;
  return { relativeHref, fullUrl, displayPath };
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

export interface CheckInArrivalResponse {
  alreadyArrived: boolean;
  message: string;
  arrival: {
    patientName: string;
    tokenCode: string;
    doctorName: string;
    roomName: string | null;
    bookingDate: string;
    status: string;
  };
}

export interface ScanTokenQrPayload {
  code: string;
  branchId?: string | null;
  phoneLast4?: string | null;
}

export function buildCheckInKioskUrls(
  slug: string,
  branchId?: string | null,
): { relativeHref: string; fullUrl: string; displayPath: string } {
  const cleanBase = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
  const qs = branchId && branchId !== 'all' ? `?branch=${encodeURIComponent(branchId)}` : '';
  const displayPath = `/c/${encodeURIComponent(slug)}/kiosk${qs}`;
  const relativeHref = `${cleanBase}${displayPath}`;
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return { relativeHref, fullUrl: origin ? `${origin}${relativeHref}` : relativeHref, displayPath };
}

export class ClinicApiError extends Error {
  status: number;
  code?: string;
  data?: Record<string, any>;
  constructor(message: string, status: number, code?: string, data?: Record<string, any>) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export type QueueSessionStatus = 'active' | 'paused' | 'stopped' | 'ended';
export type QueueTokenStatus =
  | 'booked'
  | 'checked_in'
  | 'in_consultation'
  | 'completed'
  | 'missed'
  | 'cancelled'
  | 'no_show';

export interface ClinicQueueSession {
  id: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  floorOrWing?: string | null;
  room?: ClinicOpdRoomBrief | null;
  status: QueueSessionStatus;
  statusReason: string | null;
  startedAt?: string | null;
  startedAtDisplay?: string | null;
  isStarted?: boolean;
  lateStartMinutes?: number | null;
  canStartNow?: boolean;
  earliestStartTime?: string | null;
  earliestStartTimeDisplay?: string | null;
  earlyStartBufferMinutes?: number;
  pausedAt: string | null;
  resumedAt: string | null;
  stoppedAt: string | null;
  endedAt: string | null;
  updatedAt: string | null;
  onlineBookingEnabled?: boolean;
  onlineBookingWeeklyDefault?: boolean;
  onlineBookingOverride?: boolean | null;
  onlineBookingClosedReason?: string | null;
  onlineBookingUpdatedAt?: string | null;
}

export interface ClinicQueueSlotSummary {
  id: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  label: string | null;
  windowState?: 'live' | 'upcoming' | 'ended';
  isOvertime?: boolean;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  room?: ClinicOpdRoomBrief | null;
  totalSpots: number;
  bookedCount: number;
  inConsultationCount?: number;
  waitingCount: number;
  completedCount: number;
  queueStatus: QueueSessionStatus;
  queueStatusReason: string | null;
  isPast: boolean;
  isUnavailable: boolean;
  unavailabilityReason: string | null;
  onlineBookingEnabled?: boolean;
  onlineBookingWeeklyDefault?: boolean;
  onlineBookingOverride?: boolean | null;
  onlineBookingClosedReason?: string | null;
  onlineBookingUpdatedAt?: string | null;
}

export interface ActiveOpdItem {
  key: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  branchId: string | null;
  branchName: string | null;
  bookingDate: string;
  slotId: string;
  startTime: string;
  endTime: string;
  timeRangeDisplay: string;
  label: string | null;
  windowState: 'live' | 'upcoming' | 'ended';
  isOvertime?: boolean;
  room: ClinicOpdRoomBrief | null;
  roomId: string | null;
  roomName: string | null;
  roomCode: string | null;
  sessionStatus: QueueSessionStatus;
  sessionStatusReason: string | null;
  onlineBookingEnabled?: boolean;
  onlineBookingWeeklyDefault?: boolean;
  onlineBookingOverride?: boolean | null;
  onlineBookingClosedReason?: string | null;
  onlineBookingUpdatedAt?: string | null;
  isUnavailable: boolean;
  unavailabilityReason: string | null;
  currentToken: {
    id: string;
    tokenCode: string;
    patientName: string;
  } | null;
  nextToken: {
    id: string;
    tokenCode: string;
    patientName: string;
    status: QueueTokenStatus;
  } | null;
  waitingCount: number;
  arrivedCount: number;
  completedCount: number;
  bookedCount: number;
  totalSpots: number;
}

export interface ActiveOpdsResponse {
  date: string;
  dayOfWeek: DayOfWeek;
  currentTimeIst: string;
  opds: ActiveOpdItem[];
}

export interface ClinicQueueCapacity {
  totalSpots: number;
  activeCount: number;
  overbookedCount: number;
  remainingSpots: number;
  isFull: boolean;
  waitingCount: number;
  arrivedCount: number;
  inConsultationCount: number;
  completedCount: number;
  missedCount: number;
  cancelledCount: number;
}

export interface ClinicQueueToken {
  id: string;
  tokenNumber: number;
  tokenCode: string;
  queuePosition: number;
  waitingPosition: number | null;
  bookingDate: string;
  slotId: string | null;
  slotStartTime: string;
  slotEndTime: string;
  slotLabel: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  floorOrWing?: string | null;
  bookingSource: 'qr_guest' | 'qr_patient' | 'portal_guest' | 'phone' | 'walk_in';
  bookingSourceLabel: string;
  patientName: string;
  patientPhone: string;
  patientEmail?: string | null;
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
  status: QueueTokenStatus;
  isOverbooked: boolean;
  overbookReason: string | null;
  missCount: number;
  lastMissedAt: string | null;
  isLate: boolean;
  lateInsertedAt: string | null;
  isRescheduled?: boolean;
  rescheduledAt?: string | null;
  rescheduleCount?: number;
  previousScheduleSummary?: string | null;
  rescheduleReason?: string | null;
  isPriorityOverride?: boolean;
  priorityOverrideReason?: string | null;
  priorityOverrideBy?: string | null;
  priorityOverrideAt?: string | null;
  checkedInAt: string | null;
  consultationStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string | null;
}

export interface ClinicQueueBookingWindow {
  minDate: string;
  maxDate: string;
  maxAdvanceDays: number;
}

export type DoctorAvailabilityDayStatus =
  | 'available'
  | 'full'
  | 'leave'
  | 'closed'
  | 'past'
  | 'no_opd';

export interface DoctorAvailabilityDay {
  date: string;
  dayOfWeek: DayOfWeek;
  offsetDays: number;
  status: DoctorAvailabilityDayStatus;
  totalSlots: number;
  bookableSlots: number;
  openSlots: number;
  fullSlots: number;
  unavailableSlots: number;
  closedSlots: number;
  pastSlots: number;
  totalSpots: number;
  bookedCount: number;
  remainingSpots: number;
  unavailabilityReason: string | null;
}

export interface DoctorAvailabilityCalendarResponse {
  doctor: {
    id: string;
    salutation?: string | null;
    fullName: string;
    displayName?: string;
    specialization: string;
    avgConsultationMinutes: number;
    status: string;
  };
  branch: {
    id: string;
    branchName: string;
    city: string;
  } | null;
  bookingWindow: ClinicQueueBookingWindow;
  workingDays: DayOfWeek[];
  summary: {
    totalDays: number;
    availableDays: number;
    fullDays: number;
    leaveDays: number;
    closedDays: number;
    noOpdDays: number;
    nextAvailableDate: string | null;
  };
  days: DoctorAvailabilityDay[];
}

export interface ClinicSlotQueueResponse {
  doctor: {
    id: string;
    salutation?: string | null;
    fullName: string;
    displayName?: string;
    specialization: string;
    avgConsultationMinutes: number;
    status: string;
  };
  branch: {
    id: string;
    branchName: string;
    city: string;
  } | null;
  date: string;
  dayOfWeek: DayOfWeek;
  bookingWindow?: ClinicQueueBookingWindow;
  availableSlots: ClinicQueueSlotSummary[];
  availableRooms?: ClinicOpdRoomBrief[];
  selectedSlot: ClinicQueueSlotSummary | null;
  session: ClinicQueueSession;
  capacity: ClinicQueueCapacity;
  currentlyServing: ClinicQueueToken | null;
  nextUp: ClinicQueueToken | null;
  tokens: ClinicQueueToken[];
}

export interface ClinicPatientLookupMatch {
  fullName: string;
  phone: string;
  email: string | null;
  age: number | null;
  gender: string | null;
  visitCount: number;
  lastVisitDate: string | null;
}

export interface ClinicPatientLookupResponse {
  found: boolean;
  phone: string;
  patient: ClinicPatientLookupMatch | null;
}

export interface ManualTokenPayload {
  doctorId: string;
  branchId?: string | null;
  bookingDate: string;
  slotId: string;
  bookingSource: 'phone' | 'walk_in';
  patientName: string;
  patientPhone: string;
  patientEmail?: string | null;
  patientAge?: number | null;
  patientGender?: string | null;
  notes?: string | null;
  markArrived?: boolean;
  confirmOverbook?: boolean;
  overbookReason?: string | null;
}

export interface TokenActionPayload {
  action: 'arrived' | 'start_consultation' | 'complete' | 'missed' | 'late_insert' | 'cancel';
  targetPosition?: number | null;
  reason?: string | null;
  priorityOverride?: boolean;
}

export interface RescheduleTokenPayload {
  bookingDate: string;
  slotId: string;
  reason?: string | null;
  confirmOverbook?: boolean;
  overbookReason?: string | null;
}

export interface RescheduleTokenResponse {
  token: ClinicQueueToken;
  previousTokenCode: string;
  previousDate: string;
  previousSlotStartTime: string;
  previousSlotEndTime: string;
  message: string;
}

export type QueueSessionCancelMode = 'none' | 'all' | 'selected';

export interface QueueSessionActionPayload {
  doctorId: string;
  branchId?: string | null;
  bookingDate: string;
  slotId: string;
  action: 'start' | 'pause' | 'resume' | 'stop' | 'end';
  reason?: string | null;
  cancelMode?: QueueSessionCancelMode;
  cancelBookingIds?: string[];
}

export interface QueueSessionActionResponse {
  session: ClinicQueueSession;
  cancelledCount?: number;
  cancelledTokenCodes?: string[];
  message: string;
}

export interface QueueSessionRoomPayload {
  doctorId: string;
  branchId?: string | null;
  bookingDate: string;
  slotId: string;
  roomId: string | null;
  notifyWaitingPatients?: boolean;
}

export interface QueueSessionOnlineBookingPayload {
  doctorId: string;
  branchId?: string | null;
  bookingDate: string;
  slotId: string;
  enabled: boolean;
  reason?: string | null;
}

export interface QueueSessionOnlineBookingResponse {
  session: ClinicQueueSession;
  message: string;
}

export type ClinicDashboardCapacityPeriod = 'week' | 'month' | 'custom';

export interface ClinicDashboardCapacityPeriodMeta {
  period: ClinicDashboardCapacityPeriod;
  startDate: string;
  endDate: string;
  days: number;
  label: string;
  unitLabel: string;
}

export interface ClinicDashboardQueryParams {
  branchId?: string | null;
  capacityPeriod?: ClinicDashboardCapacityPeriod;
  capacityStartDate?: string | null;
  capacityEndDate?: string | null;
}

export interface ClinicDashboardKpis {
  totalDoctors: number;
  activeDoctors: number;
  totalWeeklySlots: number;
  todaySlots: number;
  totalPatientsCapacity: number;
  weeklyPatientsCapacity?: number;
  periodPatientsCapacity?: number;
  periodSlots?: number;
  todayPatientsCapacity: number;
  totalTokensGenerated: number;
  todayTokensGenerated: number;
  todayCompletedTokens: number;
  todayWaitingTokens: number;
  todayInConsultationTokens: number;
  totalClinics: number;
  activeClinics: number;
}

export interface ClinicDashboardLiveQueueSlot {
  id: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  timeRangeDisplay: string;
  label: string | null;
  roomId?: string | null;
  roomName?: string | null;
  roomCode?: string | null;
  totalSpots: number;
  isUnavailable: boolean;
  unavailabilityReason: string | null;
  windowState: 'live' | 'upcoming' | 'ended';
}

export interface ClinicDashboardLiveQueue {
  key: string;
  doctorId: string;
  doctorName: string;
  specialization: string;
  avgConsultationMinutes: number;
  branchId: string | null;
  branchName: string | null;
  bookingDate: string;
  todaySlotsCount: number;
  room?: ClinicOpdRoomBrief | null;
  slot: ClinicDashboardLiveQueueSlot;
  session: ClinicQueueSession;
  currentToken: ClinicQueueToken | null;
  nextToken: ClinicQueueToken | null;
  waitingCount: number;
  arrivedCount: number;
  completedCount: number;
  bookedCount: number;
  remainingSpots: number;
}

export interface ClinicDashboardTokenTrendPoint {
  date: string;
  label: string;
  shortDay: DayOfWeek;
  total: number;
  qrOnline: number;
  phoneWalkIn: number;
  completed: number;
}

export interface ClinicDashboardWeeklyCapacityPoint {
  day: DayOfWeek;
  slots: number;
  capacity: number;
  weeklySlots?: number;
  weeklyCapacity?: number;
  occurrences?: number;
  isToday: boolean;
}

export interface ClinicDashboardGroupClinicRow {
  branchId: string;
  branchName: string;
  branchCode: string | null;
  city: string;
  status: 'active' | 'inactive';
  isPrimary: boolean;
  doctorCount: number;
  activeDoctorCount: number;
  weeklySlots: number;
  weeklyCapacity: number;
  periodSlots?: number;
  periodCapacity?: number;
  todaySlots: number;
  todayCapacity: number;
  totalTokens: number;
  todayTokens: number;
  waitingCount: number;
  inConsultationCount: number;
  completedTodayCount: number;
  liveStatus: 'in_consultation' | 'waiting' | 'paused' | 'stopped' | 'idle';
  liveStatusLabel: string;
}

export interface ClinicDashboardResponse {
  scope: {
    clinicType: ClinicType;
    sessionScope: 'clinic' | 'branch';
    selectedBranchId: string | null;
    selectedBranchName: string | null;
    todayDate: string;
    todayDayOfWeek: DayOfWeek;
    currentTimeIst: string;
    currentTimeDisplay: string;
    capacityPeriod: ClinicDashboardCapacityPeriodMeta;
  };
  kpis: ClinicDashboardKpis;
  liveQueues: ClinicDashboardLiveQueue[];
  tokenTrends: ClinicDashboardTokenTrendPoint[];
  weeklyCapacity: ClinicDashboardWeeklyCapacityPoint[];
  groupClinics: ClinicDashboardGroupClinicRow[];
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
      body,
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

  getQuotaUsage: (month?: string) => {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return clinicFetch<ClinicQuotaUsageResponse>(`/quota-usage${qs}`);
  },

  requestQuotaTopup: (payload: ClinicTopupRequestPayload) =>
    clinicFetch<ClinicTopupRequestResponse>('/quota-usage/topup-request', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCommunicationLogs: (params?: {
    channel?: 'all' | 'sms' | 'email';
    status?: 'all' | 'sent' | 'failed' | 'queued';
    month?: string | null;
    dateFrom?: string | null;
    dateTo?: string | null;
    search?: string | null;
    page?: number;
    pageSize?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.channel && params.channel !== 'all') qs.set('channel', params.channel);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.month && params.month.trim()) qs.set('month', params.month.trim());
    if (params?.dateFrom && params.dateFrom.trim()) qs.set('dateFrom', params.dateFrom.trim());
    if (params?.dateTo && params.dateTo.trim()) qs.set('dateTo', params.dateTo.trim());
    if (params?.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return clinicFetch<ClinicCommunicationLogsResponse>(
      `/communication-logs${query ? `?${query}` : ''}`,
    );
  },

  updateProfile: (payload: {
    tokenPrefix?: string | null;
    dailySummaryEnabled?: boolean;
    dailySummaryHourIst?: number | null;
    earlyQueueStartBufferMinutes?: number | null;
    kioskSuccessResetSeconds?: number | null;
    kioskErrorResetSeconds?: number | null;
  }) =>
    clinicFetch<{ clinic: ClinicProfile; branch: ClinicBranch | null; message: string }>('/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateBranchPreferences: (
    branchId: string,
    payload: {
      dailySummaryEnabled?: boolean;
      dailySummaryHourIst?: number | null;
      kioskSuccessResetSeconds?: number | null;
      kioskErrorResetSeconds?: number | null;
    },
  ) =>
    clinicFetch<{ branch: ClinicBranch; message: string }>(
      `/branches/${encodeURIComponent(branchId)}/preferences`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  listRooms: (params?: { branchId?: string | null; status?: 'active' | 'inactive' }) => {
    const qs = new URLSearchParams();
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return clinicFetch<{ rooms: ClinicOpdRoom[]; totalCount: number; activeCount: number }>(
      `/rooms${suffix}`,
    );
  },

  createRoom: (payload: OpdRoomPayload) =>
    clinicFetch<{ room: ClinicOpdRoom }>('/rooms', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRoom: (id: string, payload: OpdRoomPayload) =>
    clinicFetch<{ room: ClinicOpdRoom }>(`/rooms/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  updateRoomStatus: (id: string, status: 'active' | 'inactive') =>
    clinicFetch<{ room: ClinicOpdRoom }>(`/rooms/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  listActiveOpds: (params?: { date?: string; branchId?: string | null }) => {
    const qs = new URLSearchParams();
    if (params?.date) qs.set('date', params.date);
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return clinicFetch<ActiveOpdsResponse>(`/queue/active-opds${suffix}`);
  },

  getDashboard: (params?: ClinicDashboardQueryParams | string | null) => {
    const query = new URLSearchParams();
    if (typeof params === 'string') {
      if (params && params !== 'all') query.set('branchId', params);
    } else if (params) {
      if (params.branchId && params.branchId !== 'all') {
        query.set('branchId', params.branchId);
      }
      if (params.capacityPeriod) {
        query.set('capacityPeriod', params.capacityPeriod);
      }
      if (params.capacityPeriod === 'custom') {
        if (params.capacityStartDate) query.set('capacityStartDate', params.capacityStartDate);
        if (params.capacityEndDate) query.set('capacityEndDate', params.capacityEndDate);
      }
    }
    const qs = query.toString();
    return clinicFetch<ClinicDashboardResponse>(`/dashboard${qs ? `?${qs}` : ''}`);
  },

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

  updateDoctorStatus: (id: string, status: 'active' | 'inactive') =>
    clinicFetch<{ doctor: ClinicDoctor }>(`/doctors/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  inviteDoctor: (id: string) =>
    clinicFetch<DoctorPortalInviteResponse>(`/doctors/${encodeURIComponent(id)}/invite`, {
      method: 'POST',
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

  bulkDeleteDoctorUnavailabilities: (
    doctorId: string,
    payload: DoctorUnavailabilityBulkDeletePayload,
  ) =>
    clinicFetch<{
      deleted: boolean;
      deletedIds: string[];
      deletedCount: number;
      doctor: ClinicDoctor;
    }>(`/doctors/${encodeURIComponent(doctorId)}/unavailabilities/bulk-delete`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDoctorQrInfo: (doctorId: string, branchId?: string | null) => {
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<DoctorQrResponse>(`/doctors/${encodeURIComponent(doctorId)}/qr${qs}`);
  },

  upsertDoctorBranchMapping: (
    doctorId: string,
    branchId: string,
    payload: DoctorBranchMappingPayload,
  ) =>
    clinicFetch<{ doctor: ClinicDoctor }>(
      `/doctors/${encodeURIComponent(doctorId)}/branches/${encodeURIComponent(branchId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  removeDoctorBranchMapping: (doctorId: string, branchId: string) =>
    clinicFetch<{ deleted: boolean; doctor: ClinicDoctor }>(
      `/doctors/${encodeURIComponent(doctorId)}/branches/${encodeURIComponent(branchId)}`,
      {
        method: 'DELETE',
      },
    ),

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

  configureBranchCredentials: (branchId: string, payload: BranchCredentialsPayload) =>
    clinicFetch<BranchCredentialsResponse>(
      `/branches/${encodeURIComponent(branchId)}/credentials`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getQrInfo: (branchId?: string | null) => {
    const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<ClinicQrResponse>(`/qr${qs}`);
  },

  getPublicClinic: (slug: string, branchId?: string | null) => {
    const qs = branchId ? `?branch=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<PublicClinicResponse>(`/public/${encodeURIComponent(slug)}${qs}`);
  },

  getPublicDoctor: (slug: string, doctorId: string, branchId?: string | null) => {
    const qs = branchId ? `?branch=${encodeURIComponent(branchId)}` : '';
    return clinicFetch<PublicDoctorResponse>(
      `/public/${encodeURIComponent(slug)}/doctors/${encodeURIComponent(doctorId)}${qs}`,
    );
  },

  getPublicWaitingRoomDisplay: (
    slug: string,
    branchId?: string | null,
    signal?: AbortSignal,
    slotId?: string | null,
  ) => {
    const params = new URLSearchParams();
    if (branchId && branchId !== 'all') {
      params.set('branch', branchId);
    }
    if (slotId && slotId.trim()) {
      params.set('slot', slotId.trim());
    }
    const queryString = params.toString();
    const qs = queryString ? `?${queryString}` : '';
    return clinicFetch<WaitingRoomDisplayResponse>(
      `/public/${encodeURIComponent(slug)}/display${qs}`,
      { signal },
    );
  },

  lookupPincode: (pincode: string) =>
    clinicFetch<PincodeLookupResponse>(`/pincode/${encodeURIComponent(pincode)}`, {}, REG_API),

  getSlotQueue: (params: {
    doctorId: string;
    date?: string;
    slotId?: string | null;
    branchId?: string | null;
  }) => {
    const qs = new URLSearchParams();
    qs.set('doctorId', params.doctorId);
    if (params.date) qs.set('date', params.date);
    if (params.slotId) qs.set('slotId', params.slotId);
    if (params.branchId) qs.set('branchId', params.branchId);
    return clinicFetch<ClinicSlotQueueResponse>(`/queue/slot?${qs.toString()}`);
  },

  getDoctorAvailability: (
    params: {
      doctorId: string;
      branchId?: string | null;
      days?: number;
    },
    options?: { signal?: AbortSignal },
  ) => {
    const qs = new URLSearchParams();
    qs.set('doctorId', params.doctorId);
    if (params.branchId) qs.set('branchId', params.branchId);
    if (params.days != null) qs.set('days', String(params.days));
    return clinicFetch<DoctorAvailabilityCalendarResponse>(
      `/queue/availability?${qs.toString()}`,
      { signal: options?.signal },
    );
  },

  lookupQueuePatient: (phone: string, options?: { signal?: AbortSignal }) => {
    const qs = new URLSearchParams({ phone });
    return clinicFetch<ClinicPatientLookupResponse>(`/queue/patient-lookup?${qs.toString()}`, {
      signal: options?.signal,
    });
  },

  createManualToken: (payload: ManualTokenPayload) =>
    clinicFetch<{ token: ClinicQueueToken; message: string }>('/queue/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listQueueTokens: (params?: QueueTokensQueryParams) => {
    const qs = new URLSearchParams();
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.doctorId && params.doctorId !== 'all') qs.set('doctorId', params.doctorId);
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
    return clinicFetch<QueueTokensListResponse>(`/queue/tokens${suffix}`);
  },

  scanTokenQr: (payload: ScanTokenQrPayload) =>
    clinicFetch<CheckInArrivalResponse>('/queue/scan', {
      method: 'POST',
      body: JSON.stringify({ code: payload.code, branchId: payload.branchId || undefined }),
    }),

  performTokenAction: (bookingId: string, payload: TokenActionPayload) =>
    clinicFetch<{ token: ClinicQueueToken; message: string }>(
      `/queue/tokens/${encodeURIComponent(bookingId)}/action`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  rescheduleToken: (bookingId: string, payload: RescheduleTokenPayload) =>
    clinicFetch<RescheduleTokenResponse>(
      `/queue/tokens/${encodeURIComponent(bookingId)}/reschedule`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateQueueSessionStatus: (payload: QueueSessionActionPayload) =>
    clinicFetch<QueueSessionActionResponse>('/queue/session/status', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateQueueSessionRoom: (payload: QueueSessionRoomPayload) =>
    clinicFetch<{
      session: ClinicQueueSession;
      updatedBookingsCount: number;
      notifiedPatientsCount?: number;
      notificationsQueued?: boolean;
      message: string;
    }>('/queue/session/room', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateQueueSessionOnlineBooking: (payload: QueueSessionOnlineBookingPayload) =>
    clinicFetch<QueueSessionOnlineBookingResponse>('/queue/session/online-booking', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOpdReport: (params: ClinicReportQueryParams) =>
    clinicFetch<ClinicOpdReportResponse>(`/reports/opd${buildReportQueryString(params)}`),

  getWaitTimeReport: (params: ClinicReportQueryParams) =>
    clinicFetch<ClinicWaitTimeReportResponse>(`/reports/wait-time${buildReportQueryString(params)}`),

  getDoctorPerformanceReport: (params: ClinicReportQueryParams) =>
    clinicFetch<ClinicDoctorPerformanceReportResponse>(
      `/reports/doctors${buildReportQueryString(params)}`,
    ),

  getBranchComparisonReport: (params: ClinicReportQueryParams) =>
    clinicFetch<ClinicBranchComparisonReportResponse>(
      `/reports/branches${buildReportQueryString(params)}`,
    ),

  getPatientInsightsReport: (params: ClinicReportQueryParams) =>
    clinicFetch<ClinicPatientInsightsReportResponse>(
      `/reports/patients${buildReportQueryString(params)}`,
    ),

  getReportCsvUrl: (
    reportType: ClinicReportCsvType,
    params: ClinicReportQueryParams,
  ): string => `${PORTAL_API}/reports/${reportType}/export.csv${buildReportQueryString(params)}`,

  listPatients: (params?: ClinicPatientsQueryParams) => {
    const qs = new URLSearchParams();
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.doctorId && params.doctorId !== 'all') qs.set('doctorId', params.doctorId);
    if (params?.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return clinicFetch<ClinicPatientsResponse>(`/patients${suffix}`);
  },

  getPatientDetail: (
    patientKey: string,
    params?: { branchId?: string | null; doctorId?: string | null },
  ) => {
    const qs = new URLSearchParams();
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.doctorId && params.doctorId !== 'all') qs.set('doctorId', params.doctorId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return clinicFetch<ClinicPatientDetailResponse>(
      `/patients/${encodeURIComponent(patientKey)}${suffix}`,
    );
  },

  exportPatientsCsv: async (
    params?: {
      branchId?: string | null;
      doctorId?: string | null;
      search?: string | null;
    },
    fallbackFilename = 'clinic-patients.csv',
  ): Promise<string> => {
    const qs = new URLSearchParams();
    if (params?.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
    if (params?.doctorId && params.doctorId !== 'all') qs.set('doctorId', params.doctorId);
    if (params?.search && params.search.trim()) qs.set('search', params.search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`${PORTAL_API}/patients/export${suffix}`, {
      credentials: 'include',
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new ClinicApiError(
        body?.error || 'Failed to export patient records CSV.',
        res.status,
        body?.code,
        body,
      );
    }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    const filename = match?.[1] || fallbackFilename;

    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(objectUrl);
    return filename;
  },
};

export interface ClinicPatientsQueryParams {
  branchId?: string | null;
  doctorId?: string | null;
  search?: string | null;
  page?: number;
  pageSize?: number;
}

export interface QueueTokensQueryParams {
  startDate?: string | null;
  endDate?: string | null;
  branchId?: string | null;
  doctorId?: string | null;
  slotId?: string | null;
  timeFrom?: string | null;
  timeTo?: string | null;
  status?: string | null;
  bookingSource?: string | null;
  search?: string | null;
  page?: number;
  pageSize?: number;
}

export interface QueueTokenSlotOption {
  value: string;
  slotId: string | null;
  dayOfWeek: DayOfWeek | null;
  startTime: string;
  endTime: string;
  timeRangeDisplay: string;
  label: string | null;
  doctorId: string | null;
  doctorName: string | null;
  branchId: string | null;
  branchName: string | null;
  displayLabel: string;
}

export interface QueueTokenListSummary {
  totalGenerated: number;
  activeWaiting: number;
  booked: number;
  checkedIn: number;
  inConsultation: number;
  served: number;
  missedNoShow: number;
  missed: number;
  noShow: number;
  cancelled: number;
}

export interface QueueTokenListItem extends ClinicQueueToken {
  slotWindowDisplay: string | null;
  calledAt: string | null;
  updatedAt: string | null;
  clinicId: string;
  clinicName: string | null;
  branchId: string | null;
  branchName: string | null;
  branchCity: string | null;
  doctorId: string;
  doctorName: string;
  doctorSpecialization: string | null;
}

export interface QueueTokensListResponse {
  items: QueueTokenListItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: QueueTokenListSummary;
  availableSlots: QueueTokenSlotOption[];
}

export interface ClinicPatientItem {
  patientKey: string;
  patientId: string | null;
  fullName: string;
  phone: string;
  email: string | null;
  age: number | null;
  gender: string | null;
  hasAccount: boolean;
  accountStatus: string;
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

export interface ClinicPatientsResponse {
  items: ClinicPatientItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ClinicPatientAppointment {
  id: string;
  tokenNumber: number;
  tokenCode: string;
  queuePosition: number;
  bookingDate: string;
  slotId: string | null;
  slotStartTime: string | null;
  slotEndTime: string | null;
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
  bookingSource: string;
  bookingSourceLabel: string;
  status: QueueTokenStatus;
  isOverbooked: boolean;
  overbookReason: string | null;
  missCount: number;
  lastMissedAt: string | null;
  isLate: boolean;
  lateInsertedAt: string | null;
  isRescheduled: boolean;
  rescheduledAt: string | null;
  rescheduleCount: number;
  previousScheduleSummary: string | null;
  rescheduleReason: string | null;
  isPriorityOverride?: boolean;
  priorityOverrideReason?: string | null;
  priorityOverrideBy?: string | null;
  priorityOverrideAt?: string | null;
  tentativeTime: string | null;
  tentativeTimeDisplay: string | null;
  recommendedArrivalTime: string | null;
  recommendedArrivalTimeDisplay: string | null;
  checkedInAt: string | null;
  consultationStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string | null;
}

export interface ClinicPatientDetailResponse {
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
  appointments: ClinicPatientAppointment[];
}

export type ClinicReportType = 'opd' | 'wait-time' | 'doctors' | 'branches' | 'patients';
export type ClinicReportCsvType = ClinicReportType | 'rooms';
export type ClinicReportPreset = 'today' | 'last_7_days' | 'last_30_days' | 'this_month' | 'custom';

export interface ClinicReportQueryParams {
  preset?: ClinicReportPreset;
  startDate?: string;
  endDate?: string;
  branchId?: string | null;
  doctorId?: string | null;
  bookingSource?: string | null;
}

export interface ClinicReportFiltersMeta {
  preset: ClinicReportPreset;
  startDate: string;
  endDate: string;
  branchId: string | null;
  branchName: string | null;
  doctorId: string | null;
  doctorName: string | null;
  bookingSource: string;
  isGroup: boolean;
  isBranchSession: boolean;
  canCompareBranches: boolean;
}

export interface ClinicOpdReportResponse {
  filters: ClinicReportFiltersMeta;
  summary: {
    totalTokens: number;
    booked: number;
    checkedIn: number;
    inConsultation: number;
    completed: number;
    cancelled: number;
    noShow: number;
    missed: number;
    overbooked: number;
    lateArrivals: number;
    completionRatePct: number;
    cancellationRatePct: number;
    noShowRatePct: number;
    qrOnlineCount: number;
    deskManualCount: number;
  };
  dailyTrend: Array<{
    date: string;
    label: string;
    day: string;
    total: number;
    completed: number;
    cancelled: number;
    noShow: number;
    missed: number;
    active: number;
    overbooked: number;
    roomBreakdown?: string;
  }>;
  bookingSourceMix: Array<{
    source: string;
    label: string;
    count: number;
    percentage: number;
  }>;
  topCancellationReasons: Array<{
    reason: string;
    count: number;
    percentage: number;
  }>;
  roomUtilization: ClinicOpdRoomUtilizationRow[];
}

export interface ClinicOpdRoomUtilizationRow {
  roomKey: string;
  roomId: string | null;
  roomName: string;
  roomCode: string | null;
  floorOrWing: string | null;
  branchId: string | null;
  branchName: string | null;
  status: string;
  isUnassigned: boolean;
  doctorCount: number;
  scheduledSlots: number;
  scheduledCapacity: number;
  unavailableCapacity: number;
  effectiveCapacity: number;
  bookedTokens: number;
  activeBookedTokens: number;
  completedTokens: number;
  cancelledTokens: number;
  noShowTokens: number;
  missedTokens: number;
  overbookedTokens: number;
  utilizationPct: number;
  completionRatePct: number;
  avgWaitMinutes: number | null;
}

export interface ClinicWaitTimeReportResponse {
  filters: ClinicReportFiltersMeta;
  summary: {
    totalTokens: number;
    avgWaitMinutes: number | null;
    medianWaitMinutes: number | null;
    avgActualConsultMinutes: number | null;
    avgConfiguredConsultMinutes: number | null;
    paceVarianceMinutes: number | null;
    waitSamplesCount: number;
    consultSamplesCount: number;
    peakHourLabel: string | null;
    busiestDay: string | null;
  };
  byDoctor: Array<{
    doctorId: string;
    doctorName: string;
    specialization: string;
    totalTokens: number;
    completedTokens: number;
    waitSamples: number;
    avgWaitMinutes: number | null;
    consultSamples: number;
    avgActualConsultMinutes: number | null;
    configuredConsultMinutes: number;
    varianceMinutes: number | null;
  }>;
  bySlot: Array<{
    doctorId: string;
    doctorName: string;
    slotLabel: string;
    slotStartTime: string;
    slotEndTime: string;
    slotWindow: string;
    totalTokens: number;
    completedTokens: number;
    avgWaitMinutes: number | null;
    avgActualConsultMinutes: number | null;
    configuredConsultMinutes: number;
    varianceMinutes: number | null;
  }>;
  peakHours: Array<{
    hour: number;
    label: string;
    rangeLabel: string;
    tokenCount: number;
    completedCount: number;
    avgWaitMinutes: number | null;
  }>;
  busiestDays: Array<{
    day: string;
    tokenCount: number;
    completedCount: number;
    avgWaitMinutes: number | null;
  }>;
}

export interface ClinicDoctorPerformanceReportResponse {
  filters: ClinicReportFiltersMeta;
  summary: {
    doctorCount: number;
    totalScheduledCapacity: number;
    totalEffectiveCapacity: number;
    totalUnavailableCapacity: number;
    totalLeaveDays: number;
    totalBookedTokens: number;
    totalCompletedTokens: number;
    overallUtilizationPct: number;
    overallCompletionRatePct: number;
    totalEstimatedFeeValue: number;
  };
  doctors: Array<{
    doctorId: string;
    doctorName: string;
    specialization: string;
    status: string;
    opdRooms?: string[];
    scheduledSlots: number;
    scheduledCapacity: number;
    unavailableSlots: number;
    unavailableCapacity: number;
    effectiveCapacity: number;
    leaveDays: number;
    bookedTokens: number;
    activeBookedTokens: number;
    completedTokens: number;
    cancelledTokens: number;
    noShowTokens: number;
    missedTokens: number;
    overbookedTokens: number;
    utilizationPct: number;
    completionRatePct: number;
    consultationFee: number | null;
    estimatedFeeValue: number;
  }>;
}

export interface ClinicBranchComparisonReportResponse {
  filters: ClinicReportFiltersMeta;
  available: boolean;
  summary: {
    branchCount: number;
    totalTokens: number;
    topVolumeBranch: string | null;
    highestUtilizationBranch: string | null;
    bestCompletionBranch: string | null;
    lowestWaitBranch: string | null;
  };
  branches: Array<{
    branchId: string;
    branchName: string;
    branchCode: string | null;
    city: string | null;
    status: string;
    isPrimary: boolean;
    doctorCount: number;
    scheduledCapacity: number;
    effectiveCapacity: number;
    totalTokens: number;
    completedTokens: number;
    cancelledTokens: number;
    noShowTokens: number;
    overbookedTokens: number;
    slotUtilizationPct: number;
    completionRatePct: number;
    avgWaitMinutes: number | null;
    estimatedFeeValue: number;
  }>;
}

export interface ClinicPatientInsightsReportResponse {
  filters: ClinicReportFiltersMeta;
  summary: {
    totalTokens: number;
    uniquePatients: number;
    newPatients: number;
    repeatPatients: number;
    returningFromPriorPeriod: number;
    multiVisitInPeriod: number;
    repeatRatePct: number;
    avgVisitsPerPatient: number;
    digitalSharePct: number;
    ageCapturedCount: number;
    ageCaptureRatePct: number;
    genderCapturedCount: number;
    genderCaptureRatePct: number;
  };
  patientMix: Array<{
    segment: string;
    count: number;
    percentage: number;
  }>;
  channelAdoption: Array<{
    source: string;
    label: string;
    tokens: number;
    uniquePatients: number;
    percentage: number;
  }>;
  ageBreakdown: Array<{
    bucket: string;
    count: number;
    percentage: number;
  }>;
  genderBreakdown: Array<{
    gender: string;
    count: number;
    percentage: number;
  }>;
}

function buildReportQueryString(params: ClinicReportQueryParams): string {
  const qs = new URLSearchParams();
  if (params.preset) qs.set('preset', params.preset);
  if (params.preset === 'custom') {
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
  }
  if (params.branchId && params.branchId !== 'all') qs.set('branchId', params.branchId);
  if (params.doctorId && params.doctorId !== 'all') qs.set('doctorId', params.doctorId);
  if (params.bookingSource && params.bookingSource !== 'all') {
    qs.set('bookingSource', params.bookingSource);
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}
