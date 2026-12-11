import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  DoorOpen,
  FileText,
  Filter,
  Mail,
  Phone,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Stethoscope,
  Ticket,
  User,
  X,
  XCircle,
} from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
  TableSkeleton,
  td,
  th,
  type Tone,
} from '@/components/kit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
  clinicApi,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicMeResponse,
  type QueueTokenListItem,
  type QueueTokenStatus,
} from '@/lib/clinic-api';
import { doctorPortalApi, type DoctorClinicOverview } from '@/lib/doctor-api';
import { formatDoctorName } from '@/lib/doctor-name';
import { getTodayIsoIst } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

type ClinicModeProps = {
  mode: 'clinic';
  me: ClinicMeResponse;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
  refreshSignal?: number;
};

type DoctorModeProps = {
  mode: 'doctor';
  clinics: DoctorClinicOverview[];
  refreshSignal?: number;
};

export type TokensBookingsViewProps = ClinicModeProps | DoctorModeProps;

const PAGE_SIZE = 25;

const TOKEN_STATUS_META: Record<QueueTokenStatus, { label: string; tone: Tone }> = {
  booked: { label: 'Booked', tone: 'info' },
  checked_in: { label: 'Arrived', tone: 'teal' },
  in_consultation: { label: 'In Consult', tone: 'navy' },
  completed: { label: 'Served', tone: 'active' },
  missed: { label: 'Missed', tone: 'warning' },
  no_show: { label: 'No Show', tone: 'failure' },
  cancelled: { label: 'Cancelled', tone: 'revoked' },
};

const SOURCE_OPTIONS = [
  { value: 'all', label: 'All Sources' },
  { value: 'qr_guest', label: 'QR / Online' },
  { value: 'qr_patient', label: 'QR / Patient App' },
  { value: 'portal_guest', label: 'Online Portal' },
  { value: 'phone', label: 'Phone Call' },
  { value: 'walk_in', label: 'Walk-in' },
] as const;

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'active', label: 'Active / Waiting' },
  { value: 'booked', label: 'Booked' },
  { value: 'checked_in', label: 'Arrived' },
  { value: 'in_consultation', label: 'In Consult' },
  { value: 'completed', label: 'Served' },
  { value: 'missed_no_show', label: 'Missed / No-Show' },
  { value: 'missed', label: 'Missed' },
  { value: 'no_show', label: 'No Show' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

type DatePreset = 'all' | 'today' | 'last_7_days' | 'last_30_days' | 'custom';

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

function formatDateShort(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function sourceTone(source: string): Tone {
  switch (source) {
    case 'qr_patient':
      return 'teal';
    case 'qr_guest':
    case 'portal_guest':
      return 'info';
    case 'phone':
      return 'warning';
    case 'walk_in':
      return 'expired';
    default:
      return 'expired';
  }
}

export function TokensBookingsView(props: TokensBookingsViewProps) {
  const isClinicMode = props.mode === 'clinic';
  const isGroupClinic = isClinicMode && props.me.clinic.clinicType === 'group';
  const isBranchSession = isClinicMode && props.me.sessionScope === 'branch' && Boolean(props.me.branch);
  const scopedBranch = isBranchSession && isClinicMode ? props.me.branch : null;
  const canFilterClinicBranch = isClinicMode && isGroupClinic && !isBranchSession && props.branches.length > 0;

  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [branchFilter, setBranchFilter] = useState('all');
  const [doctorFilter, setDoctorFilter] = useState('all');
  const [clinicDoctorFilter, setClinicDoctorFilter] = useState('all');
  const [slotFilter, setSlotFilter] = useState('all');
  const [timeFrom, setTimeFrom] = useState('');
  const [timeTo, setTimeTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedToken, setSelectedToken] = useState<QueueTokenListItem | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Doctors filtered by branch in Clinic mode
  const filteredDoctors = useMemo(() => {
    if (!isClinicMode) return [];
    if (!canFilterClinicBranch || branchFilter === 'all') return props.doctors;
    return props.doctors.filter((doc) => {
      if (doc.branchId === branchFilter) return true;
      return (doc.branchMappings || []).some((m) => m.branchId === branchFilter);
    });
  }, [isClinicMode, props, canFilterClinicBranch, branchFilter]);

  useEffect(() => {
    if (isClinicMode && doctorFilter !== 'all' && !filteredDoctors.some((d) => d.id === doctorFilter)) {
      setDoctorFilter('all');
    }
  }, [isClinicMode, filteredDoctors, doctorFilter]);

  // Branches available in Doctor mode
  const doctorBranchOptions = useMemo(() => {
    if (isClinicMode) return [];
    const targetClinics =
      clinicDoctorFilter !== 'all'
        ? props.clinics.filter((c) => c.clinicDoctorId === clinicDoctorFilter)
        : props.clinics;
    const seen = new Map<string, { id: string; label: string }>();
    for (const clinic of targetClinics) {
      for (const b of clinic.branches) {
        if (!b.branchId) continue;
        if (!seen.has(b.branchId)) {
          const label =
            clinicDoctorFilter === 'all' && targetClinics.length > 1
              ? `${b.branchName} (${clinic.clinicName})`
              : b.branchName;
          seen.set(b.branchId, { id: b.branchId, label });
        }
      }
    }
    return Array.from(seen.values());
  }, [isClinicMode, props, clinicDoctorFilter]);

  useEffect(() => {
    if (
      !isClinicMode &&
      branchFilter !== 'all' &&
      !doctorBranchOptions.some((b) => b.id === branchFilter)
    ) {
      setBranchFilter('all');
    }
  }, [isClinicMode, doctorBranchOptions, branchFilter]);

  const effectiveBranchId = isBranchSession
    ? scopedBranch?.id ?? null
    : branchFilter !== 'all'
      ? branchFilter
      : null;

  const effectiveDoctorId = isClinicMode && doctorFilter !== 'all' ? doctorFilter : null;
  const effectiveClinicDoctorId =
    !isClinicMode && clinicDoctorFilter !== 'all' ? clinicDoctorFilter : null;

  const scopeKey = isClinicMode ? props.me.clinic.id : 'doctor';

  const tokensQuery = useQuery({
    queryKey: [
      'portal-queue-tokens',
      props.mode,
      scopeKey,
      effectiveClinicDoctorId ?? 'all',
      effectiveBranchId ?? 'all',
      effectiveDoctorId ?? 'all',
      startDate,
      endDate,
      slotFilter,
      timeFrom,
      timeTo,
      statusFilter,
      sourceFilter,
      debouncedSearch,
      page,
      props.refreshSignal ?? 0,
    ],
    queryFn: () => {
      const common = {
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        branchId: effectiveBranchId,
        slotId: slotFilter !== 'all' ? slotFilter : undefined,
        timeFrom: timeFrom || undefined,
        timeTo: timeTo || undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        bookingSource: sourceFilter !== 'all' ? sourceFilter : undefined,
        search: debouncedSearch || undefined,
        page,
        pageSize: PAGE_SIZE,
      };
      if (isClinicMode) {
        return clinicApi.listQueueTokens({
          ...common,
          doctorId: effectiveDoctorId,
        });
      }
      return doctorPortalApi.listQueueTokens({
        ...common,
        clinicDoctorId: effectiveClinicDoctorId,
      });
    },
  });

  const availableSlots = tokensQuery.data?.availableSlots ?? [];

  useEffect(() => {
    if (
      slotFilter !== 'all' &&
      tokensQuery.data &&
      !tokensQuery.data.availableSlots.some((s) => s.value === slotFilter)
    ) {
      setSlotFilter('all');
    }
  }, [slotFilter, tokensQuery.data]);

  const summary = tokensQuery.data?.summary ?? {
    totalGenerated: 0,
    activeWaiting: 0,
    booked: 0,
    checkedIn: 0,
    inConsultation: 0,
    served: 0,
    missedNoShow: 0,
    missed: 0,
    noShow: 0,
    cancelled: 0,
  };

  const items = tokensQuery.data?.items ?? [];
  const totalItems = tokensQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const showBranchColumn = isClinicMode
    ? isGroupClinic
    : doctorBranchOptions.length > 0 || items.some((i) => Boolean(i.branchName));

  const hasActiveFilters = Boolean(
    startDate ||
      endDate ||
      (canFilterClinicBranch && branchFilter !== 'all') ||
      (!isClinicMode && branchFilter !== 'all') ||
      (isClinicMode && doctorFilter !== 'all') ||
      (!isClinicMode && clinicDoctorFilter !== 'all') ||
      slotFilter !== 'all' ||
      timeFrom ||
      timeTo ||
      statusFilter !== 'all' ||
      sourceFilter !== 'all' ||
      debouncedSearch,
  );

  const applyDatePreset = (preset: DatePreset) => {
    const today = getTodayIsoIst();
    setDatePreset(preset);
    if (preset === 'all') {
      setStartDate('');
      setEndDate('');
    } else if (preset === 'today') {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === 'last_7_days') {
      setStartDate(shiftIsoDate(today, -6));
      setEndDate(today);
    } else if (preset === 'last_30_days') {
      setStartDate(shiftIsoDate(today, -29));
      setEndDate(today);
    }
    setPage(1);
  };

  const handleResetFilters = () => {
    setDatePreset('all');
    setStartDate('');
    setEndDate('');
    setBranchFilter('all');
    setDoctorFilter('all');
    setClinicDoctorFilter('all');
    setSlotFilter('all');
    setTimeFrom('');
    setTimeTo('');
    setStatusFilter('all');
    setSourceFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setPage(1);
  };

  const handleCounterCardClick = (targetStatus: string) => {
    setStatusFilter((current) => {
      if (targetStatus === 'all') return 'all';
      return current === targetStatus ? 'all' : targetStatus;
    });
    setPage(1);
  };

  const counterCards = [
    {
      key: 'all',
      label: 'Total Generated',
      value: summary.totalGenerated,
      hint: 'All tokens in view',
      icon: Ticket,
      accent: 'linear-gradient(135deg, #172C83 0%, #315CEB 100%)',
      isActive: statusFilter === 'all',
      testId: 'counter-card-total-generated',
    },
    {
      key: 'active',
      label: 'Active / Waiting',
      value: summary.activeWaiting,
      hint: `${summary.booked} booked · ${summary.checkedIn} arrived · ${summary.inConsultation} in consult`,
      icon: Clock,
      accent: 'linear-gradient(135deg, #087DE5 0%, #12BFD0 100%)',
      isActive:
        statusFilter === 'active' ||
        statusFilter === 'booked' ||
        statusFilter === 'checked_in' ||
        statusFilter === 'in_consultation',
      testId: 'counter-card-active-waiting',
    },
    {
      key: 'completed',
      label: 'Served',
      value: summary.served,
      hint: 'Completed consultations',
      icon: CheckCircle2,
      accent: 'linear-gradient(135deg, #059669 0%, #10B981 100%)',
      isActive: statusFilter === 'completed',
      testId: 'counter-card-served',
    },
    {
      key: 'missed_no_show',
      label: 'Missed / No-Show',
      value: summary.missedNoShow,
      hint: `${summary.missed} missed · ${summary.noShow} no show`,
      icon: AlertTriangle,
      accent: 'linear-gradient(135deg, #D97706 0%, #F59E0B 100%)',
      isActive:
        statusFilter === 'missed_no_show' ||
        statusFilter === 'missed' ||
        statusFilter === 'no_show',
      testId: 'counter-card-missed-no-show',
    },
    {
      key: 'cancelled',
      label: 'Cancelled',
      value: summary.cancelled,
      hint: 'Cancelled bookings',
      icon: XCircle,
      accent: 'linear-gradient(135deg, #E11D48 0%, #FB7185 100%)',
      isActive: statusFilter === 'cancelled',
      testId: 'counter-card-cancelled',
    },
  ];

  const subtitle = isClinicMode
    ? isBranchSession && scopedBranch
      ? `All generated tokens and bookings at ${scopedBranch.branchName}`
      : isGroupClinic
        ? 'View, filter, and inspect all generated tokens across your clinics and doctors'
        : 'View, filter, and inspect all generated tokens and bookings at your clinic'
    : 'View, filter, and inspect all generated tokens across your accepted clinics and branches';

  return (
    <div className="space-y-5" data-testid="tokens-bookings-workspace">
      {/* Summary Counter Cards */}
      <div
        className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-5"
        data-testid="tokens-counter-cards"
      >
        {counterCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => handleCounterCardClick(card.key)}
              aria-pressed={card.isActive}
              data-testid={card.testId}
              className={cn(
                'glass-card rise group relative overflow-hidden p-4 text-left transition-all duration-200 hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#315CEB]',
                card.isActive &&
                  'ring-2 ring-[#315CEB] bg-white shadow-md',
              )}
            >
              <div className="absolute inset-x-0 top-0 h-[3px]" style={{ background: card.accent }} />
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  {card.label}
                </span>
                <span
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-xl text-white"
                  style={{ background: card.accent }}
                >
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              {tokensQuery.isLoading ? (
                <Skeleton className="mt-2.5 h-8 w-16" />
              ) : (
                <div
                  className="mt-1.5 font-mono text-[28px] font-bold leading-tight tracking-tight text-[#172B4D]"
                  data-testid={`${card.testId}-value`}
                >
                  {card.value}
                </div>
              )}
              <div className="mt-1 truncate text-[11px] text-[#718096]" title={card.hint}>
                {card.hint}
              </div>
            </button>
          );
        })}
      </div>

      {/* Tokens & Bookings Table Panel */}
      <Panel
        title="Tokens & Bookings"
        subtitle={subtitle}
        bodyClass="p-0"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {hasActiveFilters && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleResetFilters}
                className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#5F6F86] hover:bg-[#EEF4FF] hover:text-[#172B4D]"
                data-testid="button-reset-token-filters"
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                Reset Filters
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => tokensQuery.refetch()}
              disabled={tokensQuery.isFetching}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D] hover:bg-[#EEF4FF]"
              data-testid="button-refresh-tokens"
            >
              <RefreshCw
                className={cn('mr-1.5 h-3.5 w-3.5', tokensQuery.isFetching && 'animate-spin')}
              />
              Refresh
            </Button>
          </div>
        }
      >
        {/* Filter Controls */}
        <div className="space-y-3 border-b border-[#E6ECF7] bg-[#F8FAFE]/85 px-4 py-3.5">
          {/* Row 1: Search + Quick Date Presets + Date Range */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#718096]" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search patient, phone, or token code..."
                className="h-8.5 rounded-lg border-[#DCE6F7] bg-white pl-8 pr-7 text-xs"
                data-testid="input-tokens-search"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setDebouncedSearch('');
                    setPage(1);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-2.5 text-[#718096] hover:text-[#172B4D]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex items-center rounded-lg border border-[#DCE6F7] bg-white p-0.5">
              {(
                [
                  { id: 'all', label: 'All Dates' },
                  { id: 'today', label: 'Today' },
                  { id: 'last_7_days', label: 'Last 7d' },
                  { id: 'last_30_days', label: 'Last 30d' },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyDatePreset(preset.id)}
                  data-testid={`button-date-preset-${preset.id}`}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors',
                    datePreset === preset.id
                      ? 'bg-[#172C83] text-white'
                      : 'text-[#5F6F86] hover:bg-[#EEF4FF] hover:text-[#172B4D]',
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative">
                <Input
                  type="date"
                  value={startDate}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setDatePreset(e.target.value || endDate ? 'custom' : 'all');
                    setPage(1);
                  }}
                  aria-label="From date"
                  className="h-8.5 w-[138px] rounded-lg border-[#DCE6F7] bg-white px-2.5 text-xs"
                  data-testid="input-tokens-start-date"
                />
              </div>
              <span className="text-[11px] font-medium text-[#718096]">to</span>
              <div className="relative">
                <Input
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setDatePreset(startDate || e.target.value ? 'custom' : 'all');
                    setPage(1);
                  }}
                  aria-label="To date"
                  className="h-8.5 w-[138px] rounded-lg border-[#DCE6F7] bg-white px-2.5 text-xs"
                  data-testid="input-tokens-end-date"
                />
              </div>
            </div>
          </div>

          {/* Row 2: Scope selectors (Clinic/Branch/Doctor), Slot, Time Range, Status, Source */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Clinic Mode: Branch selector or locked branch badge */}
            {canFilterClinicBranch && (
              <Select
                value={branchFilter}
                onValueChange={(value) => {
                  setBranchFilter(value);
                  setSlotFilter('all');
                  setPage(1);
                }}
              >
                <SelectTrigger
                  className="h-8.5 w-[180px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                  data-testid="select-tokens-branch"
                >
                  <Building2 className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                  <SelectValue placeholder="All Branches" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Branches</SelectItem>
                  {props.branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.branchName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {isBranchSession && scopedBranch && (
              <div
                className="inline-flex h-8.5 items-center gap-1.5 rounded-lg border border-[#DCE6F7] bg-white px-2.5 text-xs font-semibold text-[#172C83]"
                data-testid="badge-tokens-locked-branch"
              >
                <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                <span>{scopedBranch.branchName}</span>
              </div>
            )}

            {/* Clinic Mode: Doctor selector */}
            {isClinicMode && filteredDoctors.length > 0 && (
              <Select
                value={doctorFilter}
                onValueChange={(value) => {
                  setDoctorFilter(value);
                  setSlotFilter('all');
                  setPage(1);
                }}
              >
                <SelectTrigger
                  className="h-8.5 w-[195px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                  data-testid="select-tokens-doctor"
                >
                  <Stethoscope className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                  <SelectValue placeholder="All Doctors" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Doctors</SelectItem>
                  {filteredDoctors.map((doc) => (
                    <SelectItem key={doc.id} value={doc.id}>
                      {formatDoctorName(doc)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Doctor Mode: Clinic selector */}
            {!isClinicMode && props.clinics.length > 0 && (
              <Select
                value={clinicDoctorFilter}
                onValueChange={(value) => {
                  setClinicDoctorFilter(value);
                  setBranchFilter('all');
                  setSlotFilter('all');
                  setPage(1);
                }}
              >
                <SelectTrigger
                  className="h-8.5 w-[200px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                  data-testid="select-tokens-clinic"
                >
                  <Building2 className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                  <SelectValue placeholder="All Clinics" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Clinics</SelectItem>
                  {props.clinics.map((c) => (
                    <SelectItem key={c.clinicDoctorId} value={c.clinicDoctorId}>
                      {c.clinicName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Doctor Mode: Branch selector */}
            {!isClinicMode && doctorBranchOptions.length > 0 && (
              <Select
                value={branchFilter}
                onValueChange={(value) => {
                  setBranchFilter(value);
                  setSlotFilter('all');
                  setPage(1);
                }}
              >
                <SelectTrigger
                  className="h-8.5 w-[190px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                  data-testid="select-tokens-branch"
                >
                  <Building2 className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                  <SelectValue placeholder="All Branches" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Branches</SelectItem>
                  {doctorBranchOptions.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* OPD Slot selector */}
            <Select
              value={slotFilter}
              onValueChange={(value) => {
                setSlotFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8.5 w-[210px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                data-testid="select-tokens-slot"
              >
                <Clock className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                <SelectValue placeholder="All OPD Slots" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All OPD Slots</SelectItem>
                {availableSlots.map((slot) => (
                  <SelectItem key={slot.value} value={slot.value}>
                    {slot.displayLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Time range */}
            <div className="flex items-center gap-1.5">
              <Input
                type="time"
                value={timeFrom}
                onChange={(e) => {
                  setTimeFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="Time from"
                title="Filter by tentative time from"
                className="h-8.5 w-[116px] rounded-lg border-[#DCE6F7] bg-white px-2 text-xs"
                data-testid="input-tokens-time-from"
              />
              <span className="text-[11px] font-medium text-[#718096]">–</span>
              <Input
                type="time"
                value={timeTo}
                onChange={(e) => {
                  setTimeTo(e.target.value);
                  setPage(1);
                }}
                aria-label="Time to"
                title="Filter by tentative time to"
                className="h-8.5 w-[116px] rounded-lg border-[#DCE6F7] bg-white px-2 text-xs"
                data-testid="input-tokens-time-to"
              />
            </div>

            {/* Status selector */}
            <Select
              value={statusFilter}
              onValueChange={(value) => {
                setStatusFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8.5 w-[160px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                data-testid="select-tokens-status"
              >
                <Filter className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                <SelectValue placeholder="All Statuses" />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Booking Source selector */}
            <Select
              value={sourceFilter}
              onValueChange={(value) => {
                setSourceFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8.5 w-[160px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                data-testid="select-tokens-source"
              >
                <SelectValue placeholder="All Sources" />
              </SelectTrigger>
              <SelectContent>
                {SOURCE_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <div className="ml-auto text-xs font-medium text-[#5F6F86]" data-testid="tokens-result-count">
              {tokensQuery.isLoading
                ? 'Loading...'
                : `${totalItems} ${totalItems === 1 ? 'token' : 'tokens'}`}
            </div>
          </div>
        </div>

        {/* Table / States */}
        {tokensQuery.isLoading ? (
          <TableSkeleton rows={6} cols={showBranchColumn ? 8 : 7} />
        ) : tokensQuery.isError ? (
          <ErrorState
            message={
              tokensQuery.error instanceof Error
                ? tokensQuery.error.message
                : 'Failed to load tokens and bookings.'
            }
            onRetry={() => tokensQuery.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<Ticket className="h-5 w-5" />}
            title={hasActiveFilters ? 'No matching tokens found' : 'No tokens generated yet'}
            description={
              hasActiveFilters
                ? 'Try adjusting your date range, slot, time, status, source, or search filters.'
                : 'Generated OPD tokens and bookings will appear here automatically.'
            }
            action={
              hasActiveFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleResetFilters}
                  className="rounded-lg border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                >
                  Clear Filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left" data-testid="table-tokens-bookings">
                <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                  <tr>
                    <th className={th}>Token</th>
                    <th className={th}>Patient</th>
                    <th className={th}>{isClinicMode ? 'Doctor' : 'Clinic'}</th>
                    {showBranchColumn && <th className={th}>Branch</th>}
                    <th className={th}>Date &amp; Slot</th>
                    <th className={th}>Source</th>
                    <th className={th}>Booked At (IST)</th>
                    <th className={th}>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F8]">
                  {items.map((token) => {
                    const statusMeta = TOKEN_STATUS_META[token.status] ?? {
                      label: token.status,
                      tone: 'expired' as Tone,
                    };
                    return (
                      <tr
                        key={token.id}
                        onClick={() => setSelectedToken(token)}
                        className="cursor-pointer transition-colors hover:bg-[#F8FAFE]"
                        data-testid={`token-row-${token.id}`}
                      >
                        <td className={cn(td, 'whitespace-nowrap')}>
                          <div className="font-mono text-xs font-extrabold text-[#172C83]">
                            {token.tokenCode}
                          </div>
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {token.isOverbooked && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                Overbooked
                              </span>
                            )}
                            {token.isPriorityOverride && (
                              <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-800">
                                Priority
                              </span>
                            )}
                            {token.isRescheduled && (
                              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                                Rescheduled
                              </span>
                            )}
                            {token.isLate && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                                Late
                              </span>
                            )}
                          </div>
                        </td>

                        <td className={td}>
                          <div className="text-xs font-bold text-[#172B4D]">
                            {token.patientName}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-[#5F6F86]">
                            <span className="font-mono">{token.patientPhone}</span>
                            {token.patientAge !== null && <span>· {token.patientAge}y</span>}
                            {token.patientGender && (
                              <span className="capitalize">· {token.patientGender}</span>
                            )}
                          </div>
                        </td>

                        <td className={td}>
                          {isClinicMode ? (
                            <>
                              <div className="max-w-[180px] truncate text-xs font-semibold text-[#172B4D]">
                                {token.doctorName}
                              </div>
                              {token.doctorSpecialization && (
                                <div className="max-w-[180px] truncate text-[11px] text-[#718096]">
                                  {token.doctorSpecialization}
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <div className="max-w-[180px] truncate text-xs font-semibold text-[#172B4D]">
                                {token.clinicName || '—'}
                              </div>
                              {token.roomName && (
                                <div className="max-w-[180px] truncate text-[11px] text-[#718096]">
                                  {token.roomName}
                                </div>
                              )}
                            </>
                          )}
                        </td>

                        {showBranchColumn && (
                          <td className={td}>
                            <div className="max-w-[160px] truncate text-xs font-medium text-[#172B4D]">
                              {token.branchName || '—'}
                            </div>
                            {token.branchCity && (
                              <div className="max-w-[160px] truncate text-[11px] text-[#718096]">
                                {token.branchCity}
                              </div>
                            )}
                          </td>
                        )}

                        <td className={cn(td, 'whitespace-nowrap')}>
                          <div className="text-xs font-semibold text-[#172B4D]">
                            {formatDateShort(token.bookingDate)}
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            {token.slotWindowDisplay || `${token.slotStartTime} – ${token.slotEndTime}`}
                            {token.slotLabel ? ` · ${token.slotLabel}` : ''}
                          </div>
                          {token.tentativeTimeDisplay && (
                            <div className="text-[11px] text-[#718096]">
                              Est. {token.tentativeTimeDisplay}
                              {isClinicMode && token.roomName ? ` · ${token.roomName}` : ''}
                            </div>
                          )}
                        </td>

                        <td className={cn(td, 'whitespace-nowrap')}>
                          <StatusPill tone={sourceTone(token.bookingSource)} dot={false}>
                            {token.bookingSourceLabel || token.bookingSource}
                          </StatusPill>
                        </td>

                        <td className={cn(td, 'whitespace-nowrap')}>
                          <div className="text-xs text-[#172B4D]">
                            {formatDateTimeIst(token.createdAt)}
                          </div>
                        </td>

                        <td className={cn(td, 'whitespace-nowrap')}>
                          <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E6ECF7] bg-[#F8FAFE]/70 px-4 py-3 text-xs text-[#5F6F86]">
              <div>
                Showing{' '}
                <span className="font-semibold text-[#172B4D]">
                  {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, totalItems)}
                </span>{' '}
                of <span className="font-semibold text-[#172B4D]">{totalItems}</span>{' '}
                {totalItems === 1 ? 'token' : 'tokens'}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || tokensQuery.isFetching}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="h-7.5 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D]"
                  data-testid="button-tokens-prev-page"
                >
                  <ChevronLeft className="mr-1 h-3.5 w-3.5" />
                  Previous
                </Button>
                <span className="font-medium text-[#172B4D]">
                  Page {page} of {totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages || tokensQuery.isFetching}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="h-7.5 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D]"
                  data-testid="button-tokens-next-page"
                >
                  Next
                  <ChevronRight className="ml-1 h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </Panel>

      {/* Booking Details Dialog */}
      <Dialog
        open={Boolean(selectedToken)}
        onOpenChange={(open) => {
          if (!open) setSelectedToken(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] max-w-2xl overflow-y-auto rounded-2xl border-[#DCE6F7] p-0"
          data-testid="dialog-booking-details"
        >
          {selectedToken && (
            <>
              <DialogHeader className="border-b border-[#E6ECF7] bg-[#F8FAFE] px-6 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex items-center rounded-xl bg-[#172C83] px-3 py-1 font-mono text-sm font-extrabold text-white">
                      {selectedToken.tokenCode}
                    </span>
                    <StatusPill
                      tone={
                        (TOKEN_STATUS_META[selectedToken.status] ?? { tone: 'expired' as Tone }).tone
                      }
                    >
                      {(TOKEN_STATUS_META[selectedToken.status] ?? { label: selectedToken.status }).label}
                    </StatusPill>
                    <StatusPill tone={sourceTone(selectedToken.bookingSource)} dot={false}>
                      {selectedToken.bookingSourceLabel || selectedToken.bookingSource}
                    </StatusPill>
                  </div>
                </div>
                <DialogTitle className="mt-2 text-base font-bold text-[#172B4D]">
                  Booking Details — {selectedToken.patientName}
                </DialogTitle>
                <DialogDescription className="text-xs text-[#5F6F86]">
                  {formatDateShort(selectedToken.bookingDate)} ·{' '}
                  {selectedToken.slotWindowDisplay ||
                    `${selectedToken.slotStartTime} – ${selectedToken.slotEndTime}`}
                  {selectedToken.slotLabel ? ` (${selectedToken.slotLabel})` : ''}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-5 p-6 text-xs">
                {/* Patient Details */}
                <section className="rounded-xl border border-[#E6ECF7] bg-white p-4">
                  <h3 className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    <User className="h-3.5 w-3.5 text-[#315CEB]" />
                    Patient Information
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="text-[11px] text-[#718096]">Full Name</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {selectedToken.patientName}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Phone Number</div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono font-semibold text-[#172B4D]">
                        <Phone className="h-3 w-3 text-[#5F6F86]" />
                        {selectedToken.patientPhone}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Email</div>
                      <div className="mt-0.5 flex items-center gap-1 text-[#172B4D]">
                        <Mail className="h-3 w-3 text-[#5F6F86]" />
                        {selectedToken.patientEmail || '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Age / Gender</div>
                      <div className="mt-0.5 capitalize text-[#172B4D]">
                        {[
                          selectedToken.patientAge !== null ? `${selectedToken.patientAge} yrs` : null,
                          selectedToken.patientGender || null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </div>
                    </div>
                    {selectedToken.notes && (
                      <div className="sm:col-span-2">
                        <div className="text-[11px] text-[#718096]">Patient / Desk Notes</div>
                        <div className="mt-0.5 rounded-lg bg-[#F8FAFE] px-3 py-2 text-[#172B4D]">
                          {selectedToken.notes}
                        </div>
                      </div>
                    )}
                  </div>
                </section>

                {/* OPD & Schedule Metadata */}
                <section className="rounded-xl border border-[#E6ECF7] bg-white p-4">
                  <h3 className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    <Calendar className="h-3.5 w-3.5 text-[#315CEB]" />
                    Clinic, Doctor &amp; Slot Metadata
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="text-[11px] text-[#718096]">Doctor</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {selectedToken.doctorName}
                      </div>
                      {selectedToken.doctorSpecialization && (
                        <div className="text-[11px] text-[#718096]">
                          {selectedToken.doctorSpecialization}
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Clinic &amp; Branch</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {selectedToken.clinicName || '—'}
                      </div>
                      {selectedToken.branchName && (
                        <div className="text-[11px] text-[#5F6F86]">
                          {selectedToken.branchName}
                          {selectedToken.branchCity ? ` · ${selectedToken.branchCity}` : ''}
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">OPD Date &amp; Slot</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {formatDateShort(selectedToken.bookingDate)}
                      </div>
                      <div className="text-[11px] text-[#5F6F86]">
                        {selectedToken.slotWindowDisplay ||
                          `${selectedToken.slotStartTime} – ${selectedToken.slotEndTime}`}
                        {selectedToken.slotLabel ? ` · ${selectedToken.slotLabel}` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">OPD Room</div>
                      <div className="mt-0.5 flex items-center gap-1 font-semibold text-[#172B4D]">
                        <DoorOpen className="h-3 w-3 text-[#5F6F86]" />
                        {selectedToken.roomName || 'Not assigned'}
                        {selectedToken.roomCode ? ` (${selectedToken.roomCode})` : ''}
                      </div>
                      {selectedToken.floorOrWing && (
                        <div className="text-[11px] text-[#718096]">{selectedToken.floorOrWing}</div>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Tentative Consult Time</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {selectedToken.tentativeTimeDisplay || selectedToken.tentativeTime || '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Recommended Arrival Time</div>
                      <div className="mt-0.5 font-semibold text-[#172B4D]">
                        {selectedToken.recommendedArrivalTimeDisplay ||
                          selectedToken.recommendedArrivalTime ||
                          '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Token # / Queue Position</div>
                      <div className="mt-0.5 font-mono font-semibold text-[#172B4D]">
                        #{selectedToken.tokenNumber} · Pos {selectedToken.queuePosition}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Avg Consultation Duration</div>
                      <div className="mt-0.5 text-[#172B4D]">
                        {selectedToken.avgConsultationMinutes} mins
                      </div>
                    </div>
                  </div>
                </section>

                {/* Lifecycle Timestamps */}
                <section className="rounded-xl border border-[#E6ECF7] bg-white p-4">
                  <h3 className="mb-3 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    <Clock className="h-3.5 w-3.5 text-[#315CEB]" />
                    Lifecycle Timestamps (IST)
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="text-[11px] text-[#718096]">Booked At</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.createdAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Checked In (Arrived)</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.checkedInAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Called</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.calledAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Consultation Started</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.consultationStartedAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Completed (Served)</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.completedAt)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#718096]">Cancelled</div>
                      <div className="mt-0.5 font-medium text-[#172B4D]">
                        {formatDateTimeIst(selectedToken.cancelledAt)}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Exception / Audit Notes */}
                {(selectedToken.cancelReason ||
                  selectedToken.missCount > 0 ||
                  selectedToken.isLate ||
                  selectedToken.isRescheduled ||
                  selectedToken.isOverbooked ||
                  selectedToken.isPriorityOverride) && (
                  <section
                    className="space-y-2.5 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-4"
                    data-testid="booking-details-audit-notes"
                  >
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                      <FileText className="h-3.5 w-3.5 text-[#315CEB]" />
                      Booking Events &amp; Notes
                    </h3>

                    {selectedToken.cancelReason && (
                      <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-rose-900">
                        <div className="font-semibold">Cancellation Reason</div>
                        <div className="mt-0.5">{selectedToken.cancelReason}</div>
                      </div>
                    )}

                    {(selectedToken.missCount > 0 || selectedToken.isLate) && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-amber-900">
                        <div className="font-semibold">
                          Missed / Late Arrival Details
                        </div>
                        <div className="mt-0.5 space-y-0.5">
                          {selectedToken.missCount > 0 && (
                            <div>
                              Miss count: {selectedToken.missCount}
                              {selectedToken.lastMissedAt
                                ? ` · Last missed at ${formatDateTimeIst(selectedToken.lastMissedAt)}`
                                : ''}
                            </div>
                          )}
                          {selectedToken.isLate && (
                            <div>
                              Marked as late arrival
                              {selectedToken.lateInsertedAt
                                ? ` · Reinserted at ${formatDateTimeIst(selectedToken.lateInsertedAt)}`
                                : ''}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {selectedToken.isRescheduled && (
                      <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2 text-sky-900">
                        <div className="font-semibold">
                          Rescheduled ({selectedToken.rescheduleCount || 1}x)
                        </div>
                        <div className="mt-0.5 space-y-0.5">
                          {selectedToken.rescheduledAt && (
                            <div>Rescheduled at: {formatDateTimeIst(selectedToken.rescheduledAt)}</div>
                          )}
                          {selectedToken.previousScheduleSummary && (
                            <div>Previous schedule: {selectedToken.previousScheduleSummary}</div>
                          )}
                          {selectedToken.rescheduleReason && (
                            <div>Reason: {selectedToken.rescheduleReason}</div>
                          )}
                        </div>
                      </div>
                    )}

                    {selectedToken.isOverbooked && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-amber-900">
                        <div className="font-semibold">Overbooked Token</div>
                        <div className="mt-0.5">
                          {selectedToken.overbookReason || 'Issued beyond configured slot capacity.'}
                        </div>
                      </div>
                    )}

                    {selectedToken.isPriorityOverride && (
                      <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-indigo-900">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Priority Override
                        </div>
                        <div className="mt-0.5 space-y-0.5">
                          {selectedToken.priorityOverrideReason && (
                            <div>Reason: {selectedToken.priorityOverrideReason}</div>
                          )}
                          {(selectedToken.priorityOverrideBy || selectedToken.priorityOverrideAt) && (
                            <div>
                              {selectedToken.priorityOverrideBy
                                ? `By ${selectedToken.priorityOverrideBy}`
                                : 'Recorded'}
                              {selectedToken.priorityOverrideAt
                                ? ` · ${formatDateTimeIst(selectedToken.priorityOverrideAt)}`
                                : ''}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
