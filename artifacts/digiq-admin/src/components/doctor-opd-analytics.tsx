import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Filter,
  Loader2,
  Moon,
  Repeat,
  Sun,
  Sunset,
  TrendingUp,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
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
import {
  DoctorApiError,
  doctorPortalApi,
  type DoctorAnalyticsGranularity,
  type DoctorAnalyticsPreset,
  type DoctorClinicOverview,
  type DoctorOpdSummaryResponse,
} from '@/lib/doctor-api';

interface DoctorOpdAnalyticsProps {
  clinics: DoctorClinicOverview[];
  refreshSignal?: number;
  onUnauthorized?: () => void;
}

const PRESETS: Array<{ value: DoctorAnalyticsPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: 'Last 7 Days' },
  { value: 'last_30_days', label: 'Last 30 Days' },
  { value: 'this_month', label: 'This Month' },
  { value: 'custom', label: 'Custom Range' },
];

const GRANULARITIES: Array<{ value: DoctorAnalyticsGranularity; label: string }> = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];

const TREND_CHART_CONFIG = {
  completed: {
    label: 'Completed',
    color: '#10B981',
  },
  dropoff: {
    label: 'Cancelled / No-Show / Missed',
    color: '#F43F5E',
  },
  pending: {
    label: 'Active / Pending',
    color: '#315CEB',
  },
} satisfies ChartConfig;

const OUTCOME_CHART_CONFIG = {
  count: {
    label: 'Tokens',
    color: '#315CEB',
  },
} satisfies ChartConfig;

const OUTCOME_COLORS: Record<string, string> = {
  completed: '#10B981',
  cancelled: '#F43F5E',
  no_show: '#F97316',
  missed: '#F59E0B',
  pending: '#315CEB',
};

function isoDateDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatSlotTime(hhmm: string): string {
  const match = /^(\d{1,2}):(\d{2})/.exec((hhmm || '').trim());
  if (!match) return hhmm || '';
  const hour24 = Number(match[1]);
  const mins = match[2];
  if (Number.isNaN(hour24) || hour24 < 0 || hour24 > 23) return hhmm;
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${mins} ${period}`;
}

function formatSlotWindow(start: string, end: string, fallback: string): string {
  if (start && end) {
    return `${formatSlotTime(start)} – ${formatSlotTime(end)}`;
  }
  return fallback || '—';
}

const SESSION_PERIOD_META: Record<
  'morning' | 'afternoon' | 'evening',
  {
    label: string;
    badgeClass: string;
    Icon: typeof Sun;
  }
> = {
  morning: {
    label: 'Morning',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    Icon: Sun,
  },
  afternoon: {
    label: 'Afternoon',
    badgeClass: 'bg-sky-50 text-sky-700 border-sky-200',
    Icon: Sunset,
  },
  evening: {
    label: 'Evening',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    Icon: Moon,
  },
};

export function DoctorOpdAnalytics({
  clinics,
  refreshSignal = 0,
  onUnauthorized,
}: DoctorOpdAnalyticsProps) {
  const [preset, setPreset] = useState<DoctorAnalyticsPreset>('last_30_days');
  const [customStart, setCustomStart] = useState<string>(() => isoDateDaysAgo(29));
  const [customEnd, setCustomEnd] = useState<string>(() => isoDateDaysAgo(0));
  const [appliedCustomStart, setAppliedCustomStart] = useState<string>(() => isoDateDaysAgo(29));
  const [appliedCustomEnd, setAppliedCustomEnd] = useState<string>(() => isoDateDaysAgo(0));
  const [granularity, setGranularity] = useState<DoctorAnalyticsGranularity>('day');
  const [selectedClinicDocId, setSelectedClinicDocId] = useState<string>('all');

  const [data, setData] = useState<DoctorOpdSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    setExportError(null);
    try {
      const res = await doctorPortalApi.getOpdSummary({
        preset,
        startDate: preset === 'custom' ? appliedCustomStart : undefined,
        endDate: preset === 'custom' ? appliedCustomEnd : undefined,
        granularity,
        clinicDoctorId: selectedClinicDocId,
      });
      setData(res);
    } catch (err) {
      if (err instanceof DoctorApiError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setError(
        err instanceof DoctorApiError
          ? err.message
          : 'Unable to load OPD summary analytics.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    preset,
    appliedCustomStart,
    appliedCustomEnd,
    granularity,
    selectedClinicDocId,
    onUnauthorized,
  ]);

  useEffect(() => {
    loadSummary();
  }, [loadSummary, refreshSignal]);

  const handleSelectPreset = (nextPreset: DoctorAnalyticsPreset) => {
    setPreset(nextPreset);
    if (nextPreset === 'today' || nextPreset === 'last_7_days' || nextPreset === 'this_month') {
      setGranularity('day');
    }
  };

  const handleApplyCustomRange = () => {
    if (!customStart || !customEnd) {
      setError('Please select both start and end dates.');
      return;
    }
    if (customStart > customEnd) {
      setError('Start date must be on or before end date.');
      return;
    }
    setAppliedCustomStart(customStart);
    setAppliedCustomEnd(customEnd);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await doctorPortalApi.downloadOpdSummaryCsv({
        preset,
        startDate: preset === 'custom' ? appliedCustomStart : undefined,
        endDate: preset === 'custom' ? appliedCustomEnd : undefined,
        granularity,
        clinicDoctorId: selectedClinicDocId,
      });
    } catch (err) {
      if (err instanceof DoctorApiError && err.status === 401) {
        onUnauthorized?.();
        return;
      }
      setExportError(
        err instanceof DoctorApiError ? err.message : 'Unable to export CSV right now.',
      );
    } finally {
      setExporting(false);
    }
  };

  const summary = data?.summary;
  const trendData = useMemo(
    () =>
      (data?.trend ?? []).map((pt) => ({
        ...pt,
        dropoff: pt.cancelled + pt.noShow + pt.missed,
      })),
    [data?.trend],
  );
  const hasTrendVolume = useMemo(
    () => trendData.some((pt) => pt.totalBookings > 0),
    [trendData],
  );
  const outcomes = data?.outcomes ?? [];
  const breakdown = data?.clinicBreakdown ?? [];
  const slotBreakdown = data?.slotBreakdown ?? [];

  const periodComparison = useMemo(() => {
    const groups: Record<
      'morning' | 'afternoon' | 'evening',
      {
        period: 'morning' | 'afternoon' | 'evening';
        bookings: number;
        completed: number;
        dropoff: number;
        weightedActualSum: number;
        measuredCount: number;
        weightedConfigSum: number;
      }
    > = {
      morning: {
        period: 'morning',
        bookings: 0,
        completed: 0,
        dropoff: 0,
        weightedActualSum: 0,
        measuredCount: 0,
        weightedConfigSum: 0,
      },
      afternoon: {
        period: 'afternoon',
        bookings: 0,
        completed: 0,
        dropoff: 0,
        weightedActualSum: 0,
        measuredCount: 0,
        weightedConfigSum: 0,
      },
      evening: {
        period: 'evening',
        bookings: 0,
        completed: 0,
        dropoff: 0,
        weightedActualSum: 0,
        measuredCount: 0,
        weightedConfigSum: 0,
      },
    };
    for (const row of slotBreakdown) {
      const g = groups[row.sessionPeriod];
      if (!g) continue;
      g.bookings += row.totalBookings;
      g.completed += row.completed;
      g.dropoff += row.dropoffCount;
      g.weightedConfigSum += row.configuredSlotMinutes * row.totalBookings;
      if (row.avgActualConsultationMinutes != null && row.measuredConsultations > 0) {
        g.weightedActualSum += row.avgActualConsultationMinutes * row.measuredConsultations;
        g.measuredCount += row.measuredConsultations;
      }
    }
    return (['morning', 'afternoon', 'evening'] as const)
      .map((p) => groups[p])
      .filter((g) => g.bookings > 0)
      .map((g) => ({
        period: g.period,
        bookings: g.bookings,
        completionRatePct: Math.round((g.completed / g.bookings) * 1000) / 10,
        dropoffRatePct: Math.round((g.dropoff / g.bookings) * 1000) / 10,
        configuredAvg: Math.round((g.weightedConfigSum / g.bookings) * 10) / 10,
        actualAvg:
          g.measuredCount > 0
            ? Math.round((g.weightedActualSum / g.measuredCount) * 10) / 10
            : null,
      }));
  }, [slotBreakdown]);

  const clinicOptions = data?.clinics?.length
    ? data.clinics
    : clinics.map((c) => ({
        clinicDoctorId: c.clinicDoctorId,
        clinicId: c.clinicId,
        clinicName: c.clinicName,
        clinicCity: c.clinicCity,
      }));

  const paceHint = useMemo(() => {
    if (!summary) return 'Actual vs. configured slot time';
    const base = `Slot target ${summary.configuredSlotMinutes} min`;
    if (summary.avgActualConsultationMinutes === null || summary.paceDeltaMinutes === null) {
      return `${base} · No timed consultations yet`;
    }
    if (summary.paceDeltaMinutes === 0) {
      return `${base} · On target (${summary.measuredConsultationCount} timed)`;
    }
    const direction = summary.paceDeltaMinutes > 0 ? 'slower' : 'faster';
    return `${base} · ${Math.abs(summary.paceDeltaMinutes)} min ${direction} (${summary.measuredConsultationCount} timed)`;
  }, [summary]);

  const newPct = summary && summary.uniquePatients > 0
    ? Math.round((summary.newPatients / summary.uniquePatients) * 100)
    : 0;
  const repeatPct = summary && summary.uniquePatients > 0
    ? Math.round((summary.repeatPatients / summary.uniquePatients) * 100)
    : 0;

  return (
    <div className="space-y-6" data-testid="doctor-opd-analytics">
      {/* Header & Filter Bar */}
      <Panel>
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white shadow-sm">
                <BarChart3 className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                  My OPD Summary
                </h1>
                <p className="break-words text-xs text-[#64748B]">
                  {data
                    ? `${data.filters.startDate} to ${data.filters.endDate} · ${
                        data.filters.selectedClinicName || `All Accepted Clinics (${clinicOptions.length})`
                      }`
                    : 'Consultation volume, completion pace, outcomes, and repeat patients across your accepted clinics.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || exporting || clinicOptions.length === 0}
                onClick={handleExportCsv}
                className="h-9 w-full rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#F4F7FC] sm:w-auto"
                data-testid="button-export-opd-csv"
              >
                {exporting ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                )}
                Export CSV
              </Button>
            </div>
          </div>

          {exportError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700">
              {exportError}
            </div>
          )}

          {/* Filter Controls */}
          <div className="flex flex-col gap-3 border-t border-[#EEF2FA] pt-4 lg:flex-row lg:items-center lg:justify-between">
            {/* Date Range Presets */}
            <div className="flex flex-wrap items-center gap-1.5" data-testid="analytics-preset-bar">
              {PRESETS.map((p) => {
                const active = preset === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => handleSelectPreset(p.value)}
                    data-testid={`button-preset-${p.value}`}
                    className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                      active
                        ? 'bg-[#172C83] text-white shadow-xs'
                        : 'border border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F4F7FC] hover:text-[#172C83]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            {/* Granularity + Clinic Filter */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
              <div
                className="inline-flex self-start items-center rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-0.5"
                data-testid="analytics-granularity-toggle"
              >
                {GRANULARITIES.map((g) => {
                  const active = granularity === g.value;
                  return (
                    <button
                      key={g.value}
                      type="button"
                      onClick={() => setGranularity(g.value)}
                      data-testid={`button-granularity-${g.value}`}
                      className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition-all ${
                        active
                          ? 'bg-white text-[#172C83] shadow-xs'
                          : 'text-[#64748B] hover:text-[#172B4D]'
                      }`}
                    >
                      {g.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                <Filter className="h-3.5 w-3.5 shrink-0 text-[#718096]" />
                <Select value={selectedClinicDocId} onValueChange={setSelectedClinicDocId}>
                  <SelectTrigger
                    className="h-9 w-full min-w-0 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172B4D] sm:w-[220px]"
                    data-testid="select-analytics-clinic"
                  >
                    <SelectValue placeholder="All Linked Clinics" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      All Linked Clinics ({clinicOptions.length})
                    </SelectItem>
                    {clinicOptions.map((c) => (
                      <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                        {c.clinicName}
                        {c.clinicCity ? ` · ${c.clinicCity}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* Custom Date Range Inputs */}
          {preset === 'custom' && (
            <div
              className="grid grid-cols-1 gap-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3 sm:flex sm:flex-wrap sm:items-end"
              data-testid="analytics-custom-range"
            >
              <div className="min-w-0 space-y-1">
                <label
                  htmlFor="analytics-start-date"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#526B94]"
                >
                  Start Date
                </label>
                <Input
                  id="analytics-start-date"
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="h-9 w-full min-w-0 rounded-xl bg-white text-xs sm:w-40"
                  data-testid="input-analytics-start-date"
                />
              </div>
              <div className="min-w-0 space-y-1">
                <label
                  htmlFor="analytics-end-date"
                  className="block text-[11px] font-semibold uppercase tracking-wider text-[#526B94]"
                >
                  End Date
                </label>
                <Input
                  id="analytics-end-date"
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="h-9 w-full min-w-0 rounded-xl bg-white text-xs sm:w-40"
                  data-testid="input-analytics-end-date"
                />
              </div>
              <Button
                type="button"
                size="sm"
                onClick={handleApplyCustomRange}
                className="h-9 w-full rounded-xl bg-[#172C83] px-4 text-xs font-semibold text-white hover:bg-[#10235D] sm:w-auto"
                data-testid="button-apply-custom-range"
              >
                <Calendar className="mr-1.5 h-3.5 w-3.5" />
                Apply Range
              </Button>
            </div>
          )}
        </div>
      </Panel>

      {error ? (
        <Panel>
          <ErrorState message={error} onRetry={loadSummary} />
        </Panel>
      ) : clinicOptions.length === 0 && !loading ? (
        <Panel>
          <EmptyState
            icon={<Building2 className="h-5 w-5" />}
            title="No accepted clinics yet"
            description="Accept a clinic invitation from Clinics Overview to view your OPD summary analytics."
          />
        </Panel>
      ) : (
        <>
          {/* KPI Cards */}
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" data-testid="analytics-kpi-grid">
            <StatCard
              label="Patients Seen"
              value={summary?.completedCount ?? 0}
              hint={`${summary?.totalBookings ?? 0} total tokens · ${summary?.completionRatePct ?? 0}% completed`}
              accent="linear-gradient(135deg, #059669, #10B981)"
              icon={<CheckCircle2 className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-analytics-completed"
            />
            <StatCard
              label="Drop-off Rate"
              value={`${summary?.dropoffRatePct ?? 0}%`}
              hint={`${summary?.cancelledCount ?? 0} cancelled · ${summary?.noShowCount ?? 0} no-show · ${summary?.missedCount ?? 0} missed`}
              accent="linear-gradient(135deg, #E11D48, #F43F5E)"
              icon={<AlertTriangle className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-analytics-dropoff"
            />
            <StatCard
              label="Avg Consultation"
              value={
                summary?.avgActualConsultationMinutes != null
                  ? `${summary.avgActualConsultationMinutes}m`
                  : '—'
              }
              hint={paceHint}
              accent="linear-gradient(135deg, #172C83, #315CEB)"
              icon={<Clock className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-analytics-pace"
            />
            <StatCard
              label="Repeat Patients"
              value={summary?.repeatPatients ?? 0}
              hint={`${summary?.newPatients ?? 0} new · ${summary?.repeatRatePct ?? 0}% repeat (${summary?.uniquePatients ?? 0} unique)`}
              accent="linear-gradient(135deg, #087DE5, #12BFD0)"
              icon={<Repeat className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-analytics-repeat"
            />
          </section>

          {/* Charts Row */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Trend Chart */}
            <Panel
              className="min-w-0 lg:col-span-7"
              title={`Patients Seen by ${granularity === 'day' ? 'Day' : granularity === 'week' ? 'Week' : 'Month'}`}
              subtitle="Completed consultations vs. drop-offs and pending tokens across your selected window."
              actions={
                !loading && summary && (
                  <span className="shrink-0 rounded-lg bg-[#EAF0FE] px-2.5 py-1 text-[11px] font-semibold text-[#172C83]">
                    {summary.totalBookings} token{summary.totalBookings === 1 ? '' : 's'}
                  </span>
                )
              }
            >
              <div className="p-4 sm:p-5" data-testid="chart-opd-trend">
                {loading ? (
                  <Skeleton className="h-[260px] w-full rounded-xl" />
                ) : !hasTrendVolume ? (
                  <EmptyState
                    icon={<TrendingUp className="h-5 w-5" />}
                    title="No OPD activity in this date range"
                    description="Try expanding the date filter or switching to All Linked Clinics."
                  />
                ) : (
                  <ChartContainer config={TREND_CHART_CONFIG} className="h-[260px] w-full">
                    <BarChart
                      data={trendData}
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
                      <YAxis
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        fontSize={11}
                      />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <ChartLegend content={<ChartLegendContent />} />
                      <Bar
                        dataKey="completed"
                        stackId="opd"
                        fill="var(--color-completed)"
                        radius={[0, 0, 0, 0]}
                      />
                      <Bar
                        dataKey="dropoff"
                        stackId="opd"
                        fill="var(--color-dropoff)"
                        radius={[0, 0, 0, 0]}
                      />
                      <Bar
                        dataKey="pending"
                        stackId="opd"
                        fill="var(--color-pending)"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                )}
              </div>
            </Panel>

            {/* Outcomes & Patient Mix */}
            <Panel
              className="min-w-0 lg:col-span-5"
              title="Outcomes & Patient Mix"
              subtitle="Completion vs. cancellation/no-show/missed rates and new vs. repeat visits."
            >
              <div className="space-y-5 p-4 sm:p-5" data-testid="chart-opd-outcomes">
                {loading ? (
                  <Skeleton className="h-[260px] w-full rounded-xl" />
                ) : !summary || summary.totalBookings === 0 ? (
                  <EmptyState
                    icon={<Users className="h-5 w-5" />}
                    title="No outcome data yet"
                    description="Token outcomes and new vs. repeat breakdown will appear once consultations are booked."
                  />
                ) : (
                  <>
                    <ChartContainer config={OUTCOME_CHART_CONFIG} className="h-[170px] w-full">
                      <BarChart
                        data={outcomes}
                        layout="vertical"
                        margin={{ top: 0, right: 20, left: 10, bottom: 0 }}
                      >
                        <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                        <XAxis
                          type="number"
                          allowDecimals={false}
                          tickLine={false}
                          axisLine={false}
                          fontSize={11}
                        />
                        <YAxis
                          type="category"
                          dataKey="label"
                          width={96}
                          tickLine={false}
                          axisLine={false}
                          fontSize={11}
                        />
                        <ChartTooltip
                          content={
                            <ChartTooltipContent
                              formatter={(value, _name, item) => (
                                <div className="flex w-full items-center justify-between gap-3">
                                  <span className="text-muted-foreground">
                                    {item.payload?.label}
                                  </span>
                                  <span className="font-mono font-semibold text-foreground">
                                    {value} ({item.payload?.ratePct ?? 0}%)
                                  </span>
                                </div>
                              )}
                            />
                          }
                        />
                        <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={18}>
                          {outcomes.map((entry) => (
                            <Cell
                              key={entry.key}
                              fill={OUTCOME_COLORS[entry.key] || '#315CEB'}
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ChartContainer>

                    {/* New vs Repeat Split */}
                    <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3.5">
                      <div className="flex items-center justify-between text-xs font-semibold text-[#172B4D]">
                        <span>New vs. Repeat Patients</span>
                        <span className="font-mono text-[#526B94]">
                          {summary.uniquePatients} unique
                        </span>
                      </div>
                      <div className="mt-2.5 flex h-2.5 overflow-hidden rounded-full bg-[#E6ECF7]">
                        <div
                          className="bg-[#315CEB] transition-all"
                          style={{ width: `${newPct}%` }}
                          title={`New: ${summary.newPatients} (${newPct}%)`}
                        />
                        <div
                          className="bg-[#12BFD0] transition-all"
                          style={{ width: `${repeatPct}%` }}
                          title={`Repeat: ${summary.repeatPatients} (${repeatPct}%)`}
                        />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-[#526B94]">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#315CEB]" />
                          New: <strong className="text-[#172B4D]">{summary.newPatients}</strong> ({newPct}%)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="h-2 w-2 shrink-0 rounded-full bg-[#12BFD0]" />
                          Repeat: <strong className="text-[#172B4D]">{summary.repeatPatients}</strong> ({repeatPct}%)
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Panel>
          </div>

          {/* Slot Performance (Morning vs. Evening OPD) */}
          <Panel
            title="Slot Performance"
            subtitle="Compare morning vs. evening OPD sessions across bookings, completion, drop-offs, and actual vs. configured consultation pace."
            actions={
              !loading && (
                <span className="text-xs font-semibold text-[#64748B]">
                  {slotBreakdown.length} slot{slotBreakdown.length === 1 ? '' : 's'}
                </span>
              )
            }
          >
            {loading ? (
              <div className="space-y-3 p-5">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
              </div>
            ) : slotBreakdown.length === 0 ? (
              <EmptyState
                icon={<Clock className="h-5 w-5" />}
                title="No slot activity in this date range"
                description="Session-level metrics will appear here once OPD tokens are booked in the selected window."
              />
            ) : (
              <div className="space-y-4">
                {periodComparison.length > 1 && (
                  <div
                    className="grid gap-3 border-b border-[#EEF2FA] bg-[#F8FAFE]/60 p-4 sm:grid-cols-2 lg:grid-cols-3"
                    data-testid="slot-period-comparison"
                  >
                    {periodComparison.map((item) => {
                      const meta = SESSION_PERIOD_META[item.period];
                      const PeriodIcon = meta.Icon;
                      return (
                        <div
                          key={item.period}
                          className="rounded-xl border border-[#E6ECF7] bg-white px-3.5 py-3 shadow-2xs"
                          data-testid={`card-period-${item.period}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                            >
                              <PeriodIcon className="h-3.5 w-3.5" />
                              {meta.label} OPD
                            </span>
                            <span className="font-mono text-xs font-bold text-[#172B4D]">
                              {item.bookings} token{item.bookings === 1 ? '' : 's'}
                            </span>
                          </div>
                          <div className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
                            <div>
                              <div className="text-[#64748B]">Completed</div>
                              <div className="font-mono font-bold text-emerald-700">
                                {item.completionRatePct}%
                              </div>
                            </div>
                            <div>
                              <div className="text-[#64748B]">Drop-off</div>
                              <div className="font-mono font-bold text-rose-600">
                                {item.dropoffRatePct}%
                              </div>
                            </div>
                            <div>
                              <div className="text-[#64748B]">Pace</div>
                              <div className="font-mono font-bold text-[#172B4D]">
                                {item.actualAvg != null ? `${item.actualAvg}m` : '—'}
                                <span className="font-normal text-[#64748B]">
                                  /{item.configuredAvg}m
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="overflow-x-auto" data-testid="table-opd-slot-breakdown">
                  <table className="w-full min-w-[760px] border-collapse">
                    <thead>
                      <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                        <th className={th}>Clinic &amp; OPD Slot</th>
                        <th className={th}>Bookings</th>
                        <th className={th}>Completion Rate</th>
                        <th className={th}>Drop-off Rate</th>
                        <th className={th}>Pace (Actual / Configured)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF2FA]">
                      {slotBreakdown.map((row) => {
                        const meta = SESSION_PERIOD_META[row.sessionPeriod];
                        const PeriodIcon = meta.Icon;
                        return (
                          <tr
                            key={row.slotKey}
                            className="transition-colors hover:bg-[#F8FAFE]/70"
                            data-testid={`row-analytics-slot-${row.slotKey}`}
                          >
                            <td className={td}>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-[#172B4D]">{row.slotLabel}</span>
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}
                                >
                                  <PeriodIcon className="h-3 w-3" />
                                  {formatSlotWindow(row.slotStartTime, row.slotEndTime, row.timeWindow)}
                                </span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#64748B]">
                                {row.clinicName}
                                {row.clinicCity ? ` · ${row.clinicCity}` : ''}
                              </div>
                            </td>
                            <td className={`${td} font-mono font-semibold text-[#172B4D]`}>
                              {row.totalBookings}
                            </td>
                            <td className={td}>
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-semibold text-emerald-700">
                                  {row.completed}
                                </span>
                                <StatusPill tone="active" dot={false}>
                                  {row.completionRatePct}%
                                </StatusPill>
                              </div>
                            </td>
                            <td className={td}>
                              <div className="font-mono text-xs font-semibold text-[#172B4D]">
                                {row.dropoffCount}{' '}
                                <span className="text-[#64748B]">({row.dropoffRatePct}%)</span>
                              </div>
                              <div className="text-[11px] text-[#64748B]">
                                {row.cancelled} cancel · {row.noShow} no-show · {row.missed} missed
                              </div>
                            </td>
                            <td className={td}>
                              <div className="font-mono text-xs font-semibold text-[#172B4D]">
                                {row.avgActualConsultationMinutes != null
                                  ? `${row.avgActualConsultationMinutes} min`
                                  : '—'}{' '}
                                <span className="font-normal text-[#64748B]">
                                  / {row.configuredSlotMinutes} min
                                </span>
                              </div>
                              {row.paceDeltaMinutes != null ? (
                                <div
                                  className={`text-[11px] font-medium ${
                                    row.paceDeltaMinutes > 0
                                      ? 'text-rose-600'
                                      : row.paceDeltaMinutes < 0
                                        ? 'text-emerald-700'
                                        : 'text-[#64748B]'
                                  }`}
                                >
                                  {row.paceDeltaMinutes === 0
                                    ? 'On target'
                                    : row.paceDeltaMinutes > 0
                                      ? `+${row.paceDeltaMinutes}m slower`
                                      : `${Math.abs(row.paceDeltaMinutes)}m faster`}{' '}
                                  · {row.measuredConsultations} timed
                                </div>
                              ) : (
                                <div className="text-[11px] text-[#64748B]">No timed consultations</div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Panel>

          {/* Clinic Breakdown Table */}
          <Panel
            title="Clinic-wise OPD Breakdown"
            subtitle="Per-clinic consultation volume, completion and drop-off rates, consultation pace, and repeat patients."
            actions={
              !loading && (
                <span className="text-xs font-semibold text-[#64748B]">
                  {breakdown.length} clinic{breakdown.length === 1 ? '' : 's'}
                </span>
              )
            }
          >
            {loading ? (
              <div className="space-y-3 p-5">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-10 w-full rounded-lg" />
              </div>
            ) : breakdown.length === 0 ? (
              <EmptyState
                icon={<Building2 className="h-5 w-5" />}
                title="No clinic breakdown available"
                description="No accepted clinics match the current filter."
              />
            ) : (
              <div className="overflow-x-auto" data-testid="table-opd-clinic-breakdown">
                <table className="w-full min-w-[780px] border-collapse">
                  <thead>
                    <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                      <th className={th}>Clinic</th>
                      <th className={th}>Tokens</th>
                      <th className={th}>Completed</th>
                      <th className={th}>Drop-offs</th>
                      <th className={th}>Pace (Actual / Slot)</th>
                      <th className={th}>Patients (New / Repeat)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {breakdown.map((row) => (
                      <tr
                        key={row.clinicDoctorId}
                        className="transition-colors hover:bg-[#F8FAFE]/70"
                        data-testid={`row-analytics-clinic-${row.clinicDoctorId}`}
                      >
                        <td className={td}>
                          <div className="font-bold text-[#172B4D]">{row.clinicName}</div>
                          <div className="text-[11px] text-[#64748B]">
                            {row.specialization}
                            {row.clinicCity ? ` · ${row.clinicCity}` : ''}
                          </div>
                        </td>
                        <td className={`${td} font-mono font-semibold`}>{row.totalBookings}</td>
                        <td className={td}>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-semibold text-emerald-700">
                              {row.completed}
                            </span>
                            <StatusPill tone="active" dot={false}>
                              {row.completionRatePct}%
                            </StatusPill>
                          </div>
                        </td>
                        <td className={td}>
                          <div className="font-mono text-xs font-semibold text-[#172B4D]">
                            {row.cancelled + row.noShow + row.missed}{' '}
                            <span className="text-[#64748B]">({row.dropoffRatePct}%)</span>
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {row.cancelled} cancel · {row.noShow} no-show · {row.missed} missed
                          </div>
                        </td>
                        <td className={td}>
                          <div className="font-mono text-xs font-semibold text-[#172B4D]">
                            {row.avgActualConsultationMinutes != null
                              ? `${row.avgActualConsultationMinutes} min`
                              : '—'}{' '}
                            <span className="font-normal text-[#64748B]">
                              / {row.configuredSlotMinutes} min
                            </span>
                          </div>
                          {row.measuredConsultations > 0 && (
                            <div className="text-[11px] text-[#64748B]">
                              {row.measuredConsultations} timed
                            </div>
                          )}
                        </td>
                        <td className={td}>
                          <div className="font-mono text-xs font-semibold text-[#172B4D]">
                            {row.uniquePatients} unique
                          </div>
                          <div className="text-[11px] text-[#64748B]">
                            {row.newPatients} new · {row.repeatPatients} repeat ({row.repeatRatePct}%)
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {breakdown.length > 1 && summary && (
                    <tfoot>
                      <tr className="border-t-2 border-[#DCE6F7] bg-[#F4F7FC]/80 font-semibold">
                        <td className={td}>All Linked Clinics (Overall)</td>
                        <td className={`${td} font-mono`}>{summary.totalBookings}</td>
                        <td className={td}>
                          <span className="font-mono text-emerald-700">
                            {summary.completedCount} ({summary.completionRatePct}%)
                          </span>
                        </td>
                        <td className={`${td} font-mono text-xs`}>
                          {summary.dropoffCount} ({summary.dropoffRatePct}%)
                        </td>
                        <td className={`${td} font-mono text-xs`}>
                          {summary.avgActualConsultationMinutes != null
                            ? `${summary.avgActualConsultationMinutes} min`
                            : '—'}{' '}
                          / {summary.configuredSlotMinutes} min
                        </td>
                        <td className={`${td} font-mono text-xs`}>
                          {summary.uniquePatients} unique ({summary.newPatients} new ·{' '}
                          {summary.repeatPatients} repeat)
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
