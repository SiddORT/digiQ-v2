import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Award, Calendar, Clock, Gauge, Layers } from 'lucide-react';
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
import { fetchSpecializationReport, type ReportFilterParams } from '@/lib/reports-api';
import {
  CHART_TOOLTIP_STYLE,
  CsvExportButton,
  fmtPct,
  PALETTE,
  SortableTh,
  useSortableRows,
} from './report-shared';

export function SpecializationReportTab({
  params,
  canDownload,
}: {
  params: ReportFilterParams;
  canDownload: boolean;
}) {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['superadmin-report-specialization', params],
    queryFn: () => fetchSpecializationReport(params),
  });

  const rows = data?.specializationRows ?? [];
  const slotWindows = data?.busiestSlotWindows ?? [];
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, 'totalBookings', 'desc');

  if (isError) {
    return (
      <Panel>
        <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
      </Panel>
    );
  }

  const s = data?.summary;
  const topSpecsChart = rows.slice(0, 10);

  return (
    <div className="space-y-5" data-testid="tab-panel-specialization">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Specializations"
          value={s?.totalSpecializations}
          hint={s ? `${s.totalBookings} total bookings` : undefined}
          icon={<Layers className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-spec-count"
        />
        <StatCard
          label="Slot Utilization"
          value={s ? fmtPct(s.overallUtilizationRate) : undefined}
          hint={s ? `Capacity: ${s.totalSlotCapacity.toLocaleString()} slots` : undefined}
          icon={<Gauge className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-spec-utilization"
        />
        <StatCard
          label="Top Specialization"
          value={s?.topSpecialization ?? '—'}
          hint={s?.topSpecialization ? `${s.topSpecializationBookings} bookings` : 'No bookings yet'}
          icon={<Award className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-spec-top"
        />
        <StatCard
          label="Peak Day of Week"
          value={s?.peakDayOfWeek ?? '—'}
          hint={s?.peakDayOfWeek ? `${s.peakDayBookings} bookings` : 'No bookings yet'}
          icon={<Calendar className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-spec-peak-day"
        />
        <StatCard
          label="Busiest Slot Window"
          value={s?.busiestSlotWindow ? s.busiestSlotWindow.split(' - ')[0] : '—'}
          hint={
            s?.busiestSlotWindow
              ? `${s.busiestSlotWindow} (${s.busiestSlotBookings})`
              : 'No slot bookings yet'
          }
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#7C3AED,#315CEB)"
          loading={isLoading}
          testId="stat-spec-busiest-slot"
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel
          title="Bookings & Utilization by Specialization"
          subtitle="Top specializations comparing bookings vs. slot utilization (%)"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[270px] w-full rounded-xl" />
          ) : topSpecsChart.length === 0 ? (
            <EmptyState title="No specialization data" description="No active doctors or bookings match these filters." />
          ) : (
            <div className="h-[280px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={topSpecsChart}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    type="category"
                    dataKey="specialization"
                    width={126}
                    tick={{ fontSize: 11, fill: '#172B4D' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar
                    dataKey="totalBookings"
                    name="Total Bookings"
                    fill={PALETTE.royal}
                    radius={[0, 5, 5, 0]}
                    maxBarSize={18}
                  />
                  <Bar
                    dataKey="completedBookings"
                    name="Completed"
                    fill={PALETTE.teal}
                    radius={[0, 5, 5, 0]}
                    maxBarSize={18}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel
          title="Peak Days of the Week"
          subtitle="Booking demand distribution Monday through Sunday"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[270px] w-full rounded-xl" />
          ) : !s || s.totalBookings === 0 ? (
            <EmptyState title="No weekday demand yet" description="Weekday booking volume will appear here." />
          ) : (
            <div className="h-[280px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.peakDaysOfWeek}
                  margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                  <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#172B4D' }} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} axisLine={false} />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar
                    dataKey="totalBookings"
                    name="Total Bookings"
                    fill={PALETTE.azure}
                    radius={[6, 6, 0, 0]}
                    maxBarSize={32}
                  />
                  <Bar
                    dataKey="completedBookings"
                    name="Completed"
                    fill={PALETTE.emerald}
                    radius={[6, 6, 0, 0]}
                    maxBarSize={32}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Specialization Demand Table */}
      <Panel
        title="Specialization Capacity & Utilization"
        subtitle={`${rows.length} specialization${rows.length === 1 ? '' : 's'} analyzed`}
        actions={
          <CsvExportButton
            report="specialization"
            params={params}
            table="specializations"
            canDownload={canDownload}
            disabled={isLoading || rows.length === 0}
            testId="button-export-specialization-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={8} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No specialization records"
            description="Adjust your filters to see specialization demand and slot utilization."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px]" data-testid="table-specialization-demand">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                <tr>
                  <SortableTh label="Specialization" colKey="specialization" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Doctors" colKey="doctorCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Slots" colKey="activeSlotCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Capacity" colKey="totalCapacity" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Bookings" colKey="totalBookings" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Utilization" colKey="utilizationRate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Completion %" colKey="completionRate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Overbooked" colKey="overbookedCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {sorted.map((row) => (
                  <tr key={row.specialization} className="hover:bg-[#F7FAFF]">
                    <td className={`${td} font-semibold text-[#172B4D]`}>{row.specialization}</td>
                    <td className={`${td} text-right font-mono`}>{row.doctorCount}</td>
                    <td className={`${td} text-right font-mono text-[#5A6B89]`}>{row.activeSlotCount}</td>
                    <td className={`${td} text-right font-mono`}>{row.totalCapacity.toLocaleString()}</td>
                    <td className={`${td} text-right font-mono font-semibold`}>{row.totalBookings}</td>
                    <td className={`${td} text-right`}>
                      <StatusPill
                        tone={
                          row.utilizationRate >= 85
                            ? 'failure'
                            : row.utilizationRate >= 50
                              ? 'success'
                              : row.utilizationRate > 0
                                ? 'info'
                                : 'expired'
                        }
                        dot={false}
                      >
                        {fmtPct(row.utilizationRate)}
                      </StatusPill>
                    </td>
                    <td className={`${td} text-right font-mono`}>{fmtPct(row.completionRate)}</td>
                    <td className={`${td} text-right font-mono text-[#5A6B89]`}>{row.overbookedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* Busiest Slot Windows Table */}
      <Panel
        title="Busiest Slot Windows"
        subtitle="Top appointment time windows ranked by total booking demand"
        actions={
          <CsvExportButton
            report="specialization"
            params={params}
            table="slot_windows"
            label="Export Slot Windows CSV"
            canDownload={canDownload}
            disabled={isLoading || slotWindows.length === 0}
            testId="button-export-slot-windows-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={4} cols={5} />
        ) : slotWindows.length === 0 ? (
          <EmptyState
            title="No slot window bookings"
            description="Busiest slot windows will appear once bookings are recorded."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px]" data-testid="table-busiest-slots">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-left text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                <tr>
                  <th className="px-4 py-3">Slot Window</th>
                  <th className="px-4 py-3 text-right">Total Bookings</th>
                  <th className="px-4 py-3 text-right">Completed</th>
                  <th className="px-4 py-3 text-right">Overbooked</th>
                  <th className="px-4 py-3 text-right">Demand Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {slotWindows.map((w) => (
                  <tr key={`${w.slotStartTime}-${w.slotEndTime}`} className="hover:bg-[#F7FAFF]">
                    <td className={`${td} font-semibold text-[#172B4D]`}>{w.windowLabel}</td>
                    <td className={`${td} text-right font-mono font-semibold`}>{w.totalBookings}</td>
                    <td className={`${td} text-right font-mono text-emerald-700`}>{w.completedBookings}</td>
                    <td className={`${td} text-right font-mono text-[#5A6B89]`}>{w.overbookedCount}</td>
                    <td className={`${td} text-right`}>
                      <div className="inline-flex items-center gap-2">
                        <div className="h-2 w-20 overflow-hidden rounded-full bg-[#EAF0FE]">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-[#315CEB] to-[#12BFD0]"
                            style={{ width: `${Math.min(100, w.sharePct)}%` }}
                          />
                        </div>
                        <span className="w-12 text-right font-mono text-[12px] font-semibold">
                          {fmtPct(w.sharePct)}
                        </span>
                      </div>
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
