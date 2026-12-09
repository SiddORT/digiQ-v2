import { useQuery } from '@tanstack/react-query';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, CheckCircle2, Ticket, Users, XCircle } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatCard,
  StatusPill,
  TableSkeleton,
  td,
} from '@/components/kit';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/auth';
import {
  fetchThroughputReport,
  type GranularityOption,
  type ReportFilterParams,
} from '@/lib/reports-api';
import {
  CHART_TOOLTIP_STYLE,
  CsvExportButton,
  fmtPct,
  PALETTE,
  SortableTh,
  useSortableRows,
} from './report-shared';

const CHANNEL_COLORS = [
  PALETTE.royal,
  PALETTE.teal,
  PALETTE.azure,
  PALETTE.emerald,
  PALETTE.amber,
];

export function ThroughputReportTab({
  params,
  granularity,
  onGranularityChange,
  canDownload,
}: {
  params: ReportFilterParams;
  granularity: GranularityOption;
  onGranularityChange: (g: GranularityOption) => void;
  canDownload: boolean;
}) {
  const effectiveParams: ReportFilterParams = { ...params, granularity };
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['superadmin-report-throughput', effectiveParams],
    queryFn: () => fetchThroughputReport(effectiveParams),
  });

  const rows = data?.topClinics ?? [];
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, 'totalTokens', 'desc');

  if (isError) {
    return (
      <Panel>
        <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
      </Panel>
    );
  }

  const s = data?.summary;
  const topChartClinics = rows.slice(0, 8);
  const activeChannelMix = (data?.channelMix ?? []).filter((c) => c.count > 0);

  return (
    <div className="space-y-5" data-testid="tab-panel-throughput">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Total Tokens"
          value={s?.totalTokens}
          hint={s ? `${s.activeClinicsWithTokens} active clinics` : undefined}
          icon={<Ticket className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-throughput-total"
        />
        <StatCard
          label="Completion Rate"
          value={s ? fmtPct(s.completionRate) : undefined}
          hint={s ? `${s.completedTokens} completed` : undefined}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-throughput-completion"
        />
        <StatCard
          label="Cancellation Rate"
          value={s ? fmtPct(s.cancellationRate) : undefined}
          hint={s ? `${s.cancelledTokens} cancelled` : undefined}
          icon={<XCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#E11D48,#F43F5E)"
          loading={isLoading}
          testId="stat-throughput-cancellation"
        />
        <StatCard
          label="No-Show / Missed"
          value={s ? fmtPct(s.noShowRate + s.missedRate) : undefined}
          hint={s ? `${s.noShowTokens} no-show · ${s.missedTokens} missed` : undefined}
          icon={<Activity className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-throughput-noshow"
        />
        <StatCard
          label="Unique Patients"
          value={s?.uniquePatients}
          hint={s ? `${s.activeWaitingTokens} currently active` : undefined}
          icon={<Users className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-throughput-patients"
        />
      </div>

      {/* Token Trend Chart with Granularity Switcher */}
      <Panel
        title="Platform Token Volume Trend"
        subtitle={`Showing ${data?.granularity ?? 'daily'} token outcomes across the selected range`}
        actions={
          <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-[#F5F8FE] p-0.5 text-xs">
            {(['auto', 'daily', 'weekly', 'monthly'] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => onGranularityChange(g)}
                data-testid={`button-granularity-${g}`}
                className={`rounded-lg px-2.5 py-1 font-semibold capitalize transition-colors ${
                  granularity === g
                    ? 'bg-[#172C83] text-white shadow-sm'
                    : 'text-[#5A6B89] hover:text-[#172C83]'
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        }
        bodyClass="p-5"
      >
        {isLoading ? (
          <Skeleton className="h-[290px] w-full rounded-xl" />
        ) : !data?.trend.length ? (
          <EmptyState title="No token activity" description="No bookings found for the selected filters." />
        ) : (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.trend} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="tokCompletedGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={PALETTE.emerald} stopOpacity={0.28} />
                    <stop offset="95%" stopColor={PALETTE.emerald} stopOpacity={0.02} />
                  </linearGradient>
                  <linearGradient id="tokTotalGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={PALETTE.royal} stopOpacity={0.22} />
                    <stop offset="95%" stopColor={PALETTE.royal} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Area
                  type="monotone"
                  dataKey="total"
                  name="Total Tokens"
                  stroke={PALETTE.royal}
                  fill="url(#tokTotalGrad)"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke={PALETTE.emerald}
                  fill="url(#tokCompletedGrad)"
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="cancelled"
                  name="Cancelled"
                  stroke={PALETTE.rose}
                  fill="none"
                  strokeWidth={1.8}
                />
                <Area
                  type="monotone"
                  dataKey="noShow"
                  name="No Show"
                  stroke={PALETTE.amber}
                  fill="none"
                  strokeWidth={1.8}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      {/* Channel Mix & Top Clinics Chart */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel
          title="Booking Channel Mix"
          subtitle="QR guest, QR patient, portal guest, walk-in, and phone bookings"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[250px] w-full rounded-xl" />
          ) : !s || s.totalTokens === 0 ? (
            <EmptyState title="No channel bookings" description="Bookings by channel will appear here." />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 sm:items-center">
              <div className="h-[210px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={activeChannelMix}
                      dataKey="count"
                      nameKey="label"
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={80}
                      paddingAngle={2}
                    >
                      {activeChannelMix.map((entry, idx) => (
                        <Cell key={entry.source} fill={CHANNEL_COLORS[idx % CHANNEL_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-2">
                {data.channelMix.map((ch, idx) => (
                  <div
                    key={ch.source}
                    className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-2 font-medium text-[#172B4D]">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: CHANNEL_COLORS[idx % CHANNEL_COLORS.length] }}
                      />
                      {ch.label}
                    </span>
                    <span className="font-mono font-semibold text-[#172B4D]">
                      {ch.count} <span className="text-[#718096]">({ch.pct}%)</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Panel>

        <Panel
          title="Top Clinics by Token Volume"
          subtitle="Highest-volume clinics in the selected window"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[250px] w-full rounded-xl" />
          ) : topChartClinics.length === 0 ? (
            <EmptyState title="No clinic volume yet" description="Clinics with booked tokens will appear here." />
          ) : (
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={topChartClinics}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    type="category"
                    dataKey="clinicName"
                    width={130}
                    tick={{ fontSize: 11, fill: '#172B4D' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="completed" name="Completed" stackId="a" fill={PALETTE.emerald} maxBarSize={20} />
                  <Bar dataKey="cancelled" name="Cancelled" stackId="a" fill={PALETTE.rose} maxBarSize={20} />
                  <Bar dataKey="noShow" name="No Show" stackId="a" fill={PALETTE.amber} maxBarSize={20} />
                  <Bar dataKey="active" name="Active" stackId="a" fill={PALETTE.azure} radius={[0, 4, 4, 0]} maxBarSize={20} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Top Clinics Throughput Table */}
      <Panel
        title="Clinic Queue Throughput Breakdown"
        subtitle={`${rows.length} clinic${rows.length === 1 ? '' : 's'} with token activity`}
        actions={
          <CsvExportButton
            report="throughput"
            params={params}
            canDownload={canDownload}
            disabled={isLoading || rows.length === 0}
            testId="button-export-throughput-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={8} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No token records found"
            description="Adjust the date range, clinic, specialization, or booking source filters."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px]" data-testid="table-throughput-clinics">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                <tr>
                  <SortableTh label="Clinic" colKey="clinicName" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Total Tokens" colKey="totalTokens" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Completed" colKey="completed" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Completion %" colKey="completionRate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Cancelled" colKey="cancelled" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="No Show" colKey="noShow" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Missed" colKey="missed" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Patients" colKey="uniquePatients" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {sorted.map((row) => (
                  <tr key={row.clinicId} className="hover:bg-[#F7FAFF]">
                    <td className={td}>
                      <div className="font-semibold text-[#172B4D]">{row.clinicName}</div>
                      <div className="text-[11.5px] text-[#718096]">
                        {row.city || (row.clinicType === 'group' ? 'Group clinic' : 'Individual clinic')}
                      </div>
                    </td>
                    <td className={`${td} text-right font-mono font-semibold`}>{row.totalTokens}</td>
                    <td className={`${td} text-right font-mono text-emerald-700`}>{row.completed}</td>
                    <td className={`${td} text-right`}>
                      <StatusPill
                        tone={
                          row.completionRate >= 75
                            ? 'success'
                            : row.completionRate >= 50
                              ? 'warning'
                              : 'failure'
                        }
                        dot={false}
                      >
                        {fmtPct(row.completionRate)}
                      </StatusPill>
                    </td>
                    <td className={`${td} text-right font-mono text-rose-700`}>
                      {row.cancelled} <span className="text-[11px] text-[#718096]">({row.cancellationRate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono text-amber-700`}>
                      {row.noShow} <span className="text-[11px] text-[#718096]">({row.noShowRate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono text-[#5A6B89]`}>
                      {row.missed} <span className="text-[11px] text-[#718096]">({row.missedRate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono font-medium`}>{row.uniquePatients}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
