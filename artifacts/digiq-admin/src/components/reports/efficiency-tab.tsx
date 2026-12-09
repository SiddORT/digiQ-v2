import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, Clock, PauseCircle, Timer, TrendingUp } from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatCard,
  StatusPill,
  TableSkeleton,
  td,
  type Tone,
} from '@/components/kit';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, fmtDateTime } from '@/lib/auth';
import { fetchEfficiencyReport, type ReportFilterParams } from '@/lib/reports-api';
import {
  CHART_TOOLTIP_STYLE,
  CsvExportButton,
  fmtMinutes,
  fmtPct,
  PALETTE,
  SortableTh,
  useSortableRows,
} from './report-shared';

function sessionStatusTone(status: string): Tone {
  if (status === 'stopped') return 'failure';
  if (status === 'paused') return 'warning';
  if (status === 'ended') return 'expired';
  return 'active';
}

export function EfficiencyReportTab({
  params,
  canDownload,
}: {
  params: ReportFilterParams;
  canDownload: boolean;
}) {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['superadmin-report-efficiency', params],
    queryFn: () => fetchEfficiencyReport(params),
  });

  const clinicRows = data?.clinicRows ?? [];
  const disruptedSessions = data?.disruptedSessions ?? [];
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(
    clinicRows,
    'avgWaitMinutes',
    'desc',
  );

  if (isError) {
    return (
      <Panel>
        <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
      </Panel>
    );
  }

  const s = data?.summary;
  const varianceLabel =
    s?.durationVarianceMinutes !== null && s?.durationVarianceMinutes !== undefined
      ? `${s.durationVarianceMinutes >= 0 ? '+' : ''}${s.durationVarianceMinutes.toFixed(1)} min vs configured`
      : 'No completed consults yet';

  return (
    <div className="space-y-5" data-testid="tab-panel-efficiency">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Avg Patient Wait"
          value={s ? fmtMinutes(s.avgWaitMinutes) : undefined}
          hint={
            s?.medianWaitMinutes !== null && s?.medianWaitMinutes !== undefined
              ? `Median ${s.medianWaitMinutes.toFixed(1)} min (${s.waitSampleCount} samples)`
              : 'Check-in to consult start'
          }
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-efficiency-avg-wait"
        />
        <StatCard
          label="Actual vs. Configured"
          value={s ? fmtMinutes(s.avgActualConsultMinutes) : undefined}
          hint={
            s?.avgConfiguredConsultMinutes !== null && s?.avgConfiguredConsultMinutes !== undefined
              ? `Target ${s.avgConfiguredConsultMinutes.toFixed(1)} min · ${varianceLabel}`
              : varianceLabel
          }
          icon={<Timer className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-efficiency-consult-duration"
        />
        <StatCard
          label="Late Arrivals"
          value={s?.lateArrivalsCount}
          hint={s ? `${fmtPct(s.lateArrivalRate)} of tokens` : undefined}
          icon={<AlertTriangle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-efficiency-late-arrivals"
        />
        <StatCard
          label="Overbookings"
          value={s?.overbookingsCount}
          hint={s ? `${fmtPct(s.overbookingRate)} of tokens` : undefined}
          icon={<TrendingUp className="h-4 w-4" />}
          accent="linear-gradient(135deg,#7C3AED,#315CEB)"
          loading={isLoading}
          testId="stat-efficiency-overbookings"
        />
        <StatCard
          label="Paused / Stopped"
          value={s?.disruptedSessionsCount}
          hint={
            s
              ? `${s.pausedSessionsCount} paused · ${s.stoppedSessionsCount} stopped (${fmtPct(s.disruptionRate)})`
              : undefined
          }
          icon={<PauseCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#E11D48,#F43F5E)"
          loading={isLoading}
          testId="stat-efficiency-disrupted-sessions"
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel
          title="Wait Time & Consultation Duration Trend"
          subtitle="Average wait time vs. actual and configured consultation duration (minutes)"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[260px] w-full rounded-xl" />
          ) : !data?.trend.some(
              (t) => t.avgWaitMinutes !== null || t.avgActualConsultMinutes !== null,
            ) ? (
            <EmptyState
              title="No timing samples in range"
              description="Wait and consultation durations appear once patients are checked in and consultations are started/completed."
            />
          ) : (
            <div className="h-[270px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.trend} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} axisLine={false} unit="m" />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Line
                    type="monotone"
                    dataKey="avgWaitMinutes"
                    name="Avg Wait (min)"
                    stroke={PALETTE.royal}
                    strokeWidth={2.5}
                    connectNulls
                    dot={{ r: 3 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="avgActualConsultMinutes"
                    name="Actual Consult (min)"
                    stroke={PALETTE.teal}
                    strokeWidth={2.5}
                    connectNulls
                    dot={{ r: 3 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="avgConfiguredConsultMinutes"
                    name="Configured Target (min)"
                    stroke={PALETTE.slate}
                    strokeWidth={1.8}
                    strokeDasharray="5 5"
                    connectNulls
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel
          title="Late Arrivals & Overbookings Trend"
          subtitle="Queue exceptions recorded across the selected period"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[260px] w-full rounded-xl" />
          ) : !data?.trend.some((t) => t.lateArrivals > 0 || t.overbookings > 0) ? (
            <EmptyState
              title="No late arrivals or overbookings"
              description="No late arrival insertions or overbooked tokens occurred in this period."
            />
          ) : (
            <div className="h-[270px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.trend} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar
                    dataKey="lateArrivals"
                    name="Late Arrivals"
                    fill={PALETTE.amber}
                    radius={[5, 5, 0, 0]}
                    maxBarSize={24}
                  />
                  <Bar
                    dataKey="overbookings"
                    name="Overbookings"
                    fill={PALETTE.violet}
                    radius={[5, 5, 0, 0]}
                    maxBarSize={24}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Per-Clinic OPD Efficiency Table */}
      <Panel
        title="Clinic Wait-Time & OPD Efficiency"
        subtitle={`${clinicRows.length} clinic${clinicRows.length === 1 ? '' : 's'} with queue or session activity`}
        actions={
          <CsvExportButton
            report="efficiency"
            params={params}
            table="clinics"
            canDownload={canDownload}
            disabled={isLoading || clinicRows.length === 0}
            testId="button-export-efficiency-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={8} />
        ) : clinicRows.length === 0 ? (
          <EmptyState
            title="No OPD efficiency records"
            description="Adjust the date range or filters to review wait-time and consultation efficiency."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px]" data-testid="table-efficiency-clinics">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                <tr>
                  <SortableTh label="Clinic" colKey="clinicName" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Tokens" colKey="totalTokens" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Avg Wait" colKey="avgWaitMinutes" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Actual Consult" colKey="avgActualConsultMinutes" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Configured" colKey="avgConfiguredConsultMinutes" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Late Arrivals" colKey="lateArrivals" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Overbooked" colKey="overbookings" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Paused / Stopped" colKey="pausedSessions" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {sorted.map((row) => (
                  <tr key={row.clinicId} className="hover:bg-[#F7FAFF]">
                    <td className={td}>
                      <div className="font-semibold text-[#172B4D]">{row.clinicName}</div>
                      {row.city && <div className="text-[11.5px] text-[#718096]">{row.city}</div>}
                    </td>
                    <td className={`${td} text-right font-mono font-semibold`}>{row.totalTokens}</td>
                    <td className={`${td} text-right font-mono font-semibold text-[#172C83]`}>
                      {fmtMinutes(row.avgWaitMinutes)}
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      {fmtMinutes(row.avgActualConsultMinutes)}
                      {row.durationVarianceMinutes !== null && (
                        <span
                          className={`ml-1 text-[11px] font-semibold ${
                            row.durationVarianceMinutes > 3
                              ? 'text-rose-600'
                              : row.durationVarianceMinutes < -3
                                ? 'text-emerald-600'
                                : 'text-[#718096]'
                          }`}
                        >
                          ({row.durationVarianceMinutes >= 0 ? '+' : ''}
                          {row.durationVarianceMinutes.toFixed(1)}m)
                        </span>
                      )}
                    </td>
                    <td className={`${td} text-right font-mono text-[#5A6B89]`}>
                      {fmtMinutes(row.avgConfiguredConsultMinutes)}
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      {row.lateArrivals}{' '}
                      <span className="text-[11px] text-[#718096]">({row.lateArrivalRate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      {row.overbookings}{' '}
                      <span className="text-[11px] text-[#718096]">({row.overbookingRate}%)</span>
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      <span className="text-amber-700">{row.pausedSessions}</span> /{' '}
                      <span className="text-rose-700">{row.stoppedSessions}</span>
                      <span className="ml-1 text-[11px] text-[#718096]">({row.totalSessions} total)</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Paused / Stopped Queue Sessions Log */}
      <Panel
        title="Paused & Stopped Queue Sessions"
        subtitle="OPD sessions interrupted or halted during the selected date range"
        actions={
          <CsvExportButton
            report="efficiency"
            params={params}
            table="sessions"
            label="Export Sessions CSV"
            canDownload={canDownload}
            disabled={isLoading || disruptedSessions.length === 0}
            testId="button-export-disrupted-sessions-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={4} cols={6} />
        ) : disruptedSessions.length === 0 ? (
          <EmptyState
            title="No paused or stopped sessions"
            description="All queue sessions in this period ran without pause or stop interruptions."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]" data-testid="table-disrupted-sessions">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-left text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                <tr>
                  <th className="px-4 py-3">Date & Slot</th>
                  <th className="px-4 py-3">Clinic</th>
                  <th className="px-4 py-3">Doctor</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {disruptedSessions.map((sess) => (
                  <tr key={sess.sessionId} className="hover:bg-[#F7FAFF]">
                    <td className={td}>
                      <div className="font-mono text-[12px] font-semibold text-[#172B4D]">
                        {sess.queueDate}
                      </div>
                      <div className="text-[11.5px] text-[#718096]">{sess.slotWindow}</div>
                    </td>
                    <td className={`${td} font-medium`}>{sess.clinicName}</td>
                    <td className={td}>
                      <div className="font-medium text-[#172B4D]">{sess.doctorName}</div>
                      {sess.specialization && (
                        <div className="text-[11.5px] text-[#718096]">{sess.specialization}</div>
                      )}
                    </td>
                    <td className={td}>
                      <StatusPill tone={sessionStatusTone(sess.status)}>{sess.status}</StatusPill>
                    </td>
                    <td className={`${td} whitespace-nowrap font-mono text-[12px] text-[#5A6B89]`}>
                      {fmtDateTime(sess.stoppedAt || sess.pausedAt)}
                    </td>
                    <td className={`${td} max-w-[260px] truncate text-[#5A6B89]`}>
                      {sess.statusReason || '—'}
                    </td>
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
