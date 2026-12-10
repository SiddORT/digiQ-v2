import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Building2,
  CalendarRange,
  Clock,
  Layers,
  RotateCw,
  Star,
  X,
} from 'lucide-react';
import { PageHeader, Panel } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  computePresetDates,
  fetchReportFilters,
  type DatePreset,
  type GranularityOption,
  type ReportFilterParams,
  type ReportTabKey,
} from '@/lib/reports-api';
import { GrowthReportTab } from '@/components/reports/growth-tab';
import { ThroughputReportTab } from '@/components/reports/throughput-tab';
import { EfficiencyReportTab } from '@/components/reports/efficiency-tab';
import { SpecializationReportTab } from '@/components/reports/specialization-tab';
import { FeedbackReportTab } from '@/components/reports/feedback-tab';

const DATE_PRESETS: Array<{ key: DatePreset; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'last_7_days', label: 'Last 7 Days' },
  { key: 'last_30_days', label: 'Last 30 Days' },
  { key: 'this_month', label: 'This Month' },
  { key: 'custom', label: 'Custom Range' },
];

const REPORT_TABS: Array<{
  key: ReportTabKey;
  label: string;
  shortLabel: string;
  icon: typeof Building2;
}> = [
  {
    key: 'growth',
    label: 'Network & Clinic Growth',
    shortLabel: 'Clinic Growth',
    icon: Building2,
  },
  {
    key: 'throughput',
    label: 'Platform Token & Queue Throughput',
    shortLabel: 'Token Throughput',
    icon: Activity,
  },
  {
    key: 'efficiency',
    label: 'Wait-Time & OPD Efficiency',
    shortLabel: 'Wait-Time & OPD',
    icon: Clock,
  },
  {
    key: 'specialization',
    label: 'Specialization & Capacity Demand',
    shortLabel: 'Specialization',
    icon: Layers,
  },
  {
    key: 'feedback',
    label: 'Feedback & Ratings',
    shortLabel: 'Feedback & Ratings',
    icon: Star,
  },
];

export default function ReportsAnalyticsPage() {
  const qc = useQueryClient();
  const { can } = useAdminPermission();
  const canDownload = can('reports_analytics', 'download');

  const initialDates = computePresetDates('last_30_days');
  const [activeTab, setActiveTab] = useState<ReportTabKey>('growth');
  const [preset, setPreset] = useState<DatePreset>('last_30_days');
  const [startDate, setStartDate] = useState(initialDates.startDate);
  const [endDate, setEndDate] = useState(initialDates.endDate);
  const [clinicId, setClinicId] = useState('all');
  const [specialization, setSpecialization] = useState('all');
  const [bookingSource, setBookingSource] = useState('all');
  const [granularity, setGranularity] = useState<GranularityOption>('auto');

  const { data: filterOptions } = useQuery({
    queryKey: ['superadmin-report-filters'],
    queryFn: fetchReportFilters,
    staleTime: 60_000,
  });

  const handlePresetChange = (nextPreset: DatePreset) => {
    setPreset(nextPreset);
    if (nextPreset !== 'custom') {
      const range = computePresetDates(nextPreset);
      setStartDate(range.startDate);
      setEndDate(range.endDate);
    }
  };

  const handleResetFilters = () => {
    const def = computePresetDates('last_30_days');
    setPreset('last_30_days');
    setStartDate(def.startDate);
    setEndDate(def.endDate);
    setClinicId('all');
    setSpecialization('all');
    setBookingSource('all');
    setGranularity('auto');
  };

  const handleRefresh = () => {
    qc.invalidateQueries({ queryKey: ['superadmin-report-filters'] });
    qc.invalidateQueries({ queryKey: [`superadmin-report-${activeTab}`] });
  };

  const hasNonDefaultFilters =
    preset !== 'last_30_days' ||
    clinicId !== 'all' ||
    specialization !== 'all' ||
    bookingSource !== 'all';

  const dateRangeInvalid = Boolean(startDate && endDate && endDate < startDate);

  const reportParams: ReportFilterParams = {
    startDate,
    endDate: dateRangeInvalid ? startDate : endDate,
    clinicId,
    specialization,
    bookingSource,
  };

  return (
    <div>
      <PageHeader
        eyebrow="Security & Governance"
        title="Reports & Analytics"
        description="Monitor platform-wide clinic growth, queue throughput, OPD wait-time efficiency, and specialization capacity across your assigned scope."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={handleRefresh}
            className="rounded-xl"
            data-testid="button-refresh-reports"
          >
            <RotateCw className="mr-1.5 h-4 w-4" />
            Refresh
          </Button>
        }
      />

      {/* Shared Date-Range & Dimension Filters */}
      <Panel
        title="Report Filters"
        subtitle={`Active window: ${startDate} to ${endDate}`}
        bodyClass="p-5 space-y-4"
        className="mb-5"
        actions={
          hasNonDefaultFilters ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleResetFilters}
              className="h-8 rounded-lg text-xs text-[#315CEB] hover:bg-[#EAF3FF]"
              data-testid="button-reset-report-filters"
            >
              <X className="mr-1 h-3.5 w-3.5" />
              Reset Filters
            </Button>
          ) : null
        }
      >
        {/* Date Presets */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 inline-flex items-center gap-1.5 text-xs font-semibold text-[#455E87]">
            <CalendarRange className="h-3.5 w-3.5 text-[#315CEB]" />
            Date Range:
          </span>
          {DATE_PRESETS.map((p) => {
            const active = preset === p.key;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => handlePresetChange(p.key)}
                data-testid={`button-preset-${p.key}`}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                  active
                    ? 'bg-[#172C83] text-white shadow-sm'
                    : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:border-[#315CEB]/40 hover:text-[#172C83]'
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        {/* Custom Range & Dimension Selectors */}
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1.5">
            <Label htmlFor="report-start-date" className="text-xs font-semibold text-[#455E87]">
              Start Date
            </Label>
            <Input
              id="report-start-date"
              type="date"
              value={startDate}
              onChange={(e) => {
                setPreset('custom');
                setStartDate(e.target.value);
              }}
              className="h-10 rounded-xl font-mono text-xs"
              data-testid="input-report-start-date"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="report-end-date" className="text-xs font-semibold text-[#455E87]">
              End Date
            </Label>
            <Input
              id="report-end-date"
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => {
                setPreset('custom');
                setEndDate(e.target.value);
              }}
              className="h-10 rounded-xl font-mono text-xs"
              data-testid="input-report-end-date"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="report-clinic" className="text-xs font-semibold text-[#455E87]">
              Clinic
            </Label>
            <Select value={clinicId} onValueChange={setClinicId}>
              <SelectTrigger id="report-clinic" className="h-10 rounded-xl" data-testid="select-report-clinic">
                <SelectValue placeholder="All Clinics" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Clinics in Scope</SelectItem>
                {(filterOptions?.clinics ?? []).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.clinicName}
                    {c.city ? ` (${c.city})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="report-specialization" className="text-xs font-semibold text-[#455E87]">
              Specialization
            </Label>
            <Select value={specialization} onValueChange={setSpecialization}>
              <SelectTrigger
                id="report-specialization"
                className="h-10 rounded-xl"
                data-testid="select-report-specialization"
              >
                <SelectValue placeholder="All Specializations" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Specializations</SelectItem>
                {(filterOptions?.specializations ?? []).map((spec) => (
                  <SelectItem key={spec} value={spec}>
                    {spec}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="report-source" className="text-xs font-semibold text-[#455E87]">
              Booking Source
            </Label>
            <Select value={bookingSource} onValueChange={setBookingSource}>
              <SelectTrigger
                id="report-source"
                className="h-10 rounded-xl"
                data-testid="select-report-booking-source"
              >
                <SelectValue placeholder="All Sources" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Booking Sources</SelectItem>
                {(filterOptions?.bookingSources ?? []).map((src) => (
                  <SelectItem key={src.value} value={src.value}>
                    {src.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {dateRangeInvalid && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700">
            End date must be on or after the start date. Please adjust the custom range.
          </div>
        )}
      </Panel>

      {/* Report Tabs */}
      <div
        className="mb-5 grid grid-cols-1 gap-2 rounded-2xl border border-[#DCE6F7] bg-white/80 p-1.5 shadow-sm sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
        role="tablist"
        aria-label="Analytics Report Categories"
      >
        {REPORT_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.key)}
              data-testid={`tab-report-${tab.key}`}
              className={`flex items-center justify-center gap-2 rounded-xl px-3.5 py-2.5 text-[13px] font-semibold transition-all ${
                isActive
                  ? 'bg-gradient-to-r from-[#172C83] to-[#315CEB] text-white shadow-sm'
                  : 'text-[#455E87] hover:bg-[#F1F6FF] hover:text-[#172C83]'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Active Report Content */}
      {!canDownload && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-4 py-2.5 text-xs text-[#5A6B89]">
          <BarChart3 className="h-4 w-4 text-[#315CEB]" />
          <span>
            You have view-only access to Reports & Analytics. CSV export requires the download permission.
          </span>
        </div>
      )}

      {activeTab === 'growth' && (
        <GrowthReportTab params={reportParams} canDownload={canDownload} />
      )}
      {activeTab === 'throughput' && (
        <ThroughputReportTab
          params={reportParams}
          granularity={granularity}
          onGranularityChange={setGranularity}
          canDownload={canDownload}
        />
      )}
      {activeTab === 'efficiency' && (
        <EfficiencyReportTab params={reportParams} canDownload={canDownload} />
      )}
      {activeTab === 'specialization' && (
        <SpecializationReportTab params={reportParams} canDownload={canDownload} />
      )}
      {activeTab === 'feedback' && (
        <FeedbackReportTab
          params={reportParams}
          granularity={granularity}
          onGranularityChange={setGranularity}
          canDownload={canDownload}
        />
      )}
    </div>
  );
}
