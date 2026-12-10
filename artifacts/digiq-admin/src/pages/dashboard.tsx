import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { useGetDashboardSummary } from '@workspace/api-client-react';
import {
  Activity,
  AlertOctagon,
  ArrowUpRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  Gauge,
  Hourglass,
  LifeBuoy,
  Lock,
  LogIn,
  MapPin,
  MonitorSmartphone,
  Phone,
  QrCode,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Star,
  Stethoscope,
  Ticket,
  Timer,
  TrendingUp,
  UserCheck,
} from 'lucide-react';
import {
  Area,
  AreaChart,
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
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
  TableSkeleton,
  td,
  th,
} from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, fmtDateTime, fmtRelative, humanize } from '@/lib/auth';
import type { AdminModuleKey } from '@/lib/admin-rbac';
import { fetchAdminFeedbackSummary } from '@/lib/feedback-api';

const TREND_CHART_CONFIG = {
  total: {
    label: 'Total Tokens',
    color: '#315CEB',
  },
  completed: {
    label: 'Completed',
    color: '#10B981',
  },
} satisfies ChartConfig;

const CHANNEL_COLORS: Record<string, string> = {
  qr: '#315CEB',
  portal: '#12BFD0',
  walk_in: '#F59E0B',
  phone: '#8B5CF6',
};

const CHANNEL_CHART_CONFIG = {
  qr: { label: 'QR Scan', color: CHANNEL_COLORS.qr },
  portal: { label: 'Online Portal', color: CHANNEL_COLORS.portal },
  walk_in: { label: 'Walk-in', color: CHANNEL_COLORS.walk_in },
  phone: { label: 'Phone', color: CHANNEL_COLORS.phone },
} satisfies ChartConfig;

const QUICK_ACTIONS: Array<{
  href: string;
  label: string;
  description: string;
  icon: typeof Building2;
  moduleKey: AdminModuleKey;
  accent: string;
  testId: string;
}> = [
  {
    href: '/clinics',
    label: 'Clinics',
    description: 'Manage & approve clinics',
    icon: Building2,
    moduleKey: 'clinics',
    accent: 'from-[#315CEB] to-[#087DE5]',
    testId: 'link-quick-clinics',
  },
  {
    href: '/reports-analytics',
    label: 'Reports & Analytics',
    description: 'Platform trends & exports',
    icon: BarChart3,
    moduleKey: 'reports_analytics',
    accent: 'from-[#087DE5] to-[#12BFD0]',
    testId: 'link-quick-reports',
  },
  {
    href: '/support-tickets',
    label: 'Support Tickets',
    description: 'Clinic & patient helpdesk',
    icon: LifeBuoy,
    moduleKey: 'support_tickets',
    accent: 'from-[#D97706] to-[#F59E0B]',
    testId: 'link-quick-support',
  },
  {
    href: '/audit-logs',
    label: 'Audit Logs',
    description: 'Security & admin trail',
    icon: ScrollText,
    moduleKey: 'audit_logs',
    accent: 'from-[#172C83] to-[#315CEB]',
    testId: 'link-quick-audit',
  },
  {
    href: '/sessions',
    label: 'Sessions',
    description: 'Active admin devices',
    icon: MonitorSmartphone,
    moduleKey: 'sessions',
    accent: 'from-[#0F766E] to-[#12BFD0]',
    testId: 'link-quick-sessions',
  },
];

export default function DashboardPage() {
  const { admin, isSuperAdmin, can } = useAdminPermission();
  const { data, isLoading, isFetching, isError, error, refetch } =
    useGetDashboardSummary();
  const feedbackSummaryQuery = useQuery({
    queryKey: ['admin-feedback-summary'],
    queryFn: fetchAdminFeedbackSummary,
    enabled: isSuperAdmin,
    staleTime: 30_000,
  });

  const first = admin?.user.name.split(' ')[0] ?? 'Admin';
  const ops = data?.operations;
  const feedbackSummary = feedbackSummaryQuery.data;

  const visibleQuickActions = QUICK_ACTIONS.filter((item) =>
    can(item.moduleKey, 'view'),
  );

  const hasTrendData = (ops?.tokensLast14DaysTotal ?? 0) > 0;
  const completionRate14d =
    ops && ops.tokensLast14DaysTotal > 0
      ? Math.round(
          (ops.tokensLast14DaysCompleted / ops.tokensLast14DaysTotal) * 100,
        )
      : 0;

  const channelMix = ops?.bookingChannelMix ?? [];
  const totalChannelBookings = channelMix.reduce((acc, c) => acc + c.count, 0);
  const nonZeroChannels = channelMix.filter((c) => c.count > 0);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations & Security Command Center"
        title={`Good to see you, ${first}`}
        description="Live platform health across clinics, doctors, queue throughput, pending approvals, and admin security posture."
        actions={
          <>
            {ops?.isScoped && (
              <span
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-[#EAF0FE] px-3 py-2 text-[12px] font-semibold text-[#172C83]"
                data-testid="badge-dashboard-scope"
              >
                <MapPin className="h-3.5 w-3.5 text-[#315CEB]" />
                Scoped view ({humanize(ops.scopeType)})
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                refetch();
                if (isSuperAdmin) feedbackSummaryQuery.refetch();
              }}
              disabled={isFetching || feedbackSummaryQuery.isFetching}
              data-testid="button-dashboard-refresh"
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-white px-4 py-2.5 text-[13px] font-semibold text-[#172C83] transition-colors hover:bg-[#F4F7FC] disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4 w-4 ${isFetching || feedbackSummaryQuery.isFetching ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
            {can('clinics', 'view') && (
              <Link
                href="/clinics"
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#172C83] px-4 py-2.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#10235D]"
                data-testid="link-header-clinics"
              >
                <Building2 className="h-4 w-4" />
                Manage Clinics
              </Link>
            )}
          </>
        }
      />

      {isError ? (
        <Panel>
          <ErrorState
            message={errorMessage(error)}
            onRetry={() => refetch()}
          />
        </Panel>
      ) : (
        <>
          {/* 1. Platform Operations Executive KPI Strip */}
          <section aria-label="Platform Operations KPIs">
            <div
              className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${
                isSuperAdmin ? 'lg:grid-cols-3 xl:grid-cols-5' : 'xl:grid-cols-4'
              }`}
            >
              {/* Clinics Card */}
              <div
                className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
                data-testid="card-kpi-clinics"
              >
                <div
                  className="absolute inset-x-0 top-0 h-[3px]"
                  style={{
                    background: 'linear-gradient(135deg,#172C83,#315CEB)',
                  }}
                />
                <div className="flex items-start justify-between">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
                    Clinics
                  </span>
                  <span
                    className="grid h-9 w-9 place-items-center rounded-xl text-white"
                    style={{
                      background: 'linear-gradient(135deg,#172C83,#315CEB)',
                    }}
                  >
                    <Building2 className="h-4 w-4" />
                  </span>
                </div>
                {isLoading ? (
                  <Skeleton className="mt-3 h-9 w-28" />
                ) : (
                  <div className="mt-2 flex items-baseline gap-2">
                    <span
                      className="font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                      data-testid="stat-active-clinics"
                    >
                      {ops?.activeClinics ?? 0}
                    </span>
                    <span
                      className="font-mono text-sm font-medium text-[#718096]"
                      data-testid="stat-total-clinics"
                    >
                      / {ops?.totalClinics ?? 0} total
                    </span>
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                  {isLoading ? (
                    <Skeleton className="h-5 w-36" />
                  ) : (
                    <>
                      <StatusPill
                        tone={(ops?.pendingClinics ?? 0) > 0 ? 'warning' : 'success'}
                        testId="badge-pending-clinics"
                      >
                        {ops?.pendingClinics ?? 0} pending approval
                      </StatusPill>
                      {(ops?.suspendedClinics ?? 0) > 0 && (
                        <span className="text-[11px] text-[#718096]">
                          · {ops?.suspendedClinics} suspended
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Doctors & Portal Adoption Card */}
              <div
                className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
                data-testid="card-kpi-doctors"
              >
                <div
                  className="absolute inset-x-0 top-0 h-[3px]"
                  style={{
                    background: 'linear-gradient(135deg,#087DE5,#12BFD0)',
                  }}
                />
                <div className="flex items-start justify-between">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
                    Active Doctors
                  </span>
                  <span
                    className="grid h-9 w-9 place-items-center rounded-xl text-white"
                    style={{
                      background: 'linear-gradient(135deg,#087DE5,#12BFD0)',
                    }}
                  >
                    <Stethoscope className="h-4 w-4" />
                  </span>
                </div>
                {isLoading ? (
                  <Skeleton className="mt-3 h-9 w-24" />
                ) : (
                  <div className="mt-2 flex items-baseline gap-2">
                    <span
                      className="font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                      data-testid="stat-active-doctors"
                    >
                      {ops?.activeDoctors ?? 0}
                    </span>
                    <span className="font-mono text-sm font-medium text-[#718096]">
                      / {ops?.totalDoctors ?? 0} total
                    </span>
                  </div>
                )}
                <div className="mt-2">
                  {isLoading ? (
                    <Skeleton className="h-5 w-40" />
                  ) : (
                    <>
                      <div className="flex items-center justify-between text-[11px] text-[#4A5975]">
                        <span className="inline-flex items-center gap-1 font-medium">
                          <UserCheck className="h-3.5 w-3.5 text-[#087DE5]" />
                          Portal adoption
                        </span>
                        <span
                          className="font-mono font-semibold text-[#172B4D]"
                          data-testid="stat-doctor-adoption"
                        >
                          {ops?.portalAdoptedDoctors ?? 0} ({ops?.portalAdoptionRate ?? 0}%)
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#EAF0FE]">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#087DE5] to-[#12BFD0] transition-all duration-300"
                          style={{
                            width: `${Math.min(100, Math.max(0, ops?.portalAdoptionRate ?? 0))}%`,
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Today's Tokens Card */}
              <div
                className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
                data-testid="card-kpi-tokens-today"
              >
                <div
                  className="absolute inset-x-0 top-0 h-[3px]"
                  style={{
                    background: 'linear-gradient(135deg,#059669,#10B981)',
                  }}
                />
                <div className="flex items-start justify-between">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
                    Today&apos;s Tokens
                  </span>
                  <span
                    className="grid h-9 w-9 place-items-center rounded-xl text-white"
                    style={{
                      background: 'linear-gradient(135deg,#059669,#10B981)',
                    }}
                  >
                    <Ticket className="h-4 w-4" />
                  </span>
                </div>
                {isLoading ? (
                  <Skeleton className="mt-3 h-9 w-24" />
                ) : (
                  <div
                    className="mt-2 font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                    data-testid="stat-tokens-today"
                  >
                    {ops?.tokensTodayTotal ?? 0}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                  {isLoading ? (
                    <Skeleton className="h-5 w-44" />
                  ) : (
                    <>
                      <span
                        className="rounded-md bg-emerald-50 px-2 py-0.5 text-emerald-700"
                        data-testid="stat-tokens-completed"
                      >
                        {ops?.tokensTodayCompleted ?? 0} done
                      </span>
                      <span
                        className="rounded-md bg-[#EAF0FE] px-2 py-0.5 text-[#315CEB]"
                        data-testid="stat-tokens-in-consult"
                      >
                        {ops?.tokensTodayInConsultation ?? 0} in consult
                      </span>
                      <span
                        className="rounded-md bg-amber-50 px-2 py-0.5 text-amber-700"
                        data-testid="stat-tokens-waiting"
                      >
                        {ops?.tokensTodayWaiting ?? 0} waiting
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Open Support Tickets Card */}
              <div
                className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
                data-testid="card-kpi-support"
              >
                <div
                  className="absolute inset-x-0 top-0 h-[3px]"
                  style={{
                    background: 'linear-gradient(135deg,#D97706,#F59E0B)',
                  }}
                />
                <div className="flex items-start justify-between">
                  <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
                    Open Support Tickets
                  </span>
                  <span
                    className="grid h-9 w-9 place-items-center rounded-xl text-white"
                    style={{
                      background: 'linear-gradient(135deg,#D97706,#F59E0B)',
                    }}
                  >
                    <LifeBuoy className="h-4 w-4" />
                  </span>
                </div>
                {isLoading ? (
                  <Skeleton className="mt-3 h-9 w-20" />
                ) : (
                  <div
                    className="mt-2 font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                    data-testid="stat-open-tickets"
                  >
                    {ops?.openSupportTickets ?? 0}
                  </div>
                )}
                <div className="mt-2 flex items-center justify-between gap-2 text-xs text-[#718096]">
                  {isLoading ? (
                    <Skeleton className="h-4 w-36" />
                  ) : (
                    <>
                      <span>
                        {ops?.unrepliedSupportTickets ?? 0} new ·{' '}
                        {ops?.repliedSupportTickets ?? 0} replied
                      </span>
                      {can('support_tickets', 'view') && (
                        <Link
                          href="/support-tickets"
                          className="inline-flex items-center font-semibold text-[#315CEB] hover:text-[#172C83]"
                        >
                          Open
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Calculated Average Rating KPI Card (Super Admin) */}
              {isSuperAdmin && (
                <div
                  className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
                  data-testid="card-kpi-average-rating"
                >
                  <div
                    className="absolute inset-x-0 top-0 h-[3px]"
                    style={{
                      background: 'linear-gradient(135deg,#F59E0B,#FBBF24)',
                    }}
                  />
                  <div className="flex items-start justify-between">
                    <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
                      Average Rating
                    </span>
                    <span
                      className="grid h-9 w-9 place-items-center rounded-xl text-white"
                      style={{
                        background: 'linear-gradient(135deg,#D97706,#F59E0B)',
                      }}
                    >
                      <Star className="h-4 w-4 fill-white" />
                    </span>
                  </div>
                  {feedbackSummaryQuery.isLoading ? (
                    <Skeleton className="mt-3 h-9 w-24" />
                  ) : (
                    <div className="mt-2 flex items-baseline gap-1.5">
                      <span
                        className="font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                        data-testid="stat-dashboard-average-rating"
                      >
                        {feedbackSummary?.overallAverageRating !== null &&
                        feedbackSummary?.overallAverageRating !== undefined
                          ? feedbackSummary.overallAverageRating.toFixed(1)
                          : '—'}
                      </span>
                      <span className="font-mono text-sm font-medium text-[#718096]">
                        / 5.0
                      </span>
                    </div>
                  )}
                  <div className="mt-2 flex items-center justify-between gap-2 text-xs text-[#718096]">
                    {feedbackSummaryQuery.isLoading ? (
                      <Skeleton className="h-4 w-36" />
                    ) : (
                      <>
                        <span data-testid="stat-dashboard-review-count">
                          {feedbackSummary?.totalCount ?? 0} review
                          {(feedbackSummary?.totalCount ?? 0) === 1 ? '' : 's'} ·{' '}
                          {feedbackSummary?.statusCounts.approved ?? 0} live
                        </span>
                        <Link
                          href="/feedbacks"
                          className="inline-flex items-center font-semibold text-[#315CEB] hover:text-[#172C83]"
                          data-testid="link-kpi-feedbacks"
                        >
                          Moderate
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* 2. Quick-Action Shortcuts */}
          {visibleQuickActions.length > 0 && (
            <section aria-label="Quick Actions">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {visibleQuickActions.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-testid={item.testId}
                    className="glass-card rise group flex items-center gap-3 p-3.5 transition-all duration-150 hover:-translate-y-0.5 hover:border-[#C5D5F5]"
                  >
                    <span
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br ${item.accent} text-white shadow-sm`}
                    >
                      <item.icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[13px] font-bold text-[#172B4D] group-hover:text-[#172C83]">
                          {item.label}
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[#94A3B8] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[#315CEB]" />
                      </div>
                      <div className="truncate text-[11px] text-[#718096]">
                        {item.description}
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* 3. Interactive Charts: 14-Day Throughput & Booking Channel Mix */}
          <section
            aria-label="Platform Activity Charts"
            className="grid grid-cols-1 gap-5 xl:grid-cols-3"
          >
            <Panel
              title="14-Day Token Throughput & Completion"
              subtitle="Daily tokens issued vs. consultations completed across scoped clinics"
              className="xl:col-span-2"
              actions={
                !isLoading &&
                ops && (
                  <div className="flex items-center gap-2 text-[11px] font-semibold">
                    <span className="rounded-lg bg-[#EAF0FE] px-2.5 py-1 text-[#172C83]">
                      {ops.tokensLast14DaysTotal.toLocaleString()} tokens
                    </span>
                    <span className="hidden rounded-lg bg-emerald-50 px-2.5 py-1 text-emerald-700 sm:inline">
                      {completionRate14d}% completed
                    </span>
                  </div>
                )
              }
            >
              <div className="p-5" data-testid="chart-token-trend-14d">
                {isLoading ? (
                  <Skeleton className="h-[270px] w-full rounded-xl" />
                ) : !hasTrendData ? (
                  <EmptyState
                    icon={<TrendingUp className="h-5 w-5" />}
                    title="No token activity in the last 14 days"
                    description="Once clinics start issuing QR, portal, walk-in, or phone tokens, daily throughput and completion trends will appear here."
                  />
                ) : (
                  <ChartContainer
                    config={TREND_CHART_CONFIG}
                    className="h-[270px] w-full"
                  >
                    <AreaChart
                      data={ops?.tokenTrend14d ?? []}
                      margin={{ top: 10, right: 12, left: -16, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient
                          id="gradTotalTokens"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="#315CEB"
                            stopOpacity={0.28}
                          />
                          <stop
                            offset="95%"
                            stopColor="#315CEB"
                            stopOpacity={0.02}
                          />
                        </linearGradient>
                        <linearGradient
                          id="gradCompletedTokens"
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <stop
                            offset="5%"
                            stopColor="#10B981"
                            stopOpacity={0.26}
                          />
                          <stop
                            offset="95%"
                            stopColor="#10B981"
                            stopOpacity={0.02}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        vertical={false}
                        strokeDasharray="3 3"
                        stroke="#E6ECF7"
                      />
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
                      <Area
                        type="monotone"
                        dataKey="total"
                        stroke="var(--color-total)"
                        strokeWidth={2.2}
                        fill="url(#gradTotalTokens)"
                        activeDot={{ r: 4 }}
                      />
                      <Area
                        type="monotone"
                        dataKey="completed"
                        stroke="var(--color-completed)"
                        strokeWidth={2.2}
                        fill="url(#gradCompletedTokens)"
                        activeDot={{ r: 4 }}
                      />
                    </AreaChart>
                  </ChartContainer>
                )}
              </div>
            </Panel>

            <Panel
              title="Booking Channel Mix"
              subtitle="Last 14 days · QR vs. portal vs. walk-in vs. phone"
              actions={
                !isLoading &&
                ops && (
                  <span className="rounded-lg bg-[#E3F8FA] px-2.5 py-1 text-[11px] font-semibold text-[#0B8E9B]">
                    {totalChannelBookings.toLocaleString()} total
                  </span>
                )
              }
            >
              <div className="p-5" data-testid="chart-booking-channel-mix">
                {isLoading ? (
                  <Skeleton className="h-[270px] w-full rounded-xl" />
                ) : totalChannelBookings === 0 ? (
                  <EmptyState
                    icon={<QrCode className="h-5 w-5" />}
                    title="No bookings yet"
                    description="Channel distribution across QR, online portal, walk-in, and phone bookings will display here."
                  />
                ) : (
                  <div className="flex flex-col gap-4">
                    <div className="relative mx-auto h-[175px] w-full max-w-[220px]">
                      <ChartContainer
                        config={CHANNEL_CHART_CONFIG}
                        className="h-[175px] w-full"
                      >
                        <PieChart>
                          <ChartTooltip
                            content={
                              <ChartTooltipContent nameKey="channel" />
                            }
                          />
                          <Pie
                            data={nonZeroChannels}
                            dataKey="count"
                            nameKey="channel"
                            innerRadius={52}
                            outerRadius={78}
                            paddingAngle={3}
                            strokeWidth={0}
                          >
                            {nonZeroChannels.map((entry) => (
                              <Cell
                                key={entry.channel}
                                fill={
                                  CHANNEL_COLORS[entry.channel] ?? '#315CEB'
                                }
                              />
                            ))}
                          </Pie>
                        </PieChart>
                      </ChartContainer>
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span className="font-mono text-xl font-bold text-[#172B4D]">
                          {totalChannelBookings.toLocaleString()}
                        </span>
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                          14d tokens
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2 border-t border-[#EEF2FA] pt-3">
                      {channelMix.map((c) => (
                        <div
                          key={c.channel}
                          className="flex items-center justify-between text-[12px]"
                          data-testid={`channel-mix-${c.channel}`}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-sm"
                              style={{
                                backgroundColor:
                                  CHANNEL_COLORS[c.channel] ?? '#315CEB',
                              }}
                            />
                            <span className="font-medium text-[#172B4D]">
                              {c.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono">
                            <span className="font-semibold text-[#172B4D]">
                              {c.count.toLocaleString()}
                            </span>
                            <span className="w-11 text-right text-[11px] text-[#718096]">
                              {c.sharePct}%
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Panel>
          </section>

          {/* 4. Actionable Operations: Top Active Clinics & Pending Approvals */}
          <section
            aria-label="Actionable Clinic Operations"
            className="grid grid-cols-1 gap-5 xl:grid-cols-2"
          >
            {/* Top Active Clinics Today */}
            <Panel
              title="Top Active Clinics Today"
              subtitle="Highest token volume clinics for today's OPD queue"
              actions={
                can('clinics', 'view') && (
                  <Link
                    href="/clinics"
                    className="inline-flex items-center text-[12px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                    data-testid="link-top-clinics-all"
                  >
                    All clinics
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                )
              }
            >
              {isLoading ? (
                <TableSkeleton rows={4} cols={4} />
              ) : !ops?.topActiveClinicsToday.length ? (
                <EmptyState
                  icon={<Activity className="h-5 w-5" />}
                  title="No active queue traffic yet today"
                  description="Clinics issuing tokens today will rank here by total volume and completion."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full" data-testid="table-top-clinics">
                    <thead className="bg-[#F8FAFE]">
                      <tr>
                        <th className={th}>Clinic</th>
                        <th className={th}>Tokens</th>
                        <th className={th}>Progress</th>
                        <th className={th}></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF2FA]">
                      {ops.topActiveClinicsToday.map((c) => (
                        <tr
                          key={c.clinicId}
                          className="hover:bg-[#F8FAFE]"
                          data-testid={`row-top-clinic-${c.clinicId}`}
                        >
                          <td className={td}>
                            <div className="font-semibold text-[#172B4D]">
                              {c.clinicName}
                            </div>
                            <div className="text-[11px] text-[#718096]">
                              {c.city ? `${c.city} · ` : ''}
                              <span className="capitalize">{c.clinicType}</span>
                            </div>
                          </td>
                          <td className={`${td} font-mono font-semibold`}>
                            {c.tokensToday}
                          </td>
                          <td className={td}>
                            <div className="flex flex-wrap gap-1 text-[11px] font-semibold">
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">
                                {c.completedToday} done
                              </span>
                              <span className="rounded bg-[#EAF0FE] px-1.5 py-0.5 text-[#315CEB]">
                                {c.inConsultationToday} live
                              </span>
                              <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">
                                {c.waitingToday} wait
                              </span>
                            </div>
                          </td>
                          <td className={`${td} text-right`}>
                            {can('clinics', 'view') && (
                              <Link
                                href={`/clinics/${c.clinicId}`}
                                className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                              >
                                View
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </Link>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            {/* Clinics Awaiting Approval */}
            <Panel
              title="Clinics Awaiting Approval"
              subtitle="New registrations pending Super Admin verification"
              actions={
                <div className="flex items-center gap-2">
                  {!isLoading && ops && (
                    <StatusPill
                      tone={ops.pendingClinics > 0 ? 'warning' : 'success'}
                    >
                      {ops.pendingClinics} pending
                    </StatusPill>
                  )}
                  {can('clinics', 'view') && (
                    <Link
                      href="/clinics"
                      className="inline-flex items-center text-[12px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                      data-testid="link-pending-clinics-all"
                    >
                      Review queue
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </div>
              }
            >
              {isLoading ? (
                <TableSkeleton rows={4} cols={3} />
              ) : !ops?.pendingApprovalClinics.length ? (
                <EmptyState
                  icon={<CheckCircle2 className="h-5 w-5 text-emerald-600" />}
                  title="All caught up"
                  description="There are no clinics currently awaiting approval in your scope."
                />
              ) : (
                <ul
                  className="divide-y divide-[#EEF2FA]"
                  data-testid="list-pending-clinics"
                >
                  {ops.pendingApprovalClinics.map((c) => (
                    <li
                      key={c.clinicId}
                      className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-[#F8FAFE]"
                      data-testid={`row-pending-clinic-${c.clinicId}`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-semibold text-[#172B4D]">
                            {c.clinicName}
                          </span>
                          <span className="shrink-0 rounded-full bg-[#EAF0FE] px-2 py-0.5 text-[10px] font-semibold capitalize text-[#172C83]">
                            {c.clinicType}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#718096]">
                          {(c.city || c.state) && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="h-3 w-3" />
                              {[c.city, c.state].filter(Boolean).join(', ')}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Phone className="h-3 w-3" />
                            {c.phone}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            Applied {fmtRelative(c.createdAt)}
                          </span>
                        </div>
                      </div>
                      {can('clinics', 'view') && (
                        <Link
                          href={`/clinics/${c.clinicId}`}
                          data-testid={`link-review-clinic-${c.clinicId}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[#DCE4F5] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#172C83] transition-colors hover:bg-[#172C83] hover:text-white"
                        >
                          Review
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </section>

          {/* 5. Dedicated Security & Governance Section */}
          <section
            aria-label="Security and Governance"
            className="space-y-5 border-t border-[#DCE6F7] pt-6"
            data-testid="section-security-governance"
          >
            <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#087DE5]">
                  Security &amp; Governance
                </div>
                <h2 className="text-lg font-extrabold tracking-tight text-[#172B4D]">
                  Admin Security Posture &amp; Audit Trail
                </h2>
                <p className="text-xs text-[#718096]">
                  Active sessions, sign-in heuristics, enforced policy limits,
                  and recent audited events.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {can('sessions', 'view') && (
                  <Link
                    href="/sessions"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#172C83] hover:bg-[#F4F7FC]"
                  >
                    <MonitorSmartphone className="h-3.5 w-3.5" />
                    Session Management
                  </Link>
                )}
                {can('audit_logs', 'view') && (
                  <Link
                    href="/audit-logs"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#172C83] hover:bg-[#F4F7FC]"
                  >
                    <ScrollText className="h-3.5 w-3.5" />
                    Full Audit Log
                  </Link>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <StatCard
                label="Active sessions"
                value={data?.activeSessionsCount}
                loading={isLoading}
                icon={<MonitorSmartphone className="h-4 w-4" />}
                accent="linear-gradient(135deg,#315CEB,#087DE5)"
                hint="Devices signed in now"
                testId="stat-active-sessions"
              />
              <StatCard
                label="Logins today"
                value={data?.totalLoginsToday}
                loading={isLoading}
                icon={<LogIn className="h-4 w-4" />}
                accent="linear-gradient(135deg,#087DE5,#12BFD0)"
                hint="Successful authentications"
                testId="stat-logins-today"
              />
              <StatCard
                label="Failed (24h)"
                value={data?.failedAttempts24h}
                loading={isLoading}
                icon={<ShieldAlert className="h-4 w-4" />}
                accent="linear-gradient(135deg,#e5484d,#f97362)"
                hint="Rejected sign-ins"
                testId="stat-failed-24h"
              />
              <StatCard
                label="Suspicious"
                value={data?.suspiciousEventsCount}
                loading={isLoading}
                icon={<AlertOctagon className="h-4 w-4" />}
                accent="linear-gradient(135deg,#d97706,#f5b83d)"
                hint="Flagged by heuristics"
                testId="stat-suspicious"
              />
              <StatCard
                label="Audit events"
                value={data?.auditEventsTotal}
                loading={isLoading}
                icon={<ScrollText className="h-4 w-4" />}
                accent="linear-gradient(135deg,#172C83,#315CEB)"
                hint="Total recorded"
                testId="stat-audit-total"
              />
            </div>

            <div className="grid gap-5 lg:grid-cols-3">
              <section className="rise relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#10235D] to-[#10235D] p-6 text-white">
                <div className="grid-lines absolute inset-0 opacity-60" />
                <div className="relative">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#9DEAF2]">
                      Account identity
                    </span>
                    <ShieldCheck className="h-5 w-5 text-[#12BFD0]" />
                  </div>
                  {isLoading ? (
                    <Skeleton className="mt-4 h-16 w-full bg-white/10" />
                  ) : (
                    <>
                      <div
                        className="mt-4 text-lg font-bold"
                        data-testid="text-dashboard-email"
                      >
                        {admin?.user.email}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <span
                          className="rounded-full bg-white/10 px-3 py-1 font-mono text-[11px]"
                          data-testid="badge-role-id"
                        >
                          role_id = {data?.roleId}
                        </span>
                        <span className="rounded-full bg-[#12BFD0]/20 px-3 py-1 text-[11px] font-semibold text-[#9DEAF2]">
                          {data?.roleName}
                        </span>
                        <span
                          className="rounded-full bg-emerald-400/15 px-3 py-1 text-[11px] font-semibold capitalize text-emerald-200"
                          data-testid="badge-account-status"
                        >
                          {data?.accountStatus}
                        </span>
                      </div>
                      <div className="mt-5 border-t border-white/10 pt-4 text-[12px] text-white/60">
                        Last login{' '}
                        <span className="font-semibold text-white/90">
                          {fmtDateTime(data?.lastLoginAt)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </section>

              <Panel
                title="Security policy"
                subtitle="Enforced on every Super Admin session"
                className="lg:col-span-2"
                actions={
                  can('settings', 'view') && (
                    <Link
                      href="/settings"
                      className="text-[12px] font-semibold text-[#315CEB]"
                      data-testid="link-policy-settings"
                    >
                      View settings
                    </Link>
                  )
                }
              >
                <div className="grid grid-cols-2 gap-px bg-[#E6ECF7] md:grid-cols-5">
                  {[
                    {
                      icon: Lock,
                      label: 'Lockout after',
                      v: data?.securityPolicy.maxFailedAttempts,
                      u: 'failed tries',
                    },
                    {
                      icon: Timer,
                      label: 'Lockout window',
                      v: data?.securityPolicy.lockoutDurationMinutes,
                      u: 'minutes',
                    },
                    {
                      icon: Hourglass,
                      label: 'Idle timeout',
                      v: data?.securityPolicy.sessionIdleTimeoutMinutes,
                      u: 'minutes',
                    },
                    {
                      icon: MonitorSmartphone,
                      label: 'Session expiry',
                      v: data?.securityPolicy.sessionAbsoluteTimeoutHours,
                      u: 'hours',
                    },
                    {
                      icon: Gauge,
                      label: 'Rate limit',
                      v: data?.securityPolicy.rateLimitPerMinute,
                      u: 'req / min',
                    },
                  ].map((p) => (
                    <div key={p.label} className="bg-white p-4">
                      <p.icon className="h-4 w-4 text-[#087DE5]" />
                      <div className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">
                        {p.label}
                      </div>
                      {isLoading ? (
                        <Skeleton className="mt-1 h-7 w-12" />
                      ) : (
                        <div className="mt-0.5 font-mono text-2xl font-semibold text-[#172B4D]">
                          {p.v}
                        </div>
                      )}
                      <div className="text-[11px] text-[#718096]">{p.u}</div>
                    </div>
                  ))}
                </div>
              </Panel>
            </div>

            <div className="grid gap-5 xl:grid-cols-2">
              <Panel
                title="Recent audit events"
                actions={
                  can('audit_logs', 'view') && (
                    <Link
                      href="/audit-logs"
                      className="inline-flex items-center text-[12px] font-semibold text-[#315CEB]"
                      data-testid="link-all-audit"
                    >
                      All logs
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                  )
                }
              >
                {isLoading ? (
                  <TableSkeleton rows={5} cols={3} />
                ) : !data?.recentAuditLogs.length ? (
                  <EmptyState
                    title="No audit events yet"
                    description="Security events will appear here as they happen."
                  />
                ) : (
                  <ul className="divide-y divide-[#EEF2FA]">
                    {data.recentAuditLogs.map((l) => (
                      <li
                        key={l.id}
                        className="flex items-start gap-3 px-5 py-3.5 hover:bg-[#F8FAFE]"
                        data-testid={`row-audit-${l.id}`}
                      >
                        <span
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                            l.status === 'success'
                              ? 'bg-emerald-500'
                              : l.status === 'failure'
                                ? 'bg-rose-500'
                                : 'bg-amber-500'
                          }`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-semibold text-[#172B4D]">
                              {humanize(l.action)}
                            </span>
                            <span className="shrink-0 text-[11px] text-[#718096]">
                              {fmtRelative(l.createdAt)}
                            </span>
                          </div>
                          <div className="truncate text-[12px] text-[#718096]">
                            {l.description}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title="Recent login attempts"
                actions={
                  can('audit_logs', 'view') && (
                    <Link
                      href="/audit-logs?tab=attempts"
                      className="inline-flex items-center text-[12px] font-semibold text-[#315CEB]"
                      data-testid="link-all-attempts"
                    >
                      All attempts
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Link>
                  )
                }
              >
                {isLoading ? (
                  <TableSkeleton rows={5} cols={4} />
                ) : !data?.recentLoginAttempts.length ? (
                  <EmptyState title="No sign-in attempts" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead className="bg-[#F8FAFE]">
                        <tr>
                          <th className={th}>Email</th>
                          <th className={th}>IP</th>
                          <th className={th}>Result</th>
                          <th className={th}>When</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EEF2FA]">
                        {data.recentLoginAttempts.map((a) => (
                          <tr key={a.id} data-testid={`row-attempt-${a.id}`}>
                            <td className={td}>
                              <div className="max-w-[180px] truncate font-medium">
                                {a.email}
                              </div>
                            </td>
                            <td className={`${td} font-mono text-[12px]`}>
                              {a.ipAddress}
                            </td>
                            <td className={td}>
                              <div className="flex gap-1">
                                {a.success ? (
                                  <StatusPill tone="success">Success</StatusPill>
                                ) : (
                                  <StatusPill tone="failure">Failed</StatusPill>
                                )}
                                {a.isSuspicious && (
                                  <StatusPill tone="warning">
                                    Suspicious
                                  </StatusPill>
                                )}
                              </div>
                            </td>
                            <td
                              className={`${td} whitespace-nowrap text-[#718096]`}
                            >
                              {fmtRelative(a.createdAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
