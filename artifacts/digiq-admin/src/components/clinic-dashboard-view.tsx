import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  Copy,
  DoorOpen,
  ExternalLink,
  Filter,
  Loader2,
  Network,
  Phone,
  Play,
  RefreshCw,
  Stethoscope,
  Ticket,
  TrendingUp,
  Tv,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import {
  buildWaitingRoomDisplayUrls,
  clinicApi,
  ClinicApiError,
  type ClinicBranch,
  type ClinicDashboardLiveQueue,
  type ClinicDashboardResponse,
  type ClinicMeResponse,
  type QueueSessionStatus,
} from '@/lib/clinic-api';
import { formatIsoDateShort } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

export interface OpenQueueSlotRequest {
  branchId: string | null;
  doctorId: string;
  date: string;
  slotId: string;
}

interface ClinicDashboardViewProps {
  me: ClinicMeResponse;
  branches: ClinicBranch[];
  onOpenQueueSlot: (selection: OpenQueueSlotRequest) => void;
  onOpenQueueTab: () => void;
  onJumpToDoctors: () => void;
}

const TOKEN_TREND_CONFIG = {
  qrOnline: {
    label: 'QR / Online',
    color: '#315CEB',
  },
  phoneWalkIn: {
    label: 'Phone / Walk-in',
    color: '#12BFD0',
  },
} satisfies ChartConfig;

const WEEKLY_CAPACITY_CONFIG = {
  capacity: {
    label: 'Patient Capacity',
    color: '#315CEB',
  },
  slots: {
    label: 'Weekly Slots',
    color: '#0B8E9B',
  },
} satisfies ChartConfig;

const GROUP_COMPARISON_CONFIG = {
  weeklyCapacity: {
    label: 'Weekly Capacity',
    color: '#315CEB',
  },
  totalTokens: {
    label: 'Tokens Generated',
    color: '#12BFD0',
  },
} satisfies ChartConfig;

const SESSION_TONE: Record<QueueSessionStatus, { label: string; tone: Tone }> = {
  active: { label: 'Queue Active', tone: 'active' },
  paused: { label: 'Paused', tone: 'warning' },
  stopped: { label: 'Stopped', tone: 'failure' },
  ended: { label: 'Ended', tone: 'expired' },
};

const GROUP_LIVE_TONE: Record<
  'in_consultation' | 'waiting' | 'paused' | 'stopped' | 'idle',
  Tone
> = {
  in_consultation: 'info',
  waiting: 'teal',
  paused: 'warning',
  stopped: 'failure',
  idle: 'expired',
};

export function ClinicDashboardView({
  me,
  branches,
  onOpenQueueSlot,
  onOpenQueueTab,
  onJumpToDoctors,
}: ClinicDashboardViewProps) {
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);
  const showGroupFeatures = isGroup && !isBranchSession;

  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [dashboard, setDashboard] = useState<ClinicDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedLiveKey, setSelectedLiveKey] = useState<string>('');
  const [actioningTokenId, setActioningTokenId] = useState<string | null>(null);

  const loadDashboard = useCallback(
    async (opts?: { silent?: boolean; branchOverride?: string }) => {
      const targetBranch = opts?.branchOverride ?? selectedBranchId;
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await clinicApi.getDashboard(
          showGroupFeatures && targetBranch !== 'all' ? targetBranch : null,
        );
        setDashboard(res);
      } catch (err) {
        setError(
          err instanceof ClinicApiError
            ? err.message
            : 'Unable to load clinic dashboard metrics.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [selectedBranchId, showGroupFeatures],
  );

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Keep selected live queue card valid when data refreshes
  const liveQueues = dashboard?.liveQueues ?? [];
  useEffect(() => {
    if (liveQueues.length === 0) {
      setSelectedLiveKey('');
      return;
    }
    if (!liveQueues.some((q) => q.key === selectedLiveKey)) {
      setSelectedLiveKey(liveQueues[0].key);
    }
  }, [liveQueues, selectedLiveKey]);

  const activeLiveQueue: ClinicDashboardLiveQueue | null = useMemo(() => {
    if (liveQueues.length === 0) return null;
    return liveQueues.find((q) => q.key === selectedLiveKey) ?? liveQueues[0];
  }, [liveQueues, selectedLiveKey]);

  async function handleQuickTokenAction(
    tokenId: string,
    action: 'arrived' | 'start_consultation' | 'complete',
  ) {
    setActioningTokenId(tokenId);
    try {
      const res = await clinicApi.performTokenAction(tokenId, { action });
      toast({
        title: 'Queue updated',
        description: res.message,
      });
      await loadDashboard({ silent: true });
    } catch (err) {
      toast({
        title: 'Action failed',
        description: err instanceof Error ? err.message : 'Unable to update token status.',
        variant: 'destructive',
      });
    } finally {
      setActioningTokenId(null);
    }
  }

  const kpis = dashboard?.kpis;
  const scope = dashboard?.scope;
  const tokenTrends = dashboard?.tokenTrends ?? [];
  const weeklyCapacity = dashboard?.weeklyCapacity ?? [];
  const groupClinics = dashboard?.groupClinics ?? [];

  const hasAnyTrendTokens = useMemo(
    () => tokenTrends.some((p) => p.total > 0),
    [tokenTrends],
  );
  const total7DayTokens = useMemo(
    () => tokenTrends.reduce((sum, p) => sum + p.total, 0),
    [tokenTrends],
  );
  const total7DayQr = useMemo(
    () => tokenTrends.reduce((sum, p) => sum + p.qrOnline, 0),
    [tokenTrends],
  );
  const total7DayManual = useMemo(
    () => tokenTrends.reduce((sum, p) => sum + p.phoneWalkIn, 0),
    [tokenTrends],
  );

  const hasAnyWeeklySlots = useMemo(
    () => weeklyCapacity.some((p) => p.slots > 0),
    [weeklyCapacity],
  );

  const groupChartData = useMemo(
    () =>
      groupClinics.map((c) => ({
        branchId: c.branchId,
        name:
          c.branchName.length > 18
            ? `${c.branchName.slice(0, 16).trim()}…`
            : c.branchName,
        fullName: c.branchName,
        weeklyCapacity: c.weeklyCapacity,
        totalTokens: c.totalTokens,
        todayTokens: c.todayTokens,
      })),
    [groupClinics],
  );

  const tvBranchScope = isBranchSession && me.branch
    ? me.branch.id
    : showGroupFeatures && selectedBranchId !== 'all'
      ? selectedBranchId
      : null;

  const tvDisplayUrls = useMemo(
    () => buildWaitingRoomDisplayUrls(me.clinic.slug, tvBranchScope),
    [me.clinic.slug, tvBranchScope],
  );

  async function handleCopyTvDisplayLink() {
    try {
      await navigator.clipboard.writeText(tvDisplayUrls.fullUrl);
      toast({
        title: 'Waiting Room Display link copied',
        description: 'Open this URL on a waiting-room TV or lobby monitor.',
      });
    } catch {
      toast({
        title: 'Display link ready',
        description: tvDisplayUrls.fullUrl,
      });
    }
  }

  return (
    <div className="space-y-6" data-testid="clinic-dashboard-view">
      {/* Top Operational Toolbar & Group Branch Filter */}
      <div className="portal-glass-panel flex flex-col gap-3 rounded-2xl px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#EAF3FF] to-[#E3F8FA] text-[#172C83] ring-1 ring-white">
            <Activity className="h-4 w-4" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-extrabold text-[#172B4D]">
                {showGroupFeatures && selectedBranchId !== 'all' && scope?.selectedBranchName
                  ? `${scope.selectedBranchName} — Live Overview`
                  : showGroupFeatures
                    ? 'Clinic Group — Live Operations Dashboard'
                    : isBranchSession && me.branch
                      ? `${me.branch.branchName} — Live Operations Dashboard`
                      : `${me.clinic.clinicName} — Live Operations Dashboard`}
              </h2>
              {scope && (
                <span className="inline-flex items-center gap-1 rounded-full border border-white/80 bg-white/75 px-2.5 py-0.5 text-[11px] font-semibold text-[#4A5975]">
                  <Clock className="h-3 w-3 text-[#315CEB]" />
                  {scope.todayDayOfWeek}, {formatIsoDateShort(scope.todayDate)} · {scope.currentTimeDisplay} IST
                </span>
              )}
            </div>
            <p className="text-xs text-[#64748B]">
              Real-time slot capacity, active queue tokens, and 7-day booking analytics.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showGroupFeatures && branches.length > 0 && (
            <div className="flex items-center gap-1.5" data-testid="dashboard-branch-filter">
              <Filter className="h-3.5 w-3.5 text-[#718096]" />
              <Select
                value={selectedBranchId}
                onValueChange={(val) => setSelectedBranchId(val)}
              >
                <SelectTrigger
                  className="portal-glass-input h-9 w-[220px] rounded-xl text-xs font-semibold text-[#172B4D]"
                  data-testid="select-dashboard-branch"
                >
                  <SelectValue placeholder="All Clinics (Group)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Clinics ({branches.length})</SelectItem>
                  {branches.map((br) => (
                    <SelectItem key={br.id} value={br.id}>
                      {br.branchName} {br.city ? `· ${br.city}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <a
            href={tvDisplayUrls.relativeHref}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-[#E8FAFC] px-3 text-xs font-bold text-[#0A7D8C] transition-colors hover:bg-[#D8F5F8]"
            data-testid="link-dashboard-waiting-room-display"
          >
            <Tv className="h-3.5 w-3.5" />
            Waiting Room Display
            <ExternalLink className="h-3 w-3 opacity-80" />
          </a>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleCopyTvDisplayLink}
            title="Copy Waiting Room Display URL"
            className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
            data-testid="button-dashboard-copy-tv-link"
          >
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            Copy TV Link
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || refreshing}
            onClick={() => loadDashboard({ silent: true })}
            className="h-9 rounded-xl border-white/85 bg-white/75 text-xs font-semibold text-[#172C83] hover:bg-white"
            data-testid="button-dashboard-refresh"
          >
            <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <Panel>
          <ErrorState message={error} onRetry={() => loadDashboard()} />
        </Panel>
      ) : (
        <>
          {/* KPI Cards Grid */}
          <section
            className={cn(
              'grid gap-4 sm:grid-cols-2',
              showGroupFeatures ? 'lg:grid-cols-5' : 'lg:grid-cols-4',
            )}
            data-testid="dashboard-kpi-grid"
          >
            {showGroupFeatures && (
              <StatCard
                label="Total Clinics"
                value={kpis?.totalClinics ?? branches.length}
                hint={`${kpis?.activeClinics ?? 0} active clinic${(kpis?.activeClinics ?? 0) === 1 ? '' : 's'}`}
                accent="linear-gradient(135deg, #172C83, #315CEB)"
                icon={<Network className="h-4.5 w-4.5" />}
                loading={loading}
                testId="kpi-total-clinics"
              />
            )}
            <StatCard
              label={isBranchSession ? 'Mapped Doctors' : 'Total Doctors'}
              value={kpis?.totalDoctors ?? 0}
              hint={`${kpis?.activeDoctors ?? 0} active on patient QR`}
              accent="linear-gradient(135deg, #172C83, #315CEB)"
              icon={<Stethoscope className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-total-doctors"
            />
            <StatCard
              label="Total Weekly Slots"
              value={kpis?.totalWeeklySlots ?? 0}
              hint={`${kpis?.todaySlots ?? 0} slot${(kpis?.todaySlots ?? 0) === 1 ? '' : 's'} scheduled today`}
              accent="linear-gradient(135deg, #315CEB, #087DE5)"
              icon={<CalendarClock className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-weekly-slots"
            />
            <StatCard
              label="Patients Capacity"
              value={kpis?.totalPatientsCapacity ?? 0}
              hint={`${kpis?.todayPatientsCapacity ?? 0} spots today · weekly max`}
              accent="linear-gradient(135deg, #087DE5, #12BFD0)"
              icon={<Users className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-patients-capacity"
            />
            <StatCard
              label="Tokens Generated"
              value={kpis?.totalTokensGenerated ?? 0}
              hint={`${kpis?.todayTokensGenerated ?? 0} today · ${kpis?.todayCompletedTokens ?? 0} completed`}
              accent="linear-gradient(135deg, #0B8E9B, #12BFD0)"
              icon={<Ticket className="h-4.5 w-4.5" />}
              loading={loading}
              testId="kpi-tokens-generated"
            />
          </section>

          {/* Direct Queue Access Panel */}
          <Panel
            title="Direct Queue Access"
            subtitle="Live view of today's active slot, current token in consultation, and next waiting patient."
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {activeLiveQueue && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      onOpenQueueSlot({
                        branchId: activeLiveQueue.branchId,
                        doctorId: activeLiveQueue.doctorId,
                        date: activeLiveQueue.bookingDate,
                        slotId: activeLiveQueue.slot.id,
                      })
                    }
                    className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95"
                    data-testid="button-open-slot-in-queue"
                  >
                    Open in Queue Management
                    <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            }
          >
            <div className="p-5" data-testid="dashboard-direct-queue-panel">
              {loading ? (
                <div className="grid gap-4 md:grid-cols-3">
                  <Skeleton className="h-44 rounded-2xl" />
                  <Skeleton className="h-44 rounded-2xl" />
                  <Skeleton className="h-44 rounded-2xl" />
                </div>
              ) : !activeLiveQueue ? (
                <div className="py-2">
                  <EmptyState
                    icon={<CalendarClock className="h-5 w-5" />}
                    title="No active slots scheduled for today"
                    description="Configure weekly slots on your doctors or open Queue Management to inspect upcoming days."
                  />
                  <div className="flex flex-wrap justify-center gap-2 pb-4">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onOpenQueueTab}
                      className="rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                    >
                      Open Queue Management
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onJumpToDoctors}
                      className="rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#4A5975]"
                    >
                      Manage Doctors & Slots
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Doctor / Room / Slot Switcher Strip for all OPDs today */}
                  {liveQueues.length >= 1 && (
                    <div
                      className="flex flex-wrap items-center gap-2 border-b border-[#EEF3FB] pb-3.5"
                      data-testid="live-queue-switcher"
                    >
                      <span className="mr-1 text-[11px] font-bold uppercase tracking-wider text-[#718096]">
                        OPDs Today ({liveQueues.length}):
                      </span>
                      {liveQueues.map((item) => {
                        const isSelected = item.key === activeLiveQueue.key;
                        const roomLabel = item.room?.roomName || item.slot.roomName;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => setSelectedLiveKey(item.key)}
                            className={cn(
                              'inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-left text-xs font-semibold transition-all',
                              isSelected
                                ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] shadow-sm'
                                : 'border-[#E2EAF7] bg-[#F8FAFE] text-[#4A5975] hover:border-[#C5D6F2] hover:bg-white',
                            )}
                            data-testid={`live-queue-pill-${item.slot.id}`}
                          >
                            <span
                              className={cn(
                                'h-2 w-2 shrink-0 rounded-full',
                                item.currentToken
                                  ? 'bg-indigo-600'
                                  : item.waitingCount > 0
                                    ? 'bg-emerald-500'
                                    : 'bg-slate-300',
                              )}
                            />
                            {roomLabel && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-extrabold text-[#172C83] ring-1 ring-[#D4E2F8]">
                                <DoorOpen className="h-2.5 w-2.5 text-[#315CEB]" />
                                {roomLabel}
                              </span>
                            )}
                            <span className="max-w-[150px] truncate">{item.doctorName}</span>
                            <span className="text-[10px] font-normal text-[#718096]">
                              {item.slot.startTime}–{item.slot.endTime}
                            </span>
                            {showGroupFeatures && item.branchName && (
                              <span className="rounded-md bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold text-[#315CEB]">
                                {item.branchName}
                              </span>
                            )}
                            {item.currentToken && (
                              <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-indigo-800">
                                {item.currentToken.tokenCode}
                              </span>
                            )}
                            <span className="font-mono text-[10px] text-[#718096]">
                              {item.waitingCount}w
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* 3-Column Live Snapshot: Current Slot | Current Token | Next Token */}
                  <div className="grid gap-4 lg:grid-cols-3">
                    {/* Card 1: Current Slot */}
                    <div
                      className="portal-glass-tile portal-glass-hover flex flex-col justify-between rounded-2xl p-4"
                      data-testid="card-current-slot"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-[#315CEB]">
                            Current Slot
                          </span>
                          <StatusPill
                            tone={
                              activeLiveQueue.slot.isUnavailable
                                ? 'failure'
                                : SESSION_TONE[activeLiveQueue.session.status].tone
                            }
                          >
                            {activeLiveQueue.slot.isUnavailable
                              ? 'Unavailable'
                              : SESSION_TONE[activeLiveQueue.session.status].label}
                          </StatusPill>
                        </div>

                        <div className="mt-2.5 text-lg font-extrabold tracking-tight text-[#172B4D]">
                          {activeLiveQueue.slot.timeRangeDisplay}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[#4A5975]">
                          <span className="font-bold text-[#172B4D]">
                            {activeLiveQueue.doctorName}
                          </span>
                          <span>·</span>
                          <span>{activeLiveQueue.specialization}</span>
                        </div>
                        {(activeLiveQueue.room?.roomName || activeLiveQueue.slot.roomName) && (
                          <div
                            className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-[#EAF3FF] px-2 py-0.5 text-[11px] font-bold text-[#172C83]"
                            data-testid="dashboard-current-slot-room"
                          >
                            <DoorOpen className="h-3 w-3 text-[#315CEB]" />
                            {activeLiveQueue.room?.roomName || activeLiveQueue.slot.roomName}
                          </div>
                        )}
                        {activeLiveQueue.branchName && (
                          <div className="mt-1 ml-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#315CEB]">
                            <Building2 className="h-3 w-3" />
                            {activeLiveQueue.branchName}
                          </div>
                        )}
                        {activeLiveQueue.slot.label && (
                          <div className="mt-1.5 inline-block rounded-md bg-[#EAF3FF] px-2 py-0.5 text-[11px] font-semibold text-[#172C83]">
                            {activeLiveQueue.slot.label}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 space-y-2 border-t border-[#E8EEF8] pt-3">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[#718096]">Slot Utilization</span>
                          <span className="font-mono font-bold text-[#172B4D]">
                            {activeLiveQueue.bookedCount} / {activeLiveQueue.slot.totalSpots} spots
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[#E8EEF8]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#12BFD0] transition-all"
                            style={{
                              width: `${
                                activeLiveQueue.slot.totalSpots > 0
                                  ? Math.min(
                                      100,
                                      Math.round(
                                        (activeLiveQueue.bookedCount /
                                          activeLiveQueue.slot.totalSpots) *
                                          100,
                                      ),
                                    )
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-[#718096]">
                          <span>
                            Waiting:{' '}
                            <strong className="text-[#172B4D]">{activeLiveQueue.waitingCount}</strong>
                            {activeLiveQueue.arrivedCount > 0 && (
                              <span className="text-emerald-700">
                                {' '}
                                ({activeLiveQueue.arrivedCount} arrived)
                              </span>
                            )}
                          </span>
                          <span>
                            Done:{' '}
                            <strong className="text-[#172B4D]">{activeLiveQueue.completedCount}</strong>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Card 2: Current Token (In Consultation) */}
                    <div
                      className="portal-glass-hover flex flex-col justify-between rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/75 via-white/75 to-white/65 p-4 backdrop-blur-md"
                      data-testid="card-current-token"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                            Current Token
                          </span>
                          <StatusPill
                            tone={activeLiveQueue.currentToken ? 'info' : 'expired'}
                            dot={Boolean(activeLiveQueue.currentToken)}
                          >
                            {activeLiveQueue.currentToken ? 'In Consultation' : 'Idle'}
                          </StatusPill>
                        </div>

                        {activeLiveQueue.currentToken ? (
                          <div className="mt-2.5">
                            <div className="flex items-baseline gap-2.5">
                              <span
                                className="font-mono text-2xl font-extrabold text-[#172C83]"
                                data-testid="text-current-token-code"
                              >
                                {activeLiveQueue.currentToken.tokenCode}
                              </span>
                              <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-[#4A5975] ring-1 ring-indigo-200/70">
                                {activeLiveQueue.currentToken.bookingSourceLabel}
                              </span>
                            </div>
                            <div className="mt-1.5 text-sm font-bold text-[#172B4D]">
                              {activeLiveQueue.currentToken.patientName}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#718096]">
                              <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3" />
                                {activeLiveQueue.currentToken.patientPhone}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                Est. {activeLiveQueue.currentToken.tentativeTimeDisplay}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-4 text-xs text-[#718096]">
                            No patient is currently inside consultation for this slot.
                          </div>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-indigo-100 pt-3">
                        {activeLiveQueue.currentToken ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={actioningTokenId === activeLiveQueue.currentToken.id}
                            onClick={() =>
                              handleQuickTokenAction(activeLiveQueue.currentToken!.id, 'complete')
                            }
                            className="h-8 flex-1 rounded-xl bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-700"
                            data-testid="button-dashboard-complete-current"
                          >
                            {actioningTokenId === activeLiveQueue.currentToken.id ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                            )}
                            Complete Consultation
                          </Button>
                        ) : activeLiveQueue.nextToken ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={actioningTokenId === activeLiveQueue.nextToken.id}
                            onClick={() =>
                              handleQuickTokenAction(
                                activeLiveQueue.nextToken!.id,
                                'start_consultation',
                              )
                            }
                            className="h-8 flex-1 rounded-xl bg-[#172C83] text-xs font-semibold text-white hover:bg-[#1E3A9F]"
                            data-testid="button-dashboard-call-next"
                          >
                            {actioningTokenId === activeLiveQueue.nextToken.id ? (
                              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="mr-1.5 h-3.5 w-3.5" />
                            )}
                            Call Next ({activeLiveQueue.nextToken.tokenCode})
                          </Button>
                        ) : (
                          <span className="text-[11px] font-medium text-[#718096]">
                            Waiting for new bookings in this slot
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Card 3: Next Token (Up Next) */}
                    <div
                      className="portal-glass-hover flex flex-col justify-between rounded-2xl border border-teal-200/85 bg-gradient-to-br from-[#E6FAFC]/80 via-white/75 to-white/65 p-4 backdrop-blur-md"
                      data-testid="card-next-token"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-[#0B8E9B]">
                            Next Token
                          </span>
                          {activeLiveQueue.nextToken ? (
                            <StatusPill
                              tone={
                                activeLiveQueue.nextToken.status === 'checked_in'
                                  ? 'active'
                                  : activeLiveQueue.nextToken.status === 'missed'
                                    ? 'warning'
                                    : 'teal'
                              }
                            >
                              {activeLiveQueue.nextToken.status === 'checked_in'
                                ? 'Arrived'
                                : activeLiveQueue.nextToken.status === 'missed'
                                  ? 'Missed'
                                  : 'Booked'}
                            </StatusPill>
                          ) : (
                            <StatusPill tone="expired" dot={false}>
                              Queue Clear
                            </StatusPill>
                          )}
                        </div>

                        {activeLiveQueue.nextToken ? (
                          <div className="mt-2.5">
                            <div className="flex items-baseline gap-2.5">
                              <span
                                className="font-mono text-2xl font-extrabold text-[#0B8E9B]"
                                data-testid="text-next-token-code"
                              >
                                {activeLiveQueue.nextToken.tokenCode}
                              </span>
                              <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-[#4A5975] ring-1 ring-teal-200/70">
                                {activeLiveQueue.nextToken.bookingSourceLabel}
                              </span>
                            </div>
                            <div className="mt-1.5 text-sm font-bold text-[#172B4D]">
                              {activeLiveQueue.nextToken.patientName}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#718096]">
                              <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3" />
                                {activeLiveQueue.nextToken.patientPhone}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                Est. {activeLiveQueue.nextToken.tentativeTimeDisplay}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-4 text-xs text-[#718096]">
                            No waiting patients remaining in this slot queue.
                          </div>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-teal-100 pt-3">
                        {activeLiveQueue.nextToken ? (
                          <>
                            {activeLiveQueue.nextToken.status !== 'checked_in' && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={actioningTokenId === activeLiveQueue.nextToken.id}
                                onClick={() =>
                                  handleQuickTokenAction(activeLiveQueue.nextToken!.id, 'arrived')
                                }
                                className="h-8 flex-1 rounded-xl border-sky-200 bg-sky-50/60 text-xs font-semibold text-sky-800 hover:bg-sky-100"
                                data-testid="button-dashboard-mark-arrived"
                              >
                                <UserCheck className="mr-1.5 h-3.5 w-3.5" />
                                Arrived
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              disabled={actioningTokenId === activeLiveQueue.nextToken.id}
                              onClick={() =>
                                handleQuickTokenAction(
                                  activeLiveQueue.nextToken!.id,
                                  'start_consultation',
                                )
                              }
                              className="h-8 flex-1 rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-xs font-semibold text-white hover:opacity-95"
                              data-testid="button-dashboard-start-next"
                            >
                              {actioningTokenId === activeLiveQueue.nextToken.id ? (
                                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Play className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              Start
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              onOpenQueueSlot({
                                branchId: activeLiveQueue.branchId,
                                doctorId: activeLiveQueue.doctorId,
                                date: activeLiveQueue.bookingDate,
                                slotId: activeLiveQueue.slot.id,
                              })
                            }
                            className="h-8 w-full rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                          >
                            Register Walk-in / Phone Token
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </Panel>

          {/* Analytics Graphs Row: 7-Day Token Trend & Weekly Capacity Mon-Sun */}
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Graph 1: 7-Day Token Generation Trend */}
            <Panel
              title="Token Generation Trend (Last 7 Days)"
              subtitle="Daily bookings split by QR / Online vs. Phone / Walk-in channels."
              actions={
                !loading && (
                  <div className="flex items-center gap-2 text-[11px] font-semibold text-[#4A5975]">
                    <span className="rounded-lg bg-[#EAF0FE] px-2 py-1 text-[#172C83]">
                      {total7DayTokens} total
                    </span>
                    <span className="hidden rounded-lg bg-[#F4F7FC] px-2 py-1 sm:inline">
                      {total7DayQr} QR · {total7DayManual} Desk
                    </span>
                  </div>
                )
              }
            >
              <div className="p-5" data-testid="chart-token-trends">
                {loading ? (
                  <Skeleton className="h-[260px] w-full rounded-xl" />
                ) : !hasAnyTrendTokens ? (
                  <EmptyState
                    icon={<TrendingUp className="h-5 w-5" />}
                    title="No tokens generated in the last 7 days"
                    description="As patients book via QR codes or your desk issues walk-in tokens, daily volume will appear here."
                  />
                ) : (
                  <ChartContainer config={TOKEN_TREND_CONFIG} className="h-[260px] w-full">
                    <BarChart
                      data={tokenTrends}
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
                        dataKey="qrOnline"
                        stackId="tokens"
                        fill="var(--color-qrOnline)"
                        radius={[0, 0, 4, 4]}
                        maxBarSize={36}
                      />
                      <Bar
                        dataKey="phoneWalkIn"
                        stackId="tokens"
                        fill="var(--color-phoneWalkIn)"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={36}
                      />
                    </BarChart>
                  </ChartContainer>
                )}
              </div>
            </Panel>

            {/* Graph 2: Weekly Slots & Patient Capacity (Mon-Sun) */}
            <Panel
              title="Weekly Slots & Patient Capacity (Mon–Sun)"
              subtitle="Scheduled consultation spots and active slots per day of the week."
              actions={
                !loading && kpis && (
                  <span className="rounded-lg bg-[#E3F8FA] px-2.5 py-1 text-[11px] font-semibold text-[#0B8E9B]">
                    {kpis.totalPatientsCapacity} spots / week
                  </span>
                )
              }
            >
              <div className="p-5" data-testid="chart-weekly-capacity">
                {loading ? (
                  <Skeleton className="h-[260px] w-full rounded-xl" />
                ) : !hasAnyWeeklySlots ? (
                  <EmptyState
                    icon={<BarChart3 className="h-5 w-5" />}
                    title="No weekly slots configured yet"
                    description="Add doctor schedules to see patient capacity and slot coverage across Monday through Sunday."
                  />
                ) : (
                  <ChartContainer config={WEEKLY_CAPACITY_CONFIG} className="h-[260px] w-full">
                    <ComposedChart
                      data={weeklyCapacity}
                      margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                    >
                      <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                      <XAxis
                        dataKey="day"
                        tickLine={false}
                        axisLine={false}
                        tickMargin={8}
                        fontSize={11}
                      />
                      <YAxis
                        yAxisId="left"
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        fontSize={11}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        allowDecimals={false}
                        tickLine={false}
                        axisLine={false}
                        fontSize={11}
                      />
                      <ChartTooltip content={<ChartTooltipContent />} />
                      <ChartLegend content={<ChartLegendContent />} />
                      <Bar
                        yAxisId="left"
                        dataKey="capacity"
                        fill="var(--color-capacity)"
                        radius={[6, 6, 0, 0]}
                        maxBarSize={36}
                      >
                        {weeklyCapacity.map((entry) => (
                          <Cell
                            key={entry.day}
                            fill={entry.isToday ? '#172C83' : '#315CEB'}
                            fillOpacity={entry.isToday ? 1 : 0.8}
                          />
                        ))}
                      </Bar>
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="slots"
                        stroke="var(--color-slots)"
                        strokeWidth={2.5}
                        dot={{ r: 4, fill: '#0B8E9B' }}
                        activeDot={{ r: 6 }}
                      />
                    </ComposedChart>
                  </ChartContainer>
                )}
              </div>
            </Panel>
          </div>

          {/* Group Clinic Comparison Chart & Breakdown Table (Clinic Group Admins Only) */}
          {showGroupFeatures && (
            <div className="space-y-6" data-testid="dashboard-group-section">
              <Panel
                title="Per-Clinic Capacity vs. Tokens Generated"
                subtitle="Compare weekly patient capacity against total tokens generated across every clinic in your group."
              >
                <div className="p-5" data-testid="chart-group-comparison">
                  {loading ? (
                    <Skeleton className="h-[260px] w-full rounded-xl" />
                  ) : groupClinics.length === 0 ? (
                    <EmptyState
                      icon={<Network className="h-5 w-5" />}
                      title="No clinics added to this group yet"
                      description="Add clinic branches from the Clinics & Logins tab to compare capacity and token volume."
                    />
                  ) : (
                    <ChartContainer
                      config={GROUP_COMPARISON_CONFIG}
                      className="h-[260px] w-full"
                    >
                      <BarChart
                        data={groupChartData}
                        margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
                      >
                        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#E6ECF7" />
                        <XAxis
                          dataKey="name"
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
                          dataKey="weeklyCapacity"
                          fill="var(--color-weeklyCapacity)"
                          radius={[6, 6, 0, 0]}
                          maxBarSize={32}
                        />
                        <Bar
                          dataKey="totalTokens"
                          fill="var(--color-totalTokens)"
                          radius={[6, 6, 0, 0]}
                          maxBarSize={32}
                        />
                      </BarChart>
                    </ChartContainer>
                  )}
                </div>
              </Panel>

              <Panel
                title="Group Clinic Performance Breakdown"
                subtitle="Doctors, weekly slots, patient capacity, token volume, and live queue status by clinic."
                actions={
                  selectedBranchId !== 'all' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedBranchId('all')}
                      className="h-8 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                    >
                      Show All Clinics
                    </Button>
                  )
                }
              >
                {loading ? (
                  <div className="p-5">
                    <Skeleton className="h-40 w-full rounded-xl" />
                  </div>
                ) : groupClinics.length === 0 ? (
                  <EmptyState
                    icon={<Building2 className="h-5 w-5" />}
                    title="No group clinics configured"
                    description="Create branches to monitor per-clinic operations from your group dashboard."
                  />
                ) : (
                  <div className="overflow-x-auto" data-testid="table-group-clinics">
                    <table className="w-full border-collapse">
                      <thead>
                        <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                          <th className={th}>Clinic / Branch</th>
                          <th className={th}>Doctors</th>
                          <th className={th}>Weekly Slots</th>
                          <th className={th}>Patient Capacity</th>
                          <th className={th}>Tokens Generated</th>
                          <th className={th}>Live Queue Status</th>
                          <th className={cn(th, 'text-right')}>Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF3FB]">
                        {groupClinics.map((row) => {
                          const isFiltered = selectedBranchId === row.branchId;
                          return (
                            <tr
                              key={row.branchId}
                              className={cn(
                                'transition-colors hover:bg-[#F8FBFF]',
                                isFiltered && 'bg-[#EAF3FF]/45',
                              )}
                              data-testid={`group-clinic-row-${row.branchId}`}
                            >
                              <td className={td}>
                                <div className="flex items-center gap-2">
                                  <div>
                                    <div className="flex items-center gap-1.5 font-bold text-[#172B4D]">
                                      <span>{row.branchName}</span>
                                      {row.isPrimary && (
                                        <span className="rounded-full bg-[#EAF3FF] px-2 py-0.5 text-[10px] font-bold uppercase text-[#172C83]">
                                          Primary
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[11px] text-[#718096]">
                                      {row.city}
                                      {row.branchCode ? ` · ${row.branchCode}` : ''}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className={td}>
                                <span className="font-mono font-bold text-[#172B4D]">
                                  {row.doctorCount}
                                </span>
                                <span className="ml-1 text-[11px] text-[#718096]">
                                  ({row.activeDoctorCount} active)
                                </span>
                              </td>
                              <td className={td}>
                                <span className="font-mono font-bold text-[#172B4D]">
                                  {row.weeklySlots}
                                </span>
                                <span className="ml-1 text-[11px] text-[#718096]">
                                  ({row.todaySlots} today)
                                </span>
                              </td>
                              <td className={td}>
                                <span className="font-mono font-bold text-[#172B4D]">
                                  {row.weeklyCapacity}
                                </span>
                                <span className="ml-1 text-[11px] text-[#718096]">
                                  ({row.todayCapacity} today)
                                </span>
                              </td>
                              <td className={td}>
                                <span className="font-mono font-bold text-[#172B4D]">
                                  {row.totalTokens}
                                </span>
                                <span className="ml-1 text-[11px] text-[#718096]">
                                  ({row.todayTokens} today)
                                </span>
                              </td>
                              <td className={td}>
                                <StatusPill tone={GROUP_LIVE_TONE[row.liveStatus]}>
                                  {row.liveStatusLabel}
                                </StatusPill>
                              </td>
                              <td className={cn(td, 'text-right')}>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    setSelectedBranchId(isFiltered ? 'all' : row.branchId)
                                  }
                                  className="h-8 rounded-lg border-[#DCE6F7] text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                                  data-testid={`button-filter-branch-${row.branchId}`}
                                >
                                  {isFiltered ? (
                                    'All Clinics'
                                  ) : (
                                    <>
                                      Inspect
                                      <ExternalLink className="ml-1 h-3 w-3" />
                                    </>
                                  )}
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          )}
        </>
      )}
    </div>
  );
}
