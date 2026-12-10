import { adminFetchJson, buildAdminApiError, NETWORK_ERROR_MESSAGE } from '@/lib/auth';

export type DatePreset = 'today' | 'last_7_days' | 'last_30_days' | 'this_month' | 'custom';
export type GranularityOption = 'auto' | 'daily' | 'weekly' | 'monthly';
export type ReportTabKey = 'growth' | 'throughput' | 'efficiency' | 'specialization' | 'feedback';

export interface ReportFilterParams {
  startDate: string;
  endDate: string;
  clinicId: string;
  specialization: string;
  bookingSource: string;
  granularity?: GranularityOption;
  role?: string;
  rating?: number | null;
  status?: string;
}

export interface ReportFilterOptionsResponse {
  clinics: Array<{
    id: string;
    clinicName: string;
    clinicType: 'individual' | 'group' | string;
    city: string | null;
    status: string;
  }>;
  specializations: string[];
  bookingSources: Array<{
    value: string;
    label: string;
  }>;
  defaultStartDate: string;
  defaultEndDate: string;
}

export interface GrowthReportResponse {
  startDate: string;
  endDate: string;
  granularity: string;
  summary: {
    totalClinics: number;
    newClinicsInPeriod: number;
    activeClinics: number;
    pendingClinics: number;
    suspendedClinics: number;
    individualClinics: number;
    groupClinics: number;
    totalBranches: number;
    activeBranches: number;
    groupClinicsWithBranches: number;
    branchAdoptionRate: number;
    avgBranchesPerGroup: number;
    totalDoctors: number;
    activeDoctors: number;
    newDoctorsInPeriod: number;
    invitedDoctors: number;
    acceptedDoctors: number;
    pendingInviteDoctors: number;
    declinedDoctors: number;
    notInvitedDoctors: number;
    portalAcceptanceRate: number;
    portalOnboardingRate: number;
  };
  trend: Array<{
    bucket: string;
    label: string;
    newClinics: number;
    cumulativeClinics: number;
    newDoctors: number;
    newBranches: number;
  }>;
  typeSplit: Array<{ key: string; name: string; count: number; pct: number }>;
  statusSplit: Array<{ key: string; name: string; count: number; pct: number }>;
  doctorPortalSplit: Array<{ key: string; name: string; count: number; pct: number }>;
  clinicRows: Array<{
    clinicId: string;
    clinicName: string;
    slug: string;
    clinicType: string;
    status: string;
    city: string;
    state: string;
    registeredAt: string | null;
    branchCount: number;
    activeBranchCount: number;
    doctorCount: number;
    activeDoctorCount: number;
    invitedDoctors: number;
    acceptedPortalDoctors: number;
    portalAcceptanceRate: number;
  }>;
}

export interface ThroughputReportResponse {
  startDate: string;
  endDate: string;
  granularity: string;
  summary: {
    totalTokens: number;
    completedTokens: number;
    completionRate: number;
    cancelledTokens: number;
    cancellationRate: number;
    noShowTokens: number;
    noShowRate: number;
    missedTokens: number;
    missedRate: number;
    activeWaitingTokens: number;
    uniquePatients: number;
    activeClinicsWithTokens: number;
  };
  trend: Array<{
    bucket: string;
    label: string;
    total: number;
    completed: number;
    cancelled: number;
    noShow: number;
    missed: number;
    active: number;
  }>;
  channelMix: Array<{
    source: string;
    label: string;
    count: number;
    pct: number;
    completed: number;
    completionRate: number;
  }>;
  statusMix: Array<{
    status: string;
    label: string;
    count: number;
    pct: number;
  }>;
  topClinics: Array<{
    clinicId: string;
    clinicName: string;
    city: string;
    clinicType: string;
    totalTokens: number;
    completed: number;
    cancelled: number;
    noShow: number;
    missed: number;
    active: number;
    completionRate: number;
    cancellationRate: number;
    noShowRate: number;
    missedRate: number;
    uniquePatients: number;
  }>;
}

export interface EfficiencyReportResponse {
  startDate: string;
  endDate: string;
  granularity: string;
  summary: {
    totalTokens: number;
    avgWaitMinutes: number | null;
    medianWaitMinutes: number | null;
    waitSampleCount: number;
    avgActualConsultMinutes: number | null;
    avgConfiguredConsultMinutes: number | null;
    durationVarianceMinutes: number | null;
    consultSampleCount: number;
    lateArrivalsCount: number;
    lateArrivalRate: number;
    overbookingsCount: number;
    overbookingRate: number;
    totalQueueSessions: number;
    pausedSessionsCount: number;
    stoppedSessionsCount: number;
    disruptedSessionsCount: number;
    disruptionRate: number;
  };
  trend: Array<{
    bucket: string;
    label: string;
    avgWaitMinutes: number | null;
    avgActualConsultMinutes: number | null;
    avgConfiguredConsultMinutes: number | null;
    lateArrivals: number;
    overbookings: number;
  }>;
  clinicRows: Array<{
    clinicId: string;
    clinicName: string;
    city: string;
    totalTokens: number;
    avgWaitMinutes: number | null;
    avgActualConsultMinutes: number | null;
    avgConfiguredConsultMinutes: number | null;
    durationVarianceMinutes: number | null;
    lateArrivals: number;
    lateArrivalRate: number;
    overbookings: number;
    overbookingRate: number;
    totalSessions: number;
    pausedSessions: number;
    stoppedSessions: number;
  }>;
  disruptedSessions: Array<{
    sessionId: string;
    queueDate: string;
    clinicId: string;
    clinicName: string;
    doctorName: string;
    specialization: string;
    slotWindow: string;
    status: string;
    statusReason: string;
    pausedAt: string | null;
    stoppedAt: string | null;
  }>;
}

export interface SpecializationReportResponse {
  startDate: string;
  endDate: string;
  summary: {
    totalSpecializations: number;
    totalBookings: number;
    totalSlotCapacity: number;
    overallUtilizationRate: number;
    topSpecialization: string | null;
    topSpecializationBookings: number;
    peakDayOfWeek: string | null;
    peakDayBookings: number;
    busiestSlotWindow: string | null;
    busiestSlotBookings: number;
  };
  specializationRows: Array<{
    specialization: string;
    doctorCount: number;
    activeSlotCount: number;
    totalCapacity: number;
    totalBookings: number;
    nonCancelledBookings: number;
    completedBookings: number;
    completionRate: number;
    utilizationRate: number;
    overbookedCount: number;
  }>;
  peakDaysOfWeek: Array<{
    day: string;
    occurrences: number;
    totalBookings: number;
    completedBookings: number;
    avgBookingsPerDay: number;
    sharePct: number;
  }>;
  busiestSlotWindows: Array<{
    slotStartTime: string;
    slotEndTime: string;
    windowLabel: string;
    totalBookings: number;
    completedBookings: number;
    overbookedCount: number;
    sharePct: number;
  }>;
}

export interface FeedbackReportResponse {
  startDate: string;
  endDate: string;
  granularity: string;
  summary: {
    totalFeedback: number;
    overallAverageRating: number | null;
    approvedCount: number;
    pendingCount: number;
    rejectedCount: number;
    approvalRate: number;
    positiveCount: number;
    positiveRate: number;
    negativeCount: number;
    byRole: {
      patient: { count: number; averageRating: number | null };
      clinic: { count: number; averageRating: number | null };
      doctor: { count: number; averageRating: number | null };
    };
  };
  roleBreakdown: Array<{
    role: 'patient' | 'clinic' | 'doctor';
    label: string;
    count: number;
    averageRating: number | null;
    sharePct: number;
  }>;
  starDistribution: Array<{
    rating: number;
    count: number;
    sharePct: number;
  }>;
  trend: Array<{
    bucket: string;
    label: string;
    count: number;
    averageRating: number | null;
    patientAvg: number | null;
    clinicAvg: number | null;
    doctorAvg: number | null;
    approvedCount: number;
  }>;
  rows: Array<{
    id: string;
    createdAt: string | null;
    authorName: string;
    authorRole: 'patient' | 'clinic' | 'doctor';
    roleLabel: string;
    clinicId: string | null;
    clinicName: string | null;
    city: string | null;
    rating: number;
    comment: string | null;
    moderationStatus: 'pending' | 'approved' | 'rejected';
    moderationStatusLabel: string;
    source: string;
  }>;
}

const API_BASE = `${import.meta.env.BASE_URL}api/reports`;

function buildQuery(params: ReportFilterParams, extra?: Record<string, string | undefined>): string {
  const qs = new URLSearchParams();
  if (params.startDate) qs.set('startDate', params.startDate);
  if (params.endDate) qs.set('endDate', params.endDate);
  if (params.clinicId && params.clinicId !== 'all') qs.set('clinicId', params.clinicId);
  if (params.specialization && params.specialization !== 'all') {
    qs.set('specialization', params.specialization);
  }
  if (params.bookingSource && params.bookingSource !== 'all') {
    qs.set('bookingSource', params.bookingSource);
  }
  if (params.granularity && params.granularity !== 'auto') {
    qs.set('granularity', params.granularity);
  }
  if (params.role && params.role !== 'all') {
    qs.set('role', params.role);
  }
  if (params.rating !== undefined && params.rating !== null) {
    qs.set('rating', String(params.rating));
  }
  if (params.status && params.status !== 'all') {
    qs.set('status', params.status);
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v) qs.set(k, v);
    }
  }
  return qs.toString();
}

export function fetchReportFilters(): Promise<ReportFilterOptionsResponse> {
  return adminFetchJson<ReportFilterOptionsResponse>(
    `${API_BASE}/filters`,
    {},
    'Failed to load report filter options.',
  );
}

export function fetchGrowthReport(params: ReportFilterParams): Promise<GrowthReportResponse> {
  return adminFetchJson<GrowthReportResponse>(
    `${API_BASE}/growth?${buildQuery(params)}`,
    {},
    'Failed to load Network & Clinic Growth report.',
  );
}

export function fetchThroughputReport(params: ReportFilterParams): Promise<ThroughputReportResponse> {
  return adminFetchJson<ThroughputReportResponse>(
    `${API_BASE}/throughput?${buildQuery(params)}`,
    {},
    'Failed to load Token & Queue Throughput report.',
  );
}

export function fetchEfficiencyReport(params: ReportFilterParams): Promise<EfficiencyReportResponse> {
  return adminFetchJson<EfficiencyReportResponse>(
    `${API_BASE}/efficiency?${buildQuery(params)}`,
    {},
    'Failed to load Wait-Time & OPD Efficiency report.',
  );
}

export function fetchSpecializationReport(
  params: ReportFilterParams,
): Promise<SpecializationReportResponse> {
  return adminFetchJson<SpecializationReportResponse>(
    `${API_BASE}/specialization?${buildQuery(params)}`,
    {},
    'Failed to load Specialization & Capacity report.',
  );
}

export function fetchFeedbackReport(
  params: ReportFilterParams,
): Promise<FeedbackReportResponse> {
  return adminFetchJson<FeedbackReportResponse>(
    `${API_BASE}/feedback?${buildQuery(params)}`,
    {},
    'Failed to load Feedback & Ratings report.',
  );
}

export async function downloadReportCsv(
  report: ReportTabKey,
  params: ReportFilterParams,
  table?: string,
): Promise<string> {
  const qs = buildQuery(params, table ? { table } : undefined);
  const url = `${API_BASE}/${report}/export?${qs}`;

  let res: Response;
  try {
    res = await fetch(url, { credentials: 'include' });
  } catch {
    throw new Error(NETWORK_ERROR_MESSAGE);
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    throw buildAdminApiError(res.status, body, 'Failed to export CSV report.');
  }

  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || `digiq-${report}-report.csv`;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return filename;
}

export function computePresetDates(preset: Exclude<DatePreset, 'custom'>): {
  startDate: string;
  endDate: string;
} {
  const now = new Date();
  // Format local/IST YYYY-MM-DD safely
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (preset === 'today') {
    const iso = fmt(end);
    return { startDate: iso, endDate: iso };
  }
  if (preset === 'last_7_days') {
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    return { startDate: fmt(start), endDate: fmt(end) };
  }
  if (preset === 'this_month') {
    const start = new Date(end.getFullYear(), end.getMonth(), 1);
    return { startDate: fmt(start), endDate: fmt(end) };
  }
  // last_30_days
  const start = new Date(end);
  start.setDate(start.getDate() - 29);
  return { startDate: fmt(start), endDate: fmt(end) };
}
