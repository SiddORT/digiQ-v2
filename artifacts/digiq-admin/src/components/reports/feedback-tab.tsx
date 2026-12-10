import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CheckCircle2,
  Clock,
  MessageSquareQuote,
  Star,
  ThumbsUp,
} from 'lucide-react';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { errorMessage, fmtDateTime, humanize } from '@/lib/auth';
import {
  fetchFeedbackReport,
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

const STAR_BAR_COLORS: Record<number, string> = {
  5: '#10B981',
  4: '#087DE5',
  3: '#F59E0B',
  2: '#FB923C',
  1: '#E11D48',
};

const ROLE_BAR_COLORS: Record<string, string> = {
  patient: '#12BFD0',
  clinic: '#315CEB',
  doctor: '#7C3AED',
};

function statusTone(status: 'pending' | 'approved' | 'rejected'): Tone {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'failure';
  return 'warning';
}

function roleTone(role: 'patient' | 'clinic' | 'doctor'): Tone {
  if (role === 'patient') return 'teal';
  if (role === 'clinic') return 'info';
  return 'navy';
}

export function FeedbackReportTab({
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
  const [role, setRole] = useState<'all' | 'patient' | 'clinic' | 'doctor'>('all');
  const [rating, setRating] = useState<string>('all');
  const [status, setStatus] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');

  const mergedParams: ReportFilterParams = useMemo(
    () => ({
      ...params,
      granularity,
      role,
      rating: rating === 'all' ? null : Number(rating),
      status,
    }),
    [params, granularity, role, rating, status],
  );

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['superadmin-report-feedback', mergedParams],
    queryFn: () => fetchFeedbackReport(mergedParams),
  });

  const rows = data?.rows ?? [];
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, 'createdAt', 'desc');

  if (isError) {
    return (
      <Panel>
        <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
      </Panel>
    );
  }

  const s = data?.summary;
  const trendData = data?.trend ?? [];
  const starData = (data?.starDistribution ?? []).map((item) => ({
    ...item,
    starLabel: `${item.rating} ★`,
  }));
  const roleData = (data?.roleBreakdown ?? []).map((item) => ({
    ...item,
    avgScore: item.averageRating ?? 0,
  }));

  const hasTrendRatings = trendData.some((pt) => pt.count > 0);

  return (
    <div className="space-y-5" data-testid="tab-panel-feedback">
      {/* Feedback-Specific Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE6F7] bg-white/85 px-4 py-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-bold uppercase tracking-wider text-[#5A6B89]">
            Feedback Filters:
          </span>
          <Select
            value={role}
            onValueChange={(v) => setRole(v as 'all' | 'patient' | 'clinic' | 'doctor')}
          >
            <SelectTrigger className="h-9 w-[140px] rounded-xl text-xs" data-testid="select-feedback-report-role">
              <SelectValue placeholder="All Roles" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Roles</SelectItem>
              <SelectItem value="patient">Patients</SelectItem>
              <SelectItem value="clinic">Clinics</SelectItem>
              <SelectItem value="doctor">Doctors</SelectItem>
            </SelectContent>
          </Select>

          <Select value={rating} onValueChange={setRating}>
            <SelectTrigger className="h-9 w-[135px] rounded-xl text-xs" data-testid="select-feedback-report-rating">
              <SelectValue placeholder="All Ratings" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Ratings</SelectItem>
              <SelectItem value="5">5 Stars</SelectItem>
              <SelectItem value="4">4 Stars</SelectItem>
              <SelectItem value="3">3 Stars</SelectItem>
              <SelectItem value="2">2 Stars</SelectItem>
              <SelectItem value="1">1 Star</SelectItem>
            </SelectContent>
          </Select>

          <Select
            value={status}
            onValueChange={(v) => setStatus(v as 'all' | 'pending' | 'approved' | 'rejected')}
          >
            <SelectTrigger className="h-9 w-[150px] rounded-xl text-xs" data-testid="select-feedback-report-status">
              <SelectValue placeholder="All Statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="pending">Pending Review</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[#5A6B89]">Trend:</span>
          <Select
            value={granularity}
            onValueChange={(v) => onGranularityChange(v as GranularityOption)}
          >
            <SelectTrigger className="h-9 w-[125px] rounded-xl text-xs" data-testid="select-feedback-report-granularity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">Auto</SelectItem>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Average Rating"
          value={
            s?.overallAverageRating !== null && s?.overallAverageRating !== undefined
              ? `${s.overallAverageRating.toFixed(2)} / 5`
              : '—'
          }
          hint={s ? `Across ${s.totalFeedback} review${s.totalFeedback === 1 ? '' : 's'}` : undefined}
          icon={<Star className="h-4 w-4 fill-white" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-report-feedback-avg"
        />
        <StatCard
          label="Positive Ratings (4–5★)"
          value={s ? fmtPct(s.positiveRate) : undefined}
          hint={s ? `${s.positiveCount} positive · ${s.negativeCount} low (1–2★)` : undefined}
          icon={<ThumbsUp className="h-4 w-4" />}
          accent="linear-gradient(135deg,#059669,#10B981)"
          loading={isLoading}
          testId="stat-report-feedback-positive"
        />
        <StatCard
          label="Approved Reviews"
          value={s?.approvedCount}
          hint={s ? `${fmtPct(s.approvalRate)} approval rate` : undefined}
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-report-feedback-approved"
        />
        <StatCard
          label="Pending Moderation"
          value={s?.pendingCount}
          hint={s ? `${s.rejectedCount} rejected in period` : undefined}
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-report-feedback-pending"
        />
      </div>

      {/* Rating Trend & Star Distribution */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Panel
          title="Rating Trend Over Time"
          subtitle={`Average rating (1–5) alongside review volume (${data?.granularity ?? granularity})`}
          className="lg:col-span-7"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[280px] w-full rounded-xl" />
          ) : !hasTrendRatings ? (
            <EmptyState
              icon={<Star className="h-5 w-5" />}
              title="No ratings in this date window"
              description="Submit or broaden your date range and filters to inspect rating trends."
            />
          ) : (
            <div className="h-[280px] w-full" data-testid="chart-feedback-trend">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={trendData} margin={{ top: 10, right: 16, left: -8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} tickLine={false} />
                  <YAxis
                    yAxisId="rating"
                    domain={[0, 5]}
                    ticks={[1, 2, 3, 4, 5]}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    yAxisId="volume"
                    orientation="right"
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar
                    yAxisId="volume"
                    dataKey="count"
                    name="Reviews"
                    fill="#DCE6F7"
                    radius={[5, 5, 0, 0]}
                    maxBarSize={26}
                  />
                  <Line
                    yAxisId="rating"
                    type="monotone"
                    dataKey="averageRating"
                    name="Avg Rating"
                    stroke={PALETTE.amber}
                    strokeWidth={2.5}
                    dot={{ r: 3.5, fill: PALETTE.amber }}
                    connectNulls
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel
          title="1–5 Star Distribution"
          subtitle="Share of reviews across each star rating"
          className="lg:col-span-5"
          bodyClass="p-5"
        >
          {isLoading ? (
            <Skeleton className="h-[280px] w-full rounded-xl" />
          ) : !s || s.totalFeedback === 0 ? (
            <EmptyState
              title="No star distribution yet"
              description="Ratings distribution will populate as feedback is submitted."
            />
          ) : (
            <div className="h-[280px] w-full" data-testid="chart-feedback-star-dist">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={starData}
                  layout="vertical"
                  margin={{ top: 4, right: 24, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" horizontal={false} />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748B' }} />
                  <YAxis
                    type="category"
                    dataKey="starLabel"
                    width={48}
                    tick={{ fontSize: 12, fontWeight: 700, fill: '#172B4D' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={CHART_TOOLTIP_STYLE}
                    formatter={(val: number, _name: string, props: { payload?: { sharePct?: number } }) => [
                      `${val} (${props.payload?.sharePct ?? 0}%)`,
                      'Reviews',
                    ]}
                  />
                  <Bar dataKey="count" name="Reviews" radius={[0, 6, 6, 0]} maxBarSize={22}>
                    {starData.map((entry) => (
                      <Cell key={entry.rating} fill={STAR_BAR_COLORS[entry.rating] ?? PALETTE.royal} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Role-wise Rating Breakdown */}
      <Panel
        title="Role-Wise Rating Breakdown"
        subtitle="Compare average rating and submission volume across Patients, Clinics, and Doctors"
        bodyClass="p-5"
      >
        {isLoading ? (
          <Skeleton className="h-[220px] w-full rounded-xl" />
        ) : (
          <div className="grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
            <div className="h-[220px] w-full lg:col-span-6" data-testid="chart-feedback-role-breakdown">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={roleData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF7" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 12, fill: '#172B4D' }} tickLine={false} />
                  <YAxis
                    domain={[0, 5]}
                    ticks={[0, 1, 2, 3, 4, 5]}
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={CHART_TOOLTIP_STYLE}
                    formatter={(val: number) => [`${val.toFixed(2)} / 5.0`, 'Average Rating']}
                  />
                  <Bar dataKey="avgScore" name="Avg Rating" radius={[8, 8, 0, 0]} maxBarSize={48}>
                    {roleData.map((entry) => (
                      <Cell key={entry.role} fill={ROLE_BAR_COLORS[entry.role] ?? PALETTE.royal} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-6">
              {roleData.map((item) => (
                <div
                  key={item.role}
                  className="rounded-2xl border border-[#E2EAF6] bg-[#F8FAFE] p-4"
                  data-testid={`report-role-card-${item.role}`}
                >
                  <div className="flex items-center justify-between">
                    <StatusPill tone={roleTone(item.role)} dot={false}>
                      {item.label}
                    </StatusPill>
                    <span className="font-mono text-xs font-semibold text-[#718096]">
                      {item.sharePct}%
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline gap-1.5">
                    <span className="font-mono text-2xl font-bold text-[#172B4D]">
                      {item.averageRating !== null ? item.averageRating.toFixed(2) : '—'}
                    </span>
                    <span className="text-xs text-[#718096]">/ 5.0</span>
                  </div>
                  <div className="mt-1 text-xs text-[#5A6B89]">
                    {item.count} review{item.count === 1 ? '' : 's'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Panel>

      {/* Detailed Feedback Table */}
      <Panel
        title="Feedback Entries"
        subtitle={`${rows.length} review${rows.length === 1 ? '' : 's'} matching active filters`}
        actions={
          <CsvExportButton
            report="feedback"
            params={mergedParams}
            canDownload={canDownload}
            label="Export Feedback CSV"
            testId="button-export-feedback-csv"
            disabled={isLoading || rows.length === 0}
          />
        }
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={<MessageSquareQuote className="h-5 w-5" />}
            title="No feedback records in this range"
            description="Adjust the date range or feedback filters above to see matching reviews."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full" data-testid="table-report-feedback">
              <thead className="bg-[#F8FAFE]">
                <tr>
                  <SortableTh
                    label="Submitted"
                    colKey="createdAt"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <SortableTh
                    label="Author"
                    colKey="authorName"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <SortableTh
                    label="Role"
                    colKey="roleLabel"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <SortableTh
                    label="Clinic"
                    colKey="clinicName"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <SortableTh
                    label="Rating"
                    colKey="rating"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <SortableTh
                    label="Status"
                    colKey="moderationStatus"
                    activeKey={sortKey}
                    dir={sortDir}
                    onSort={toggleSort}
                  />
                  <th className="whitespace-nowrap px-4 py-3 text-left text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                    Comment
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {sorted.map((r) => (
                  <tr key={r.id} className="hover:bg-[#F8FAFE]/80">
                    <td className={`${td} whitespace-nowrap font-mono text-xs text-[#5A6B89]`}>
                      {fmtDateTime(r.createdAt)}
                    </td>
                    <td className={`${td} font-semibold text-[#172B4D]`}>
                      <div>{r.authorName}</div>
                      {r.city && <div className="text-[11px] font-normal text-[#718096]">{r.city}</div>}
                    </td>
                    <td className={td}>
                      <StatusPill tone={roleTone(r.authorRole)} dot={false}>
                        {r.roleLabel}
                      </StatusPill>
                    </td>
                    <td className={td}>
                      <div className="text-[13px] text-[#172B4D]">{r.clinicName || '—'}</div>
                      <div className="text-[11px] capitalize text-[#718096]">{humanize(r.source)}</div>
                    </td>
                    <td className={`${td} whitespace-nowrap`}>
                      <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-0.5 font-mono text-xs font-bold text-amber-800">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        {r.rating}.0
                      </span>
                    </td>
                    <td className={td}>
                      <StatusPill tone={statusTone(r.moderationStatus)}>
                        {r.moderationStatusLabel}
                      </StatusPill>
                    </td>
                    <td className={`${td} max-w-[320px]`}>
                      {r.comment ? (
                        <p className="line-clamp-2 text-xs leading-relaxed text-[#334155]">
                          {r.comment}
                        </p>
                      ) : (
                        <span className="text-xs italic text-[#94A3B8]">—</span>
                      )}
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
