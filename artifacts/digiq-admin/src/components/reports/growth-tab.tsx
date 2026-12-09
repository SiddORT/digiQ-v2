import { useQuery } from '@tanstack/react-query';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Building2, GitBranch, Stethoscope, TrendingUp, UserCheck } from 'lucide-react';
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
import { fetchGrowthReport, type ReportFilterParams } from '@/lib/reports-api';
import {
  CHART_TOOLTIP_STYLE,
  CsvExportButton,
  fmtPct,
  PALETTE,
  SortableTh,
  useSortableRows,
} from './report-shared';

const STATUS_COLORS: Record<string, string> = {
  active: PALETTE.emerald,
  pending: PALETTE.amber,
  suspended: PALETTE.rose,
};

const TYPE_COLORS: Record<string, string> = {
  individual: PALETTE.azure,
  group: PALETTE.navy,
};

const PORTAL_COLORS: Record<string, string> = {
  accepted: PALETTE.emerald,
  pending: PALETTE.amber,
  not_invited: PALETTE.slate,
  declined: PALETTE.rose,
};

function statusTone(status: string): Tone {
  if (status === 'active') return 'active';
  if (status === 'suspended') return 'failure';
  return 'warning';
}

export function GrowthReportTab({
  params,
  canDownload,
}: {
  params: ReportFilterParams;
  canDownload: boolean;
}) {
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['superadmin-report-growth', params],
    queryFn: () => fetchGrowthReport(params),
  });

  const rows = data?.clinicRows ?? [];
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, 'doctorCount', 'desc');

  if (isError) {
    return (
      <Panel>
        <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
      </Panel>
    );
  }

  const s = data?.summary;

  return (
    <div className="space-y-5" data-testid="tab-panel-growth">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Total Clinics"
          value={s?.totalClinics}
          hint={s ? `${s.activeClinics} active · ${s.pendingClinics} pending` : undefined}
          icon={<Building2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-growth-total-clinics"
        />
        <StatCard
          label="New Clinics"
          value={s?.newClinicsInPeriod}
          hint="Registered in period"
          icon={<TrendingUp className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-growth-new-clinics"
        />
        <StatCard
          label="Branch Adoption"
          value={s ? fmtPct(s.branchAdoptionRate) : undefined}
          hint={
            s
              ? `${s.totalBranches} branches · ${s.avgBranchesPerGroup}/group`
              : undefined
          }
          icon={<GitBranch className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-growth-branch-adoption"
        />
        <StatCard
          label="Doctors Onboarded"
          value={s?.totalDoctors}
          hint={s ? `+${s.newDoctorsInPeriod} in period · ${s.activeDoctors} active` : undefined}
          icon={<Stethoscope className="h-4 w-4" />}
          accent="linear-gradient(135deg,#315CEB,#7C3AED)"
          loading={isLoading}
          testId="stat-growth-total-doctors"
        />
        <StatCard
          label="Portal Acceptance"
          value={s ? fmtPct(s.portalAcceptanceRate) : undefined}
          hint={
            s
              ? `${s.acceptedDoctors} of ${s.invitedDoctors} invited doctors`
              : undefined
          }
          icon={<UserCheck className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-growth-portal-acceptance"
        />
      </div>

      {/* Main Growth Trend Chart */}
      <Panel
        title="Clinic & Doctor Registration Trend"
        subtitle="New clinics and doctors registered over the selected window alongside cumulative network size"
        bodyClass="p-5"
      >
        {isLoading ? (
          <Skeleton className="h-[280px] w-full rounded-xl" />
        ) : !data?.trend.length ? (
          <EmptyState title="No registration data" description="Adjust your date range or filters." />
        ) : (
          <div className="h-[290px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data.trend} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="cumClinicsGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={PALETTE.royal} stopOpacity={0.22} />
                    <stop offset="95%" stopColor={PALETTE.royal} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} />
                <YAxis
                  yAxisId="left"
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  yAxisId="right"
                  orientation="right"
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Area
                  yAxisId="right"
                  type="monotone"
                  dataKey="cumulativeClinics"
                  name="Total Clinics (Cumulative)"
                  stroke={PALETTE.navy}
                  fill="url(#cumClinicsGrad)"
                  strokeWidth={2}
                />
                <Bar
                  yAxisId="left"
                  dataKey="newClinics"
                  name="New Clinics"
                  fill={PALETTE.azure}
                  radius={[5, 5, 0, 0]}
                  maxBarSize={28}
                />
                <Line
                  yAxisId="left"
                  type="monotone"
                  dataKey="newDoctors"
                  name="New Doctors"
                  stroke={PALETTE.teal}
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      {/* Split Charts Row */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Panel title="Individual vs. Group Clinics" subtitle="Account structure split" bodyClass="p-5">
          {isLoading ? (
            <Skeleton className="h-[220px] w-full rounded-xl" />
          ) : !s || s.totalClinics === 0 ? (
            <EmptyState title="No clinics in scope" />
          ) : (
            <div className="flex flex-col items-center gap-3">
              <div className="h-[180px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={data.typeSplit}
                      dataKey="count"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={74}
                      paddingAngle={3}
                    >
                      {data.typeSplit.map((entry) => (
                        <Cell key={entry.key} fill={TYPE_COLORS[entry.key] || PALETTE.royal} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="grid w-full grid-cols-2 gap-2">
                {data.typeSplit.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2 text-xs"
                  >
                    <span className="flex items-center gap-1.5 font-medium text-[#172B4D]">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: TYPE_COLORS[item.key] }}
                      />
                      {item.name}
                    </span>
                    <span className="font-mono font-semibold text-[#172B4D]">
                      {item.count} ({item.pct}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Panel>

        <Panel title="Clinic Status Breakdown" subtitle="Active, pending, and suspended accounts" bodyClass="p-5">
          {isLoading ? (
            <Skeleton className="h-[220px] w-full rounded-xl" />
          ) : !s || s.totalClinics === 0 ? (
            <EmptyState title="No clinics in scope" />
          ) : (
            <div className="flex flex-col items-center gap-3">
              <div className="h-[180px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={data.statusSplit}
                      dataKey="count"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={48}
                      outerRadius={74}
                      paddingAngle={3}
                    >
                      {data.statusSplit.map((entry) => (
                        <Cell key={entry.key} fill={STATUS_COLORS[entry.key] || PALETTE.slate} />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="grid w-full grid-cols-3 gap-1.5">
                {data.statusSplit.map((item) => (
                  <div
                    key={item.key}
                    className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-2.5 py-2 text-center text-xs"
                  >
                    <div className="flex items-center justify-center gap-1 text-[11px] text-[#5A6B89]">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: STATUS_COLORS[item.key] }}
                      />
                      {item.name}
                    </div>
                    <div className="mt-0.5 font-mono font-bold text-[#172B4D]">{item.count}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Panel>

        <Panel title="Doctor Portal Onboarding" subtitle="Invite & portal-link acceptance" bodyClass="p-5">
          {isLoading ? (
            <Skeleton className="h-[220px] w-full rounded-xl" />
          ) : !s || s.totalDoctors === 0 ? (
            <EmptyState title="No doctors in scope" />
          ) : (
            <div className="h-[235px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.doctorPortalSplit}
                  layout="vertical"
                  margin={{ top: 4, right: 18, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={108}
                    tick={{ fontSize: 11, fill: '#172B4D' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Bar dataKey="count" name="Doctors" radius={[0, 6, 6, 0]} maxBarSize={24}>
                    {data.doctorPortalSplit.map((entry) => (
                      <Cell key={entry.key} fill={PORTAL_COLORS[entry.key] || PALETTE.royal} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Clinic Growth & Onboarding Table */}
      <Panel
        title="Clinic Network & Onboarding Breakdown"
        subtitle={`${rows.length} clinic${rows.length === 1 ? '' : 's'} in current scope`}
        actions={
          <CsvExportButton
            report="growth"
            params={params}
            canDownload={canDownload}
            disabled={isLoading || rows.length === 0}
            testId="button-export-growth-csv"
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={7} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No clinics match these filters"
            description="Try expanding your clinic or specialization filters to see network growth details."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px]" data-testid="table-growth-clinics">
              <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                <tr>
                  <SortableTh label="Clinic" colKey="clinicName" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Type" colKey="clinicType" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Status" colKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Registered" colKey="registeredAt" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                  <SortableTh label="Branches" colKey="branchCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Doctors" colKey="doctorCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                  <SortableTh label="Portal Accepted" colKey="portalAcceptanceRate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} align="right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {sorted.map((row) => (
                  <tr key={row.clinicId} className="hover:bg-[#F7FAFF]">
                    <td className={td}>
                      <div className="font-semibold text-[#172B4D]">{row.clinicName}</div>
                      <div className="text-[11.5px] text-[#718096]">
                        {[row.city, row.state].filter(Boolean).join(', ') || `/${row.slug}`}
                      </div>
                    </td>
                    <td className={td}>
                      <StatusPill tone={row.clinicType === 'group' ? 'navy' : 'teal'} dot={false}>
                        {row.clinicType}
                      </StatusPill>
                    </td>
                    <td className={td}>
                      <StatusPill tone={statusTone(row.status)}>{row.status}</StatusPill>
                    </td>
                    <td className={`${td} whitespace-nowrap font-mono text-[12px] text-[#5A6B89]`}>
                      {fmtDateTime(row.registeredAt)}
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      <span className="font-semibold">{row.branchCount}</span>
                      {row.branchCount > 0 && (
                        <span className="ml-1 text-[11px] text-[#718096]">({row.activeBranchCount} act)</span>
                      )}
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      <span className="font-semibold">{row.doctorCount}</span>
                      <span className="ml-1 text-[11px] text-[#718096]">({row.activeDoctorCount} act)</span>
                    </td>
                    <td className={`${td} text-right font-mono`}>
                      <span className="font-semibold text-[#172B4D]">
                        {row.acceptedPortalDoctors}/{row.invitedDoctors}
                      </span>
                      <span className="ml-1.5 text-[11px] text-[#5A6B89]">
                        ({fmtPct(row.portalAcceptanceRate)})
                      </span>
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
