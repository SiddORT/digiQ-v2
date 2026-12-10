import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  Calendar,
  CalendarOff,
  CheckCircle2,
  Clock,
  DoorOpen,
  Download,
  Filter,
  IndianRupee,
  Network,
  RefreshCw,
  Stethoscope,
  Ticket,
  TrendingUp,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from 'recharts';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatCard,
  StatusPill,
  td,
  th,
  type Tone,
} from '@/components/kit';
import { Button } from '@/components/ui/button';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  clinicApi,
  ClinicApiError,
  type ClinicBranch,
  type ClinicBranchComparisonReportResponse,
  type ClinicDoctor,
  type ClinicDoctorPerformanceReportResponse,
  type ClinicMeResponse,
  type ClinicOpdReportResponse,
  type ClinicPatientInsightsReportResponse,
  type ClinicReportCsvType,
  type ClinicReportPreset,
  type ClinicReportQueryParams,
  type ClinicReportType,
  type ClinicWaitTimeReportResponse,
} from '@/lib/clinic-api';
import { cn } from '@/lib/utils';

interface ClinicReportsViewProps {
  me: ClinicMeResponse;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
}

const DATE_PRESETS: Array<{ value: ClinicReportPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: 'Last 7 Days' },
  { value: 'last_30_days', label: 'Last 30 Days' },
  { value: 'this_month', label: 'This Month' },
  { value: 'custom', label: 'Custom Range' },
];

const BOOKING_SOURCE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All Booking Sources' },
  { value: 'qr_guest', label: 'QR Guest' },
  { value: 'qr_patient', label: 'QR Patient' },
  { value: 'portal_guest', label: 'Portal Guest' },
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'phone', label: 'Phone' },
];

const OPD_TREND_CONFIG = {
  completed: { label: 'Completed', color: '#10B981' },
  active: { label: 'Booked / Active', color: '#315CEB' },
  cancelled: { label: 'Cancelled', color: '#EF4444' },
  noShow: { label: 'No-Show', color: '#F59E0B' },
  missed: { label: 'Missed', color: '#8B5CF6' },
} satisfies ChartConfig;

const SOURCE_MIX_CONFIG = {
  count: { label: 'Tokens', color: '#315CEB' },
} satisfies ChartConfig;

const PEAK_HOURS_CONFIG = {
  tokenCount: { label: 'Tokens', color: '#315CEB' },
} satisfies ChartConfig;

const BUSIEST_DAYS_CONFIG = {
  tokenCount: { label: 'Tokens', color: '#12BFD0' },
} satisfies ChartConfig;

const DOCTOR_PACE_CONFIG = {
  avgActualConsultMinutes: { label: 'Actual Duration (min)', color: '#315CEB' },
  configuredConsultMinutes: { label: 'Configured Duration (min)', color: '#12BFD0' },
} satisfies ChartConfig;

const DOCTOR_UTIL_CONFIG = {
  effectiveCapacity: { label: 'Effective Capacity', color: '#CBD5E1' },
  bookedTokens: { label: 'Booked', color: '#315CEB' },
  completedTokens: { label: 'Completed', color: '#10B981' },
} satisfies ChartConfig;

const BRANCH_COMPARISON_CONFIG = {
  totalTokens: { label: 'Total Tokens', color: '#315CEB' },
  completedTokens: { label: 'Completed', color: '#10B981' },
} satisfies ChartConfig;

const CHANNEL_ADOPTION_CONFIG = {
  tokens: { label: 'Tokens', color: '#315CEB' },
  uniquePatients: { label: 'Unique Patients', color: '#12BFD0' },
} satisfies ChartConfig;

const AGE_BREAKDOWN_CONFIG = {
  count: { label: 'Patients', color: '#315CEB' },
} satisfies ChartConfig;

const PIE_COLORS = ['#315CEB', '#12BFD0', '#10B981', '#F59E0B', '#8B5CF6'];

const ACCENT_PRIMARY = 'linear-gradient(135deg,#172C83,#315CEB)';
const ACCENT_SUCCESS = 'linear-gradient(135deg,#059669,#10B981)';
const ACCENT_DANGER = 'linear-gradient(135deg,#DC2626,#EF4444)';
const ACCENT_WARN = 'linear-gradient(135deg,#D97706,#F59E0B)';
const ACCENT_TEAL = 'linear-gradient(135deg,#0B8E9B,#12BFD0)';
const ACCENT_INFO = 'linear-gradient(135deg,#2563EB,#087DE5)';

function formatInr(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

function formatMins(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return `${val} min`;
}

function getDefaultCustomDates(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const startDt = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
  const start = startDt.toISOString().slice(0, 10);
  return { start, end };
}

export function ClinicReportsView({ me, branches, doctors }: ClinicReportsViewProps) {
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);
  const canCompareBranches = isGroup && !isBranchSession;

  const [activeReport, setActiveReport] = useState<ClinicReportType>('opd');
  const [preset, setPreset] = useState<ClinicReportPreset>('last_30_days');
  const defaultCustom = useMemo(() => getDefaultCustomDates(), []);
  const [customStart, setCustomStart] = useState(defaultCustom.start);
  const [customEnd, setCustomEnd] = useState(defaultCustom.end);
  const [appliedCustomStart, setAppliedCustomStart] = useState(defaultCustom.start);
  const [appliedCustomEnd, setAppliedCustomEnd] = useState(defaultCustom.end);

  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('all');
  const [selectedSource, setSelectedSource] = useState<string>('all');

  const [opdData, setOpdData] = useState<ClinicOpdReportResponse | null>(null);
  const [waitData, setWaitData] = useState<ClinicWaitTimeReportResponse | null>(null);
  const [doctorData, setDoctorData] = useState<ClinicDoctorPerformanceReportResponse | null>(null);
  const [branchData, setBranchData] = useState<ClinicBranchComparisonReportResponse | null>(null);
  const [patientData, setPatientData] = useState<ClinicPatientInsightsReportResponse | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Filter doctor dropdown by selected branch when group admin picks a branch
  const filteredDoctorOptions = useMemo(() => {
    if (!canCompareBranches || selectedBranchId === 'all') return doctors;
    return doctors.filter(
      (d) =>
        d.branchId === selectedBranchId ||
        (d.branchMappings || []).some((m) => m.branchId === selectedBranchId),
    );
  }, [canCompareBranches, selectedBranchId, doctors]);

  // Reset doctor selection if selected doctor is not in newly selected branch
  useEffect(() => {
    if (
      selectedDoctorId !== 'all' &&
      !filteredDoctorOptions.some((d) => d.id === selectedDoctorId)
    ) {
      setSelectedDoctorId('all');
    }
  }, [filteredDoctorOptions, selectedDoctorId]);

  const queryParams = useMemo<ClinicReportQueryParams>(
    () => ({
      preset,
      startDate: preset === 'custom' ? appliedCustomStart : undefined,
      endDate: preset === 'custom' ? appliedCustomEnd : undefined,
      branchId: canCompareBranches ? selectedBranchId : undefined,
      doctorId: selectedDoctorId,
      bookingSource: selectedSource,
    }),
    [
      preset,
      appliedCustomStart,
      appliedCustomEnd,
      canCompareBranches,
      selectedBranchId,
      selectedDoctorId,
      selectedSource,
    ],
  );

  const loadActiveReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (activeReport === 'opd') {
        const res = await clinicApi.getOpdReport(queryParams);
        setOpdData(res);
      } else if (activeReport === 'wait-time') {
        const res = await clinicApi.getWaitTimeReport(queryParams);
        setWaitData(res);
      } else if (activeReport === 'doctors') {
        const res = await clinicApi.getDoctorPerformanceReport(queryParams);
        setDoctorData(res);
      } else if (activeReport === 'branches') {
        const res = await clinicApi.getBranchComparisonReport(queryParams);
        setBranchData(res);
      } else {
        const res = await clinicApi.getPatientInsightsReport(queryParams);
        setPatientData(res);
      }
    } catch (err) {
      if (err instanceof ClinicApiError) {
        setError(err.message);
      } else {
        setError('Unable to load report data. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [activeReport, queryParams]);

  useEffect(() => {
    void loadActiveReport();
  }, [loadActiveReport]);

  function handleApplyCustomRange() {
    if (!customStart || !customEnd) return;
    if (customStart > customEnd) {
      setError('Start date must be on or before end date.');
      return;
    }
    setError(null);
    setAppliedCustomStart(customStart);
    setAppliedCustomEnd(customEnd);
  }

  async function handleExportCsv(targetType?: ClinicReportCsvType) {
    const reportType = targetType ?? activeReport;
    setExporting(true);
    try {
      const url = clinicApi.getReportCsvUrl(reportType, queryParams);
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        throw new Error('Failed to export CSV.');
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `digiq-clinic-${reportType}-report.csv`;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch {
      setError('Unable to download CSV export right now. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  const activeFiltersMeta =
    activeReport === 'opd'
      ? opdData?.filters
      : activeReport === 'wait-time'
        ? waitData?.filters
        : activeReport === 'doctors'
          ? doctorData?.filters
          : activeReport === 'branches'
            ? branchData?.filters
            : patientData?.filters;

  return (
    <div className="space-y-6" data-testid="clinic-reports-workspace">
      {/* Shared Filter Bar */}
      <div className="rounded-2xl border border-[#DCE6F7] bg-white/95 p-4 shadow-xs backdrop-blur-sm sm:p-5">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Date range presets">
              {DATE_PRESETS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setPreset(item.value)}
                  data-testid={`preset-${item.value}`}
                  className={cn(
                    'rounded-xl px-3 py-1.5 text-xs font-semibold transition-all',
                    preset === item.value
                      ? 'bg-gradient-to-r from-[#172C83] to-[#087DE5] text-white shadow-xs'
                      : 'border border-[#DCE6F7] bg-[#F8FAFE] text-[#4A5975] hover:bg-[#EAF3FF] hover:text-[#172C83]',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeFiltersMeta && (
                <span
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-2.5 py-1.5 text-[11px] font-semibold text-[#4A5975]"
                  data-testid="reports-active-range"
                >
                  <Calendar className="h-3.5 w-3.5 text-[#315CEB]" />
                  {activeFiltersMeta.startDate} to {activeFiltersMeta.endDate}
                </span>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadActiveReport()}
                disabled={loading}
                className="h-8 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                data-testid="button-refresh-reports"
              >
                <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', loading && 'animate-spin')} />
                Refresh
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void handleExportCsv()}
                disabled={exporting || loading}
                className="h-8 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white shadow-xs hover:opacity-95"
                data-testid="button-export-report-csv"
              >
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {exporting ? 'Exporting...' : 'Export CSV'}
              </Button>
            </div>
          </div>

          {/* Custom range + dimension filters */}
          <div className="flex flex-wrap items-end gap-3 border-t border-[#E6ECF7] pt-3">
            {preset === 'custom' && (
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#5A6C86]">
                    Start Date
                  </label>
                  <Input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="h-9 w-[148px] rounded-xl border-[#DCE6F7] text-xs"
                    data-testid="input-report-start-date"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#5A6C86]">
                    End Date
                  </label>
                  <Input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="h-9 w-[148px] rounded-xl border-[#DCE6F7] text-xs"
                    data-testid="input-report-end-date"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleApplyCustomRange}
                  className="h-9 rounded-xl border-[#315CEB] bg-[#EAF3FF] text-xs font-semibold text-[#172C83] hover:bg-[#DCE9FF]"
                  data-testid="button-apply-custom-range"
                >
                  Apply Range
                </Button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#5A6C86]">
                <Filter className="h-3.5 w-3.5 text-[#315CEB]" />
                <span>Filters:</span>
              </div>

              {isBranchSession && me.branch ? (
                <div
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] px-3 text-xs font-semibold text-[#172C83]"
                  data-testid="locked-branch-scope-badge"
                >
                  <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                  {me.branch.branchName} (Branch Scoped)
                </div>
              ) : canCompareBranches ? (
                <Select value={selectedBranchId} onValueChange={setSelectedBranchId}>
                  <SelectTrigger
                    className="h-9 w-[190px] rounded-xl border-[#DCE6F7] bg-white text-xs font-medium"
                    data-testid="select-report-branch"
                  >
                    <SelectValue placeholder="All Branches" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Branches ({branches.length})</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}

              <Select value={selectedDoctorId} onValueChange={setSelectedDoctorId}>
                <SelectTrigger
                  className="h-9 w-[200px] rounded-xl border-[#DCE6F7] bg-white text-xs font-medium"
                  data-testid="select-report-doctor"
                >
                  <SelectValue placeholder="All Doctors" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Doctors ({filteredDoctorOptions.length})</SelectItem>
                  {filteredDoctorOptions.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {formatDoctorName(d)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select value={selectedSource} onValueChange={setSelectedSource}>
                <SelectTrigger
                  className="h-9 w-[180px] rounded-xl border-[#DCE6F7] bg-white text-xs font-medium"
                  data-testid="select-report-source"
                >
                  <SelectValue placeholder="All Booking Sources" />
                </SelectTrigger>
                <SelectContent>
                  {BOOKING_SOURCE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <ErrorState
          message={error}
          onRetry={() => void loadActiveReport()}
        />
      )}

      {/* Report Tabs */}
      <Tabs
        value={activeReport}
        onValueChange={(v) => setActiveReport(v as ClinicReportType)}
        className="space-y-5"
      >
        <TabsList className="portal-glass-pill h-auto w-full flex-wrap justify-start gap-1.5 rounded-2xl p-1.5 sm:w-auto">
          <TabsTrigger
            value="opd"
            className="rounded-xl px-3.5 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white"
            data-testid="report-tab-opd"
          >
            <Ticket className="mr-1.5 h-3.5 w-3.5" />
            OPD Outcomes
          </TabsTrigger>
          <TabsTrigger
            value="wait-time"
            className="rounded-xl px-3.5 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white"
            data-testid="report-tab-wait-time"
          >
            <Clock className="mr-1.5 h-3.5 w-3.5" />
            Wait-Time & Pace
          </TabsTrigger>
          <TabsTrigger
            value="doctors"
            className="rounded-xl px-3.5 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white"
            data-testid="report-tab-doctors"
          >
            <Stethoscope className="mr-1.5 h-3.5 w-3.5" />
            Doctor Performance
          </TabsTrigger>
          {canCompareBranches && (
            <TabsTrigger
              value="branches"
              className="rounded-xl px-3.5 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white"
              data-testid="report-tab-branches"
            >
              <Network className="mr-1.5 h-3.5 w-3.5" />
              Branch Comparison
            </TabsTrigger>
          )}
          <TabsTrigger
            value="patients"
            className="rounded-xl px-3.5 py-2 text-xs font-bold text-[#4A5975] data-[state=active]:bg-gradient-to-r data-[state=active]:from-[#172C83] data-[state=active]:to-[#087DE5] data-[state=active]:text-white"
            data-testid="report-tab-patients"
          >
            <Users className="mr-1.5 h-3.5 w-3.5" />
            Patient Insights
          </TabsTrigger>
        </TabsList>

        {/* 1. OPD TOKEN & OUTCOME REPORT */}
        <TabsContent value="opd" className="space-y-6">
          <OpdReportSection
            data={opdData}
            loading={loading}
            exporting={exporting}
            showBranchColumn={canCompareBranches}
            onExportRoomsCsv={() => void handleExportCsv('rooms')}
          />
        </TabsContent>

        {/* 2. WAIT-TIME & CONSULTATION PACE */}
        <TabsContent value="wait-time" className="space-y-6">
          <WaitTimeReportSection data={waitData} loading={loading} />
        </TabsContent>

        {/* 3. DOCTOR PERFORMANCE & SLOT UTILIZATION */}
        <TabsContent value="doctors" className="space-y-6">
          <DoctorPerformanceSection data={doctorData} loading={loading} />
        </TabsContent>

        {/* 4. BRANCH COMPARISON (GROUP CLINICS ONLY) */}
        {canCompareBranches && (
          <TabsContent value="branches" className="space-y-6">
            <BranchComparisonSection data={branchData} loading={loading} />
          </TabsContent>
        )}

        {/* 5. PATIENT INSIGHTS */}
        <TabsContent value="patients" className="space-y-6">
          <PatientInsightsSection data={patientData} loading={loading} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 1: OPD Token & Outcome Report
// ---------------------------------------------------------------------------

function OpdReportSection({
  data,
  loading,
  exporting,
  showBranchColumn,
  onExportRoomsCsv,
}: {
  data: ClinicOpdReportResponse | null;
  loading: boolean;
  exporting: boolean;
  showBranchColumn: boolean;
  onExportRoomsCsv: () => void;
}) {
  const s = data?.summary;
  const hasTrendData = (data?.dailyTrend || []).some((d) => d.total > 0);
  const hasSourceData = (data?.bookingSourceMix || []).some((m) => m.count > 0);
  const roomRows = data?.roomUtilization || [];

  return (
    <div className="space-y-6" data-testid="report-section-opd">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Total Tokens"
          value={loading && !s ? '—' : (s?.totalTokens ?? 0).toLocaleString()}
          hint={s ? `${s.booked + s.checkedIn + s.inConsultation} currently active` : undefined}
          icon={<Ticket className="h-4 w-4" />}
          accent={ACCENT_PRIMARY}
          testId="stat-opd-total-tokens"
        />
        <StatCard
          label="Completed"
          value={loading && !s ? '—' : (s?.completed ?? 0).toLocaleString()}
          hint={s ? `${s.completionRatePct}% completion rate` : undefined}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent={ACCENT_SUCCESS}
          testId="stat-opd-completed"
        />
        <StatCard
          label="Cancelled"
          value={loading && !s ? '—' : (s?.cancelled ?? 0).toLocaleString()}
          hint={s ? `${s.cancellationRatePct}% of tokens` : undefined}
          icon={<XCircle className="h-4 w-4" />}
          accent={ACCENT_DANGER}
          testId="stat-opd-cancelled"
        />
        <StatCard
          label="No-Show / Missed"
          value={loading && !s ? '—' : `${s?.noShow ?? 0} / ${s?.missed ?? 0}`}
          hint={s ? `${s.noShowRatePct}% no-show rate` : undefined}
          icon={<AlertTriangle className="h-4 w-4" />}
          accent={ACCENT_WARN}
          testId="stat-opd-noshow-missed"
        />
        <StatCard
          label="Overbooked"
          value={loading && !s ? '—' : (s?.overbooked ?? 0).toLocaleString()}
          hint={s ? `${s.lateArrivals} late arrivals` : undefined}
          icon={<Activity className="h-4 w-4" />}
          accent={ACCENT_TEAL}
          testId="stat-opd-overbooked"
        />
      </div>

      {/* Daily Outcome Trend */}
      <Panel
        title="Daily OPD Token Outcomes"
        subtitle="Completed, active, cancelled, no-show, and missed tokens across the selected date range."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[280px] w-full rounded-xl" />
          ) : !hasTrendData ? (
            <EmptyState
              icon={<TrendingUp className="h-5 w-5" />}
              title="No OPD tokens in this period"
              description="Try widening the date range or clearing filters to view daily token outcomes."
            />
          ) : (
            <ChartContainer config={OPD_TREND_CONFIG} className="h-[280px] w-full">
              <BarChart
                data={data?.dailyTrend || []}
                margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
              >
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  fontSize={11}
                />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar dataKey="completed" stackId="a" fill="var(--color-completed)" maxBarSize={32} />
                <Bar dataKey="active" stackId="a" fill="var(--color-active)" maxBarSize={32} />
                <Bar dataKey="cancelled" stackId="a" fill="var(--color-cancelled)" maxBarSize={32} />
                <Bar dataKey="noShow" stackId="a" fill="var(--color-noShow)" maxBarSize={32} />
                <Bar
                  dataKey="missed"
                  stackId="a"
                  fill="var(--color-missed)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={32}
                />
              </BarChart>
            </ChartContainer>
          )}
        </div>
      </Panel>

      {/* Booking Source Mix + Top Cancellation Reasons */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Booking Source Mix"
          subtitle="Share of tokens across QR self-service, portal, walk-in, and phone bookings."
          actions={
            s && (
              <span className="rounded-lg bg-[#EAF0FE] px-2.5 py-1 text-[11px] font-semibold text-[#172C83]">
                {s.qrOnlineCount} Digital · {s.deskManualCount} Desk
              </span>
            )
          }
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : !hasSourceData ? (
              <EmptyState
                icon={<BarChart3 className="h-5 w-5" />}
                title="No booking channel data"
                description="Bookings in the selected period will appear here split by source."
              />
            ) : (
              <div className="space-y-4">
                <ChartContainer config={SOURCE_MIX_CONFIG} className="h-[210px] w-full">
                  <BarChart
                    data={data?.bookingSourceMix || []}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 12, bottom: 4 }}
                  >
                    <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                    <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                    <YAxis
                      type="category"
                      dataKey="label"
                      width={90}
                      tickLine={false}
                      axisLine={false}
                      fontSize={11}
                    />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <Bar dataKey="count" radius={[0, 6, 6, 0]} maxBarSize={24}>
                      {(data?.bookingSourceMix || []).map((entry, idx) => (
                        <Cell key={entry.source} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ChartContainer>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {(data?.bookingSourceMix || []).map((item) => (
                    <div
                      key={item.source}
                      className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2"
                    >
                      <div className="text-[11px] font-medium text-[#5A6C86]">{item.label}</div>
                      <div className="mt-0.5 text-sm font-bold text-[#172B4D]">
                        {item.count}{' '}
                        <span className="text-[11px] font-semibold text-[#315CEB]">
                          ({item.percentage}%)
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Panel>

        <Panel
          title="Top Cancellation Reasons"
          subtitle="Most frequently recorded reasons for cancelled OPD tokens."
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : (data?.topCancellationReasons || []).length === 0 ? (
              <EmptyState
                icon={<CheckCircle2 className="h-5 w-5" />}
                title="No cancelled tokens in this period"
                description="Cancellation reasons will appear here whenever booked tokens are cancelled."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E6ECF7]">
                      <th className={th}>Reason</th>
                      <th className={cn(th, 'text-right')}>Cancelled</th>
                      <th className={cn(th, 'text-right')}>Share</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {(data?.topCancellationReasons || []).map((row) => (
                      <tr key={row.reason}>
                        <td className={cn(td, 'font-medium text-[#172B4D]')}>{row.reason}</td>
                        <td className={cn(td, 'text-right font-bold text-[#172B4D]')}>{row.count}</td>
                        <td className={cn(td, 'text-right text-[#5A6C86]')}>{row.percentage}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Panel>
      </div>

      {/* OPD Room Utilization Breakdown */}
      <Panel
        title="OPD Room Utilization Breakdown"
        subtitle="Patient throughput, effective slot capacity, and utilization per consultation room."
        actions={
          <div className="flex items-center gap-2">
            {roomRows.length > 0 && (
              <span className="rounded-lg bg-[#EAF0FE] px-2.5 py-1 text-[11px] font-semibold text-[#172C83]">
                {roomRows.length} {roomRows.length === 1 ? 'room' : 'rooms'}
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onExportRoomsCsv}
              disabled={exporting || loading || roomRows.length === 0}
              className="h-7 rounded-lg border-[#DCE6F7] bg-white px-2.5 text-[11px] font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
              data-testid="button-export-rooms-csv"
            >
              <Download className="mr-1 h-3 w-3" />
              Export Rooms CSV
            </Button>
          </div>
        }
      >
        <div className="p-5" data-testid="opd-room-utilization-panel">
          {loading && !data ? (
            <Skeleton className="h-[200px] w-full rounded-xl" />
          ) : roomRows.length === 0 ? (
            <EmptyState
              icon={<DoorOpen className="h-5 w-5" />}
              title="No OPD room activity in this period"
              description="Assign OPD rooms to doctor slots under OPD Rooms & Doctors to track per-room patient throughput and utilization."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs" data-testid="table-opd-room-utilization">
                <thead>
                  <tr className="border-b border-[#E6ECF7]">
                    <th className={th}>OPD Room</th>
                    {showBranchColumn && <th className={th}>Branch</th>}
                    <th className={cn(th, 'text-right')}>Doctors</th>
                    <th className={cn(th, 'text-right')}>Effective / Sched. Cap.</th>
                    <th className={cn(th, 'text-right')}>Booked</th>
                    <th className={cn(th, 'text-right')}>Completed</th>
                    <th className={cn(th, 'text-right')}>Completion</th>
                    <th className={cn(th, 'text-right')}>Utilization</th>
                    <th className={cn(th, 'text-right')}>Avg Wait</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {roomRows.map((row) => (
                    <tr key={row.roomKey} data-testid={`room-utilization-row-${row.roomKey}`}>
                      <td className={td}>
                        <div className="flex items-center gap-1.5">
                          <DoorOpen className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                          <span className="font-semibold text-[#172B4D]">{row.roomName}</span>
                          {row.roomCode && (
                            <span className="rounded-md bg-[#EAF0FE] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                              {row.roomCode}
                            </span>
                          )}
                          {row.isUnassigned && (
                            <span className="rounded-md bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold text-[#64748B]">
                              No room assigned
                            </span>
                          )}
                        </div>
                        {row.floorOrWing && (
                          <div className="mt-0.5 pl-5 text-[11px] text-[#718096]">
                            {row.floorOrWing}
                          </div>
                        )}
                      </td>
                      {showBranchColumn && (
                        <td className={cn(td, 'text-[#5A6C86]')}>{row.branchName || '—'}</td>
                      )}
                      <td className={cn(td, 'text-right text-[#5A6C86]')}>{row.doctorCount}</td>
                      <td className={cn(td, 'text-right')}>
                        <span className="font-semibold text-[#172B4D]">
                          {row.effectiveCapacity}
                        </span>
                        <span className="text-[#718096]"> / {row.scheduledCapacity}</span>
                      </td>
                      <td className={cn(td, 'text-right font-semibold text-[#172B4D]')}>
                        {row.bookedTokens}
                      </td>
                      <td className={cn(td, 'text-right font-semibold text-emerald-700')}>
                        {row.completedTokens}
                      </td>
                      <td className={cn(td, 'text-right text-[#5A6C86]')}>
                        {row.completionRatePct}%
                      </td>
                      <td className={cn(td, 'text-right')}>
                        <StatusPill
                          tone={
                            row.utilizationPct >= 75
                              ? 'success'
                              : row.utilizationPct >= 40
                                ? 'info'
                                : 'expired'
                          }
                          dot={false}
                        >
                          {row.utilizationPct}%
                        </StatusPill>
                      </td>
                      <td className={cn(td, 'text-right text-[#5A6C86]')}>
                        {formatMins(row.avgWaitMinutes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 2: Wait-Time & Consultation Pace
// ---------------------------------------------------------------------------

function WaitTimeReportSection({
  data,
  loading,
}: {
  data: ClinicWaitTimeReportResponse | null;
  loading: boolean;
}) {
  const s = data?.summary;
  const hasPeakHours = (data?.peakHours || []).length > 0;
  const hasBusiestDays = (data?.busiestDays || []).some((d) => d.tokenCount > 0);
  const doctorChartRows = (data?.byDoctor || []).filter(
    (d) => d.avgActualConsultMinutes !== null || d.totalTokens > 0,
  );

  return (
    <div className="space-y-6" data-testid="report-section-wait-time">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Avg Wait Time"
          value={loading && !s ? '—' : formatMins(s?.avgWaitMinutes)}
          hint={
            s?.waitSamplesCount
              ? `Median ${formatMins(s.medianWaitMinutes)} · ${s.waitSamplesCount} samples`
              : 'Measured from check-in to consult'
          }
          icon={<Clock className="h-4 w-4" />}
          accent={ACCENT_PRIMARY}
          testId="stat-wait-avg"
        />
        <StatCard
          label="Actual vs Configured Pace"
          value={
            loading && !s
              ? '—'
              : `${formatMins(s?.avgActualConsultMinutes)} / ${formatMins(s?.avgConfiguredConsultMinutes)}`
          }
          hint={
            s?.paceVarianceMinutes !== null && s?.paceVarianceMinutes !== undefined
              ? `${s.paceVarianceMinutes > 0 ? '+' : ''}${s.paceVarianceMinutes} min variance`
              : 'Based on completed consultations'
          }
          icon={<Activity className="h-4 w-4" />}
          accent={
            s?.paceVarianceMinutes !== null &&
            s?.paceVarianceMinutes !== undefined &&
            s.paceVarianceMinutes > 5
              ? ACCENT_WARN
              : ACCENT_TEAL
          }
          testId="stat-wait-pace"
        />
        <StatCard
          label="Peak OPD Hour"
          value={loading && !s ? '—' : s?.peakHourLabel || '—'}
          hint="Highest token volume hour"
          icon={<TrendingUp className="h-4 w-4" />}
          accent={ACCENT_INFO}
          testId="stat-wait-peak-hour"
        />
        <StatCard
          label="Busiest Day"
          value={loading && !s ? '—' : s?.busiestDay || '—'}
          hint="Highest volume day of week"
          icon={<Calendar className="h-4 w-4" />}
          accent={ACCENT_SUCCESS}
          testId="stat-wait-busiest-day"
        />
      </div>

      {/* Peak Hours & Busiest Days */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Peak OPD Hours"
          subtitle="Token volume distributed by scheduled consultation hour."
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : !hasPeakHours ? (
              <EmptyState
                icon={<Clock className="h-5 w-5" />}
                title="No hourly traffic data"
                description="Hourly demand appears here as tokens are booked in the selected range."
              />
            ) : (
              <ChartContainer config={PEAK_HOURS_CONFIG} className="h-[240px] w-full">
                <BarChart
                  data={data?.peakHours || []}
                  margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar
                    dataKey="tokenCount"
                    fill="var(--color-tokenCount)"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={32}
                  />
                </BarChart>
              </ChartContainer>
            )}
          </div>
        </Panel>

        <Panel
          title="Busiest Days of Week"
          subtitle="Aggregate OPD token volume across Monday through Sunday."
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : !hasBusiestDays ? (
              <EmptyState
                icon={<Calendar className="h-5 w-5" />}
                title="No weekday volume data"
                description="Day-of-week trends will appear once tokens exist in this period."
              />
            ) : (
              <ChartContainer config={BUSIEST_DAYS_CONFIG} className="h-[240px] w-full">
                <BarChart
                  data={data?.busiestDays || []}
                  margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                  <XAxis dataKey="day" tickLine={false} axisLine={false} fontSize={11} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar
                    dataKey="tokenCount"
                    fill="var(--color-tokenCount)"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={36}
                  />
                </BarChart>
              </ChartContainer>
            )}
          </div>
        </Panel>
      </div>

      {/* Per-Doctor Wait & Consultation Pace */}
      <Panel
        title="Wait-Time & Consultation Pace by Doctor"
        subtitle="Compare actual average consultation duration against configured slot duration per doctor."
      >
        <div className="space-y-5 p-5">
          {loading && !data ? (
            <Skeleton className="h-[240px] w-full rounded-xl" />
          ) : (data?.byDoctor || []).length === 0 ? (
            <EmptyState
              icon={<Stethoscope className="h-5 w-5" />}
              title="No doctors in current filter scope"
              description="Adjust branch or doctor filters to inspect consultation pace."
            />
          ) : (
            <>
              {doctorChartRows.length > 0 && (
                <ChartContainer config={DOCTOR_PACE_CONFIG} className="h-[240px] w-full">
                  <BarChart
                    data={doctorChartRows}
                    margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                  >
                    <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                    <XAxis dataKey="doctorName" tickLine={false} axisLine={false} fontSize={11} />
                    <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <ChartLegend content={<ChartLegendContent />} />
                    <Bar
                      dataKey="avgActualConsultMinutes"
                      fill="var(--color-avgActualConsultMinutes)"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={28}
                    />
                    <Bar
                      dataKey="configuredConsultMinutes"
                      fill="var(--color-configuredConsultMinutes)"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={28}
                    />
                  </BarChart>
                </ChartContainer>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E6ECF7]">
                      <th className={th}>Doctor</th>
                      <th className={cn(th, 'text-right')}>Completed</th>
                      <th className={cn(th, 'text-right')}>Avg Wait</th>
                      <th className={cn(th, 'text-right')}>Actual Consult</th>
                      <th className={cn(th, 'text-right')}>Configured</th>
                      <th className={cn(th, 'text-right')}>Variance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {(data?.byDoctor || []).map((row) => {
                      const varianceTone: Tone =
                        row.varianceMinutes === null
                          ? 'expired'
                          : row.varianceMinutes > 5
                            ? 'warning'
                            : row.varianceMinutes < -2
                              ? 'teal'
                              : 'success';
                      return (
                        <tr key={row.doctorId}>
                          <td className={td}>
                            <div className="font-semibold text-[#172B4D]">{row.doctorName}</div>
                            <div className="text-[11px] text-[#718096]">{row.specialization}</div>
                          </td>
                          <td className={cn(td, 'text-right font-semibold')}>{row.completedTokens}</td>
                          <td className={cn(td, 'text-right')}>{formatMins(row.avgWaitMinutes)}</td>
                          <td className={cn(td, 'text-right font-semibold')}>
                            {formatMins(row.avgActualConsultMinutes)}
                          </td>
                          <td className={cn(td, 'text-right text-[#5A6C86]')}>
                            {row.configuredConsultMinutes} min
                          </td>
                          <td className={cn(td, 'text-right')}>
                            {row.varianceMinutes !== null ? (
                              <StatusPill tone={varianceTone} dot={false}>
                                {row.varianceMinutes > 0 ? '+' : ''}
                                {row.varianceMinutes} min
                              </StatusPill>
                            ) : (
                              <span className="text-[#94A3B8]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Panel>

      {/* Per-Slot Wait & Pace */}
      <Panel
        title="Wait-Time & Pace by Slot"
        subtitle="Breakdown by doctor session slot window."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[180px] w-full rounded-xl" />
          ) : (data?.bySlot || []).length === 0 ? (
            <EmptyState
              icon={<Clock className="h-5 w-5" />}
              title="No slot-level activity in this range"
              description="Once tokens are booked into slots, per-slot wait times and consultation pace will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E6ECF7]">
                    <th className={th}>Doctor</th>
                    <th className={th}>Slot</th>
                    <th className={cn(th, 'text-right')}>Tokens</th>
                    <th className={cn(th, 'text-right')}>Completed</th>
                    <th className={cn(th, 'text-right')}>Avg Wait</th>
                    <th className={cn(th, 'text-right')}>Actual vs Config</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {(data?.bySlot || []).map((row) => (
                    <tr key={`${row.doctorId}-${row.slotStartTime}-${row.slotEndTime}-${row.slotLabel}`}>
                      <td className={cn(td, 'font-semibold text-[#172B4D]')}>{row.doctorName}</td>
                      <td className={td}>
                        <div className="font-medium text-[#172B4D]">{row.slotLabel}</div>
                        <div className="text-[11px] text-[#718096]">{row.slotWindow}</div>
                      </td>
                      <td className={cn(td, 'text-right font-semibold')}>{row.totalTokens}</td>
                      <td className={cn(td, 'text-right')}>{row.completedTokens}</td>
                      <td className={cn(td, 'text-right')}>{formatMins(row.avgWaitMinutes)}</td>
                      <td className={cn(td, 'text-right')}>
                        {formatMins(row.avgActualConsultMinutes)} / {row.configuredConsultMinutes} min
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 3: Doctor Performance & Slot Utilization
// ---------------------------------------------------------------------------

function DoctorPerformanceSection({
  data,
  loading,
}: {
  data: ClinicDoctorPerformanceReportResponse | null;
  loading: boolean;
}) {
  const s = data?.summary;
  const doctors = data?.doctors || [];

  return (
    <div className="space-y-6" data-testid="report-section-doctors">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Overall Slot Utilization"
          value={loading && !s ? '—' : `${s?.overallUtilizationPct ?? 0}%`}
          hint={
            s
              ? `${s.totalBookedTokens} booked of ${s.totalEffectiveCapacity} effective spots`
              : undefined
          }
          icon={<BarChart3 className="h-4 w-4" />}
          accent={ACCENT_PRIMARY}
          testId="stat-doctors-utilization"
        />
        <StatCard
          label="Completed Tokens"
          value={loading && !s ? '—' : (s?.totalCompletedTokens ?? 0).toLocaleString()}
          hint={s ? `${s.overallCompletionRatePct}% completion rate` : undefined}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent={ACCENT_SUCCESS}
          testId="stat-doctors-completed"
        />
        <StatCard
          label="Leave / Unavailability Impact"
          value={loading && !s ? '—' : `${s?.totalLeaveDays ?? 0} days`}
          hint={
            s
              ? `${s.totalUnavailableCapacity} spots reduced from ${s.totalScheduledCapacity} scheduled`
              : undefined
          }
          icon={<CalendarOff className="h-4 w-4" />}
          accent={ACCENT_WARN}
          testId="stat-doctors-leave-impact"
        />
        <StatCard
          label="Est. Consultation Fee Value"
          value={loading && !s ? '—' : formatInr(s?.totalEstimatedFeeValue ?? 0)}
          hint="Consultation fee × completed tokens"
          icon={<IndianRupee className="h-4 w-4" />}
          accent={ACCENT_TEAL}
          testId="stat-doctors-fee-value"
        />
      </div>

      <Panel
        title="Capacity vs. Booked & Completed Tokens"
        subtitle="Per-doctor effective OPD slot capacity compared to booked and completed visits."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[260px] w-full rounded-xl" />
          ) : doctors.length === 0 ? (
            <EmptyState
              icon={<Stethoscope className="h-5 w-5" />}
              title="No doctors found in this scope"
              description="Add doctors or broaden your filters to review slot utilization and performance."
            />
          ) : (
            <ChartContainer config={DOCTOR_UTIL_CONFIG} className="h-[260px] w-full">
              <BarChart data={doctors} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                <XAxis dataKey="doctorName" tickLine={false} axisLine={false} fontSize={11} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  dataKey="effectiveCapacity"
                  fill="var(--color-effectiveCapacity)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={26}
                />
                <Bar
                  dataKey="bookedTokens"
                  fill="var(--color-bookedTokens)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={26}
                />
                <Bar
                  dataKey="completedTokens"
                  fill="var(--color-completedTokens)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={26}
                />
              </BarChart>
            </ChartContainer>
          )}
        </div>
      </Panel>

      <Panel
        title="Doctor Performance Breakdown"
        subtitle="Scheduled capacity, unavailability impact, slot utilization, and estimated fee value per doctor."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[200px] w-full rounded-xl" />
          ) : doctors.length === 0 ? (
            <EmptyState
              icon={<Stethoscope className="h-5 w-5" />}
              title="No doctor rows to display"
              description="Try changing your branch or doctor filter."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E6ECF7]">
                    <th className={th}>Doctor</th>
                    <th className={cn(th, 'text-right')}>Scheduled / Effective</th>
                    <th className={cn(th, 'text-right')}>Leave Impact</th>
                    <th className={cn(th, 'text-right')}>Booked</th>
                    <th className={cn(th, 'text-right')}>Completed</th>
                    <th className={cn(th, 'text-right')}>Utilization</th>
                    <th className={cn(th, 'text-right')}>Fee</th>
                    <th className={cn(th, 'text-right')}>Est. Fee Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {doctors.map((row) => (
                    <tr key={row.doctorId}>
                      <td className={td}>
                        <div className="font-semibold text-[#172B4D]">{row.doctorName}</div>
                        <div className="text-[11px] text-[#718096]">{row.specialization}</div>
                        {row.opdRooms && row.opdRooms.length > 0 && (
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium text-[#315CEB]">
                            <DoorOpen className="h-2.5 w-2.5" />
                            <span>{row.opdRooms.join(', ')}</span>
                          </div>
                        )}
                      </td>
                      <td className={cn(td, 'text-right')}>
                        <span className="font-semibold text-[#172B4D]">{row.effectiveCapacity}</span>
                        <span className="text-[#718096]"> / {row.scheduledCapacity}</span>
                      </td>
                      <td className={cn(td, 'text-right')}>
                        {row.leaveDays > 0 || row.unavailableCapacity > 0 ? (
                          <StatusPill tone="warning" dot={false}>
                            {row.leaveDays}d (−{row.unavailableCapacity})
                          </StatusPill>
                        ) : (
                          <span className="text-[#94A3B8]">None</span>
                        )}
                      </td>
                      <td className={cn(td, 'text-right font-semibold')}>{row.bookedTokens}</td>
                      <td className={cn(td, 'text-right font-semibold text-emerald-700')}>
                        {row.completedTokens}
                      </td>
                      <td className={cn(td, 'text-right')}>
                        <StatusPill
                          tone={
                            row.utilizationPct >= 75
                              ? 'success'
                              : row.utilizationPct >= 40
                                ? 'info'
                                : 'expired'
                          }
                          dot={false}
                        >
                          {row.utilizationPct}%
                        </StatusPill>
                      </td>
                      <td className={cn(td, 'text-right text-[#5A6C86]')}>
                        {row.consultationFee !== null ? formatInr(row.consultationFee) : '—'}
                      </td>
                      <td className={cn(td, 'text-right font-bold text-[#172C83]')}>
                        {formatInr(row.estimatedFeeValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 4: Branch Comparison (Group Clinics Only)
// ---------------------------------------------------------------------------

function BranchComparisonSection({
  data,
  loading,
}: {
  data: ClinicBranchComparisonReportResponse | null;
  loading: boolean;
}) {
  const s = data?.summary;
  const rows = data?.branches || [];

  return (
    <div className="space-y-6" data-testid="report-section-branches">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Branches Compared"
          value={loading && !s ? '—' : (s?.branchCount ?? 0).toString()}
          hint={s ? `${s.totalTokens} total tokens across branches` : undefined}
          icon={<Network className="h-4 w-4" />}
          accent={ACCENT_PRIMARY}
          testId="stat-branches-count"
        />
        <StatCard
          label="Highest Volume"
          value={loading && !s ? '—' : s?.topVolumeBranch || '—'}
          hint="Most tokens booked in range"
          icon={<TrendingUp className="h-4 w-4" />}
          accent={ACCENT_INFO}
          testId="stat-branches-top-volume"
        />
        <StatCard
          label="Top Utilization"
          value={loading && !s ? '—' : s?.highestUtilizationBranch || '—'}
          hint="Highest slot capacity utilization"
          icon={<BarChart3 className="h-4 w-4" />}
          accent={ACCENT_SUCCESS}
          testId="stat-branches-top-utilization"
        />
        <StatCard
          label="Lowest Avg Wait"
          value={loading && !s ? '—' : s?.lowestWaitBranch || '—'}
          hint="Fastest patient turnaround"
          icon={<Clock className="h-4 w-4" />}
          accent={ACCENT_TEAL}
          testId="stat-branches-lowest-wait"
        />
      </div>

      <Panel
        title="Branch Token Volume Comparison"
        subtitle="Total booked tokens vs. completed tokens side by side across your clinic group."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[260px] w-full rounded-xl" />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<Building2 className="h-5 w-5" />}
              title="No branches available to compare"
              description="Add branches under Clinics & Logins to compare branch performance."
            />
          ) : (
            <ChartContainer config={BRANCH_COMPARISON_CONFIG} className="h-[260px] w-full">
              <BarChart data={rows} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                <XAxis dataKey="branchName" tickLine={false} axisLine={false} fontSize={11} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent />} />
                <Bar
                  dataKey="totalTokens"
                  fill="var(--color-totalTokens)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={32}
                />
                <Bar
                  dataKey="completedTokens"
                  fill="var(--color-completedTokens)"
                  radius={[5, 5, 0, 0]}
                  maxBarSize={32}
                />
              </BarChart>
            </ChartContainer>
          )}
        </div>
      </Panel>

      <Panel
        title="Side-by-Side Branch Performance"
        subtitle="Compare token volume, slot utilization, average wait time, completion rate, and estimated fee value."
      >
        <div className="p-5">
          {loading && !data ? (
            <Skeleton className="h-[200px] w-full rounded-xl" />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={<Network className="h-5 w-5" />}
              title="No branch metrics to display"
              description="Try clearing the branch filter to compare all branches."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E6ECF7]">
                    <th className={th}>Branch</th>
                    <th className={cn(th, 'text-right')}>Doctors</th>
                    <th className={cn(th, 'text-right')}>Tokens</th>
                    <th className={cn(th, 'text-right')}>Effective Cap.</th>
                    <th className={cn(th, 'text-right')}>Slot Utilization</th>
                    <th className={cn(th, 'text-right')}>Completion Rate</th>
                    <th className={cn(th, 'text-right')}>Avg Wait</th>
                    <th className={cn(th, 'text-right')}>Est. Fee Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {rows.map((row) => (
                    <tr key={row.branchId}>
                      <td className={td}>
                        <div className="font-semibold text-[#172B4D]">
                          {row.branchName}
                          {row.isPrimary && (
                            <span className="ml-1.5 rounded-md bg-[#EAF0FE] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                              Primary
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#718096]">{row.city || '—'}</div>
                      </td>
                      <td className={cn(td, 'text-right')}>{row.doctorCount}</td>
                      <td className={cn(td, 'text-right font-bold text-[#172B4D]')}>
                        {row.totalTokens}
                      </td>
                      <td className={cn(td, 'text-right text-[#5A6C86]')}>
                        {row.effectiveCapacity}
                      </td>
                      <td className={cn(td, 'text-right')}>
                        <StatusPill
                          tone={row.slotUtilizationPct >= 60 ? 'success' : 'info'}
                          dot={false}
                        >
                          {row.slotUtilizationPct}%
                        </StatusPill>
                      </td>
                      <td className={cn(td, 'text-right font-semibold text-emerald-700')}>
                        {row.completionRatePct}%
                      </td>
                      <td className={cn(td, 'text-right')}>{formatMins(row.avgWaitMinutes)}</td>
                      <td className={cn(td, 'text-right font-bold text-[#172C83]')}>
                        {formatInr(row.estimatedFeeValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section 5: Patient Insights
// ---------------------------------------------------------------------------

function PatientInsightsSection({
  data,
  loading,
}: {
  data: ClinicPatientInsightsReportResponse | null;
  loading: boolean;
}) {
  const s = data?.summary;
  const hasPatients = (s?.uniquePatients ?? 0) > 0;

  return (
    <div className="space-y-6" data-testid="report-section-patients">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Unique Patients"
          value={loading && !s ? '—' : (s?.uniquePatients ?? 0).toLocaleString()}
          hint={s ? `${s.avgVisitsPerPatient} avg visits / patient` : undefined}
          icon={<Users className="h-4 w-4" />}
          accent={ACCENT_PRIMARY}
          testId="stat-patients-unique"
        />
        <StatCard
          label="New Patients"
          value={loading && !s ? '—' : (s?.newPatients ?? 0).toLocaleString()}
          hint="First visit in selected period"
          icon={<UserCheck className="h-4 w-4" />}
          accent={ACCENT_TEAL}
          testId="stat-patients-new"
        />
        <StatCard
          label="Repeat Patients"
          value={loading && !s ? '—' : (s?.repeatPatients ?? 0).toLocaleString()}
          hint={s ? `${s.repeatRatePct}% repeat patient share` : undefined}
          icon={<RefreshCw className="h-4 w-4" />}
          accent={ACCENT_SUCCESS}
          testId="stat-patients-repeat"
        />
        <StatCard
          label="Digital Channel Share"
          value={loading && !s ? '—' : `${s?.digitalSharePct ?? 0}%`}
          hint="QR & portal self-service bookings"
          icon={<TrendingUp className="h-4 w-4" />}
          accent={ACCENT_INFO}
          testId="stat-patients-digital-share"
        />
      </div>

      {/* New vs Repeat + Booking Channel Adoption */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="New vs. Repeat Patients"
          subtitle="Patients visiting for the first time vs. returning or multi-visit patients."
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : !hasPatients ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No patient visits in this period"
                description="Patient mix will populate as bookings are recorded in the date range."
              />
            ) : (
              <div className="grid items-center gap-4 sm:grid-cols-2">
                <ChartContainer
                  config={{
                    'New Patients': { label: 'New Patients', color: '#315CEB' },
                    'Repeat Patients': { label: 'Repeat Patients', color: '#10B981' },
                  }}
                  className="mx-auto h-[210px] w-full max-w-[220px]"
                >
                  <PieChart>
                    <ChartTooltip content={<ChartTooltipContent />} />
                    <Pie
                      data={data?.patientMix || []}
                      dataKey="count"
                      nameKey="segment"
                      innerRadius={52}
                      outerRadius={82}
                      paddingAngle={3}
                    >
                      {(data?.patientMix || []).map((entry, i) => (
                        <Cell
                          key={entry.segment}
                          fill={i === 0 ? '#315CEB' : '#10B981'}
                        />
                      ))}
                    </Pie>
                  </PieChart>
                </ChartContainer>

                <div className="space-y-3">
                  {(data?.patientMix || []).map((seg, i) => (
                    <div
                      key={seg.segment}
                      className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-2 text-xs font-semibold text-[#172B4D]">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: i === 0 ? '#315CEB' : '#10B981' }}
                          />
                          {seg.segment}
                        </span>
                        <span className="text-xs font-bold text-[#172C83]">{seg.percentage}%</span>
                      </div>
                      <div className="mt-1 text-lg font-extrabold text-[#172B4D]">{seg.count}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Panel>

        <Panel
          title="Booking Channel Adoption"
          subtitle="Tokens and unique patients by booking channel."
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : !hasPatients ? (
              <EmptyState
                icon={<BarChart3 className="h-5 w-5" />}
                title="No channel adoption data"
                description="Channel breakdown appears here once tokens exist in the selected range."
              />
            ) : (
              <ChartContainer config={CHANNEL_ADOPTION_CONFIG} className="h-[230px] w-full">
                <BarChart
                  data={data?.channelAdoption || []}
                  margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  <Bar
                    dataKey="tokens"
                    fill="var(--color-tokens)"
                    radius={[5, 5, 0, 0]}
                    maxBarSize={28}
                  />
                  <Bar
                    dataKey="uniquePatients"
                    fill="var(--color-uniquePatients)"
                    radius={[5, 5, 0, 0]}
                    maxBarSize={28}
                  />
                </BarChart>
              </ChartContainer>
            )}
          </div>
        </Panel>
      </div>

      {/* Age & Gender Breakdown */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="Age Group Breakdown"
          subtitle="Distribution of unique patients where age is captured."
          actions={
            s && (
              <span className="rounded-lg bg-[#F4F7FC] px-2.5 py-1 text-[11px] font-semibold text-[#4A5975]">
                {s.ageCaptureRatePct}% captured
              </span>
            )
          }
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[220px] w-full rounded-xl" />
            ) : !hasPatients ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No age demographics available"
                description="Age distribution appears here when patient bookings are recorded."
              />
            ) : (
              <ChartContainer config={AGE_BREAKDOWN_CONFIG} className="h-[220px] w-full">
                <BarChart
                  data={data?.ageBreakdown || []}
                  margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                  <XAxis dataKey="bucket" tickLine={false} axisLine={false} fontSize={11} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="count" radius={[6, 6, 0, 0]} maxBarSize={36}>
                    {(data?.ageBreakdown || []).map((entry) => (
                      <Cell
                        key={entry.bucket}
                        fill={entry.bucket === 'Not captured' ? '#CBD5E1' : '#315CEB'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ChartContainer>
            )}
          </div>
        </Panel>

        <Panel
          title="Gender Breakdown"
          subtitle="Unique patient breakdown by recorded gender."
          actions={
            s && (
              <span className="rounded-lg bg-[#F4F7FC] px-2.5 py-1 text-[11px] font-semibold text-[#4A5975]">
                {s.genderCaptureRatePct}% captured
              </span>
            )
          }
        >
          <div className="p-5">
            {loading && !data ? (
              <Skeleton className="h-[220px] w-full rounded-xl" />
            ) : !hasPatients ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No gender demographics available"
                description="Gender distribution appears here when patient bookings are recorded."
              />
            ) : (
              <div className="space-y-3">
                {(data?.genderBreakdown || []).map((row, idx) => (
                  <div key={row.gender} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#172B4D]">{row.gender}</span>
                      <span className="text-[#5A6C86]">
                        <strong className="text-[#172B4D]">{row.count}</strong> ({row.percentage}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#EEF2FA]">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(100, row.percentage)}%`,
                          backgroundColor:
                            row.gender === 'Not captured'
                              ? '#CBD5E1'
                              : PIE_COLORS[idx % PIE_COLORS.length],
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}
