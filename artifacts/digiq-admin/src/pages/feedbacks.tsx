import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  MapPin,
  MessageSquareQuote,
  Phone,
  RotateCw,
  Search,
  Star,
  Stethoscope,
  Trash2,
  User,
  X,
  XCircle,
} from 'lucide-react';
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
  type Tone,
} from '@/components/kit';
import { ConfirmDialog } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { errorMessage, fmtDateTime, humanize, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import {
  deleteAdminFeedback,
  fetchAdminFeedbackList,
  moderateAdminFeedback,
  type AdminFeedbackItem,
  type FeedbackAuthorRole,
  type FeedbackModerationStatus,
} from '@/lib/feedback-api';

function statusTone(status: FeedbackModerationStatus): Tone {
  if (status === 'approved') return 'success';
  if (status === 'rejected') return 'failure';
  return 'warning';
}

function roleTone(role: FeedbackAuthorRole): Tone {
  if (role === 'patient') return 'teal';
  if (role === 'clinic') return 'info';
  return 'navy';
}

function StarIcons({ rating, size = 'sm' }: { rating: number; size?: 'sm' | 'md' }) {
  const cls = size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5';
  const rounded = Math.round(rating);
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${rating} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`${cls} ${
            n <= rounded
              ? 'fill-amber-400 text-amber-400'
              : 'fill-slate-100 text-slate-300'
          }`}
        />
      ))}
    </span>
  );
}

export default function FeedbacksPage() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const [roleFilter, setRoleFilter] = useState<'all' | FeedbackAuthorRole>('all');
  const [ratingFilter, setRatingFilter] = useState<'all' | string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackModerationStatus>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [detailItem, setDetailItem] = useState<AdminFeedbackItem | null>(null);
  const [moderationNote, setModerationNote] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AdminFeedbackItem | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (detailItem) {
      setModerationNote(detailItem.moderationNote ?? '');
    }
  }, [detailItem?.id]);

  const parsedRating = ratingFilter === 'all' ? null : Number(ratingFilter);

  const listQuery = useQuery({
    queryKey: ['admin-feedback-list', roleFilter, parsedRating, statusFilter, debouncedSearch, page],
    queryFn: () =>
      fetchAdminFeedbackList({
        role: roleFilter,
        rating: parsedRating,
        status: statusFilter,
        search: debouncedSearch,
        page,
        pageSize: 15,
      }),
  });

  const invalidateFeedbackQueries = () => {
    qc.invalidateQueries({ queryKey: ['admin-feedback-list'] });
    qc.invalidateQueries({ queryKey: ['admin-feedback-summary'] });
    qc.invalidateQueries({ queryKey: ['superadmin-report-feedback'] });
    qc.invalidateQueries({ queryKey: ['public-website-feedback'] });
  };

  const moderateMutation = useMutation({
    mutationFn: ({
      id,
      status,
      note,
    }: {
      id: string;
      status: FeedbackModerationStatus;
      note?: string | null;
    }) => moderateAdminFeedback(id, { status, ...(note !== undefined ? { note } : {}) }),
    onSuccess: (res, vars) => {
      invalidateFeedbackQueries();
      if (detailItem && detailItem.id === res.feedback.id) {
        setDetailItem(res.feedback);
      }
      const actionLabel =
        vars.status === 'approved'
          ? 'Feedback approved & published'
          : vars.status === 'rejected'
            ? 'Feedback rejected'
            : 'Feedback unpublished (moved to pending)';
      toast({
        title: actionLabel,
        description: `${res.feedback.authorName} (${res.feedback.rating}★)`,
      });
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Moderation failed',
        description: errorMessage(err),
        variant: 'destructive',
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteAdminFeedback(id),
    onSuccess: (_res, id) => {
      invalidateFeedbackQueries();
      if (detailItem?.id === id) setDetailItem(null);
      setDeleteTarget(null);
      toast({
        title: 'Feedback removed',
        description: 'The feedback entry has been removed from public and moderation views.',
      });
    },
    onError: (err) => {
      if (isUnauthorized(err)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Remove failed',
        description: errorMessage(err),
        variant: 'destructive',
      });
    },
  });

  const summary = listQuery.data?.summary;
  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = listQuery.data?.totalPages ?? 1;

  const hasFilters =
    roleFilter !== 'all' ||
    ratingFilter !== 'all' ||
    statusFilter !== 'all' ||
    searchInput.trim().length > 0;

  const resetFilters = () => {
    setRoleFilter('all');
    setRatingFilter('all');
    setStatusFilter('all');
    setSearchInput('');
    setDebouncedSearch('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations & Reputation"
        title="Feedback Moderation"
        description="Review ratings submitted by patients, clinics, and doctors. Approve standout feedback to publish it on the public website carousel, or unpublish and reject entries."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => listQuery.refetch()}
            disabled={listQuery.isFetching}
            className="rounded-xl"
            data-testid="button-refresh-feedbacks"
          >
            <RotateCw className={`mr-1.5 h-4 w-4 ${listQuery.isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div
          className="glass-card rise relative overflow-hidden p-5 transition-transform duration-200 hover:-translate-y-0.5"
          data-testid="card-feedback-overall-avg"
        >
          <div
            className="absolute inset-x-0 top-0 h-[3px]"
            style={{ background: 'linear-gradient(135deg,#D97706,#F59E0B)' }}
          />
          <div className="flex items-start justify-between">
            <span className="text-[12px] font-semibold uppercase tracking-wider text-[#718096]">
              Average Rating
            </span>
            <span
              className="grid h-9 w-9 place-items-center rounded-xl text-white"
              style={{ background: 'linear-gradient(135deg,#D97706,#F59E0B)' }}
            >
              <Star className="h-4 w-4 fill-white" />
            </span>
          </div>
          {listQuery.isLoading ? (
            <Skeleton className="mt-3 h-9 w-28" />
          ) : (
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className="font-mono text-[32px] font-semibold tracking-tight text-[#172B4D]"
                data-testid="stat-feedback-avg-rating"
              >
                {summary?.overallAverageRating !== null && summary?.overallAverageRating !== undefined
                  ? summary.overallAverageRating.toFixed(2)
                  : '—'}
              </span>
              <span className="font-mono text-sm font-medium text-[#718096]">/ 5.0</span>
            </div>
          )}
          <div className="mt-2 flex items-center justify-between gap-2 text-xs text-[#718096]">
            {summary?.overallAverageRating ? (
              <StarIcons rating={summary.overallAverageRating} />
            ) : (
              <span>No ratings yet</span>
            )}
            <span className="font-mono font-semibold text-[#172B4D]" data-testid="stat-feedback-total">
              {summary?.totalCount ?? 0} total
            </span>
          </div>
        </div>

        <StatCard
          label="Approved (Live)"
          value={summary?.statusCounts.approved ?? 0}
          hint="Visible on the website carousel"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#059669,#10B981)"
          loading={listQuery.isLoading}
          testId="stat-feedback-approved"
        />

        <StatCard
          label="Pending Review"
          value={summary?.statusCounts.pending ?? 0}
          hint="Awaiting admin moderation"
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={listQuery.isLoading}
          testId="stat-feedback-pending"
        />

        <StatCard
          label="Rejected"
          value={summary?.statusCounts.rejected ?? 0}
          hint="Hidden from public showcase"
          icon={<XCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#BE123C,#F43F5E)"
          loading={listQuery.isLoading}
          testId="stat-feedback-rejected"
        />
      </div>

      {/* Star Breakdown & Role-wise Calculated Averages */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Panel
          title="Star Rating Breakdown"
          subtitle="Click any rating tier to filter reviews below"
          className="lg:col-span-5"
          bodyClass="p-5 space-y-2.5"
        >
          {listQuery.isLoading ? (
            <div className="space-y-2.5">
              {[5, 4, 3, 2, 1].map((s) => (
                <Skeleton key={s} className="h-6 w-full rounded-lg" />
              ))}
            </div>
          ) : (
            (summary?.starDistribution ?? []).map((row) => {
              const active = ratingFilter === String(row.rating);
              return (
                <button
                  key={row.rating}
                  type="button"
                  onClick={() => {
                    setRatingFilter(active ? 'all' : String(row.rating));
                    setPage(1);
                  }}
                  data-testid={`button-star-tier-${row.rating}`}
                  className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-1.5 text-left transition-colors ${
                    active ? 'bg-[#EAF0FE] ring-1 ring-[#315CEB]/30' : 'hover:bg-[#F8FAFE]'
                  }`}
                >
                  <span className="flex w-12 shrink-0 items-center gap-1 font-mono text-xs font-bold text-[#172B4D]">
                    {row.rating}
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                  </span>
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[#EEF2FA]">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, row.sharePct))}%` }}
                    />
                  </div>
                  <span className="w-16 shrink-0 text-right font-mono text-xs font-semibold text-[#172B4D]">
                    {row.count} <span className="text-[10px] text-[#718096]">({row.sharePct}%)</span>
                  </span>
                </button>
              );
            })
          )}
        </Panel>

        <Panel
          title="Role-Wise Average Ratings"
          subtitle="Calculated separately across patients, clinics, and doctors"
          className="lg:col-span-7"
          bodyClass="p-5"
        >
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
            {(
              [
                {
                  key: 'patient' as const,
                  label: 'Patients',
                  icon: User,
                  gradient: 'from-[#0B8E9B] to-[#12BFD0]',
                  bg: 'bg-[#F0FDFE] border-[#CBEFF4]',
                },
                {
                  key: 'clinic' as const,
                  label: 'Clinics',
                  icon: Building2,
                  gradient: 'from-[#172C83] to-[#315CEB]',
                  bg: 'bg-[#F3F7FF] border-[#D6E3FA]',
                },
                {
                  key: 'doctor' as const,
                  label: 'Doctors',
                  icon: Stethoscope,
                  gradient: 'from-[#4338CA] to-[#6366F1]',
                  bg: 'bg-[#F5F5FF] border-[#DDDDFB]',
                },
              ] as const
            ).map((roleMeta) => {
              const stat = summary?.byRole[roleMeta.key];
              const Icon = roleMeta.icon;
              const isSelected = roleFilter === roleMeta.key;
              return (
                <button
                  key={roleMeta.key}
                  type="button"
                  onClick={() => {
                    setRoleFilter(isSelected ? 'all' : roleMeta.key);
                    setPage(1);
                  }}
                  data-testid={`card-role-avg-${roleMeta.key}`}
                  className={`flex flex-col justify-between rounded-2xl border p-4 text-left transition-all hover:-translate-y-0.5 ${
                    isSelected
                      ? 'border-[#315CEB] bg-[#EAF0FE]/70 ring-1 ring-[#315CEB]/30'
                      : roleMeta.bg
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#455E87]">
                      {roleMeta.label}
                    </span>
                    <span
                      className={`grid h-8 w-8 place-items-center rounded-xl bg-gradient-to-br ${roleMeta.gradient} text-white`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <div className="mt-3">
                    {listQuery.isLoading ? (
                      <Skeleton className="h-7 w-20" />
                    ) : (
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono text-2xl font-bold text-[#172B4D]">
                          {stat?.averageRating !== null && stat?.averageRating !== undefined
                            ? stat.averageRating.toFixed(2)
                            : '—'}
                        </span>
                        <span className="text-xs font-medium text-[#718096]">/ 5</span>
                      </div>
                    )}
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#5A6B89]">
                      {stat?.averageRating ? (
                        <StarIcons rating={stat.averageRating} />
                      ) : (
                        <span>No ratings</span>
                      )}
                      <span className="font-mono font-semibold">{stat?.count ?? 0}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </Panel>
      </div>

      {/* Moderation Table Panel */}
      <Panel
        title="Submitted Feedbacks"
        subtitle={
          listQuery.isLoading
            ? 'Loading reviews…'
            : `Showing ${items.length} of ${total} matching review${total === 1 ? '' : 's'}`
        }
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { value: 'all', label: 'All', count: summary?.totalCount },
                { value: 'pending', label: 'Pending', count: summary?.statusCounts.pending },
                { value: 'approved', label: 'Approved', count: summary?.statusCounts.approved },
                { value: 'rejected', label: 'Rejected', count: summary?.statusCounts.rejected },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.value;
              return (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => {
                    setStatusFilter(pill.value);
                    setPage(1);
                  }}
                  data-testid={`pill-status-${pill.value}`}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                    active
                      ? 'bg-[#172C83] text-white shadow-xs'
                      : 'border border-[#DCE6F7] bg-white text-[#455E87] hover:bg-[#F1F6FF]'
                  }`}
                >
                  <span>{pill.label}</span>
                  {pill.count !== undefined && (
                    <span
                      className={`rounded-md px-1.5 py-0.2 font-mono text-[10px] ${
                        active ? 'bg-white/20 text-white' : 'bg-[#EEF2FA] text-[#455E87]'
                      }`}
                    >
                      {pill.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        }
      >
        {/* Filter Bar */}
        <div className="border-b border-[#E6ECF7] bg-[#F8FAFE]/70 px-4 py-3.5 sm:px-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
            <div className="relative lg:col-span-5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by author, clinic, city, phone, or review text…"
                className="h-10 rounded-xl bg-white pl-9 text-xs"
                data-testid="input-feedback-search"
              />
            </div>

            <div className="lg:col-span-2">
              <Select
                value={roleFilter}
                onValueChange={(v) => {
                  setRoleFilter(v as 'all' | FeedbackAuthorRole);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-10 rounded-xl bg-white text-xs" data-testid="select-feedback-role">
                  <SelectValue placeholder="All Roles" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Roles</SelectItem>
                  <SelectItem value="patient">Patients</SelectItem>
                  <SelectItem value="clinic">Clinics</SelectItem>
                  <SelectItem value="doctor">Doctors</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="lg:col-span-2">
              <Select
                value={ratingFilter}
                onValueChange={(v) => {
                  setRatingFilter(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-10 rounded-xl bg-white text-xs" data-testid="select-feedback-rating">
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
            </div>

            <div className="lg:col-span-2">
              <Select
                value={statusFilter}
                onValueChange={(v) => {
                  setStatusFilter(v as 'all' | FeedbackModerationStatus);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-10 rounded-xl bg-white text-xs" data-testid="select-feedback-status">
                  <SelectValue placeholder="All Statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="pending">Pending Review</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-end lg:col-span-1">
              {hasFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={resetFilters}
                  className="h-10 rounded-xl text-xs font-semibold text-[#315CEB] hover:bg-[#EAF0FE]"
                  data-testid="button-reset-feedback-filters"
                >
                  <X className="mr-1 h-3.5 w-3.5" />
                  Clear
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* Table Body */}
        {listQuery.isError ? (
          <ErrorState message={errorMessage(listQuery.error)} onRetry={() => listQuery.refetch()} />
        ) : listQuery.isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<MessageSquareQuote className="h-5 w-5" />}
            title={hasFilters ? 'No reviews match these filters' : 'No feedback submitted yet'}
            description={
              hasFilters
                ? 'Try clearing your search or switching role, rating, or status filters.'
                : 'Reviews submitted from Patient, Clinic, and Doctor portals will appear here for moderation.'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full" data-testid="table-admin-feedbacks">
                <thead className="bg-[#F8FAFE]">
                  <tr>
                    <th className={th}>Author & Role</th>
                    <th className={th}>Rating</th>
                    <th className={th}>Feedback & Context</th>
                    <th className={th}>Status</th>
                    <th className={th}>Submitted</th>
                    <th className={`${th} text-right`}>Moderation Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {items.map((item) => {
                    const isMutatingThis =
                      moderateMutation.isPending && moderateMutation.variables?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-[#F8FAFE]/90"
                        data-testid={`row-feedback-${item.id}`}
                      >
                        <td className={`${td} min-w-[180px]`}>
                          <div className="font-semibold text-[#172B4D]">{item.authorName}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <StatusPill tone={roleTone(item.authorRole)} dot={false}>
                              {item.roleLabel}
                            </StatusPill>
                            {item.authorCity && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] text-[#718096]">
                                <MapPin className="h-3 w-3" />
                                {item.authorCity}
                              </span>
                            )}
                          </div>
                          {item.authorPhone && (
                            <div className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-[#718096]">
                              <Phone className="h-3 w-3" />
                              {item.authorPhone}
                            </div>
                          )}
                        </td>

                        <td className={`${td} whitespace-nowrap`}>
                          <div className="flex items-center gap-1.5">
                            <StarIcons rating={item.rating} />
                            <span className="font-mono text-xs font-bold text-[#172B4D]">
                              {item.rating}.0
                            </span>
                          </div>
                        </td>

                        <td className={`${td} max-w-[360px]`}>
                          {item.comment ? (
                            <p className="line-clamp-2 text-[13px] leading-relaxed text-[#172B4D]">
                              &ldquo;{item.comment}&rdquo;
                            </p>
                          ) : (
                            <p className="text-xs italic text-[#94A3B8]">Rating only (no written comment)</p>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#718096]">
                            {item.clinicName && (
                              <span className="inline-flex items-center gap-1 font-medium text-[#455E87]">
                                <Building2 className="h-3 w-3 text-[#315CEB]" />
                                {item.clinicName}
                                {item.branchName ? ` · ${item.branchName}` : ''}
                              </span>
                            )}
                            {item.bookingTokenCode && (
                              <span className="font-mono text-[10.5px] text-[#5A6B89]">
                                Token {item.bookingTokenCode}
                              </span>
                            )}
                            <span className="capitalize">{humanize(item.source)}</span>
                          </div>
                        </td>

                        <td className={`${td} whitespace-nowrap`}>
                          <StatusPill
                            tone={statusTone(item.moderationStatus)}
                            testId={`status-feedback-${item.id}`}
                          >
                            {item.moderationStatusLabel}
                          </StatusPill>
                          {item.moderatedByName && (
                            <div className="mt-1 text-[10.5px] text-[#718096]">
                              by {item.moderatedByName}
                            </div>
                          )}
                        </td>

                        <td className={`${td} whitespace-nowrap font-mono text-xs text-[#5A6B89]`}>
                          {fmtDateTime(item.createdAt)}
                        </td>

                        <td className={`${td} whitespace-nowrap text-right`}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {item.moderationStatus !== 'approved' && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={isMutatingThis}
                                onClick={() =>
                                  moderateMutation.mutate({ id: item.id, status: 'approved' })
                                }
                                data-testid={`button-approve-feedback-${item.id}`}
                                className="h-8 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white hover:bg-emerald-700"
                              >
                                <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                                Approve
                              </Button>
                            )}

                            {item.moderationStatus === 'approved' && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isMutatingThis}
                                onClick={() =>
                                  moderateMutation.mutate({ id: item.id, status: 'pending' })
                                }
                                data-testid={`button-unpublish-feedback-${item.id}`}
                                className="h-8 rounded-lg border-amber-300 bg-amber-50 px-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                              >
                                <EyeOff className="mr-1 h-3.5 w-3.5" />
                                Unpublish
                              </Button>
                            )}

                            {item.moderationStatus !== 'rejected' && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={isMutatingThis}
                                onClick={() =>
                                  moderateMutation.mutate({ id: item.id, status: 'rejected' })
                                }
                                data-testid={`button-reject-feedback-${item.id}`}
                                className="h-8 rounded-lg border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                              >
                                <XCircle className="mr-1 h-3.5 w-3.5" />
                                Reject
                              </Button>
                            )}

                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setDetailItem(item)}
                              title="Inspect & add note"
                              data-testid={`button-inspect-feedback-${item.id}`}
                              className="h-8 w-8 rounded-lg p-0 text-[#455E87] hover:bg-[#EAF0FE] hover:text-[#172C83]"
                            >
                              <Eye className="h-4 w-4" />
                            </Button>

                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setDeleteTarget(item)}
                              title="Remove feedback"
                              data-testid={`button-delete-feedback-${item.id}`}
                              className="h-8 w-8 rounded-lg p-0 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-5 py-3.5 text-xs text-[#5A6B89]">
                <span>
                  Page <strong className="text-[#172B4D]">{page}</strong> of{' '}
                  <strong className="text-[#172B4D]">{totalPages}</strong> · {total} reviews
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 rounded-lg text-xs"
                    data-testid="button-feedback-prev-page"
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 rounded-lg text-xs"
                    data-testid="button-feedback-next-page"
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Detail & Moderation Note Dialog */}
      <Dialog open={Boolean(detailItem)} onOpenChange={(open) => !open && setDetailItem(null)}>
        <DialogContent className="max-w-lg rounded-2xl">
          {detailItem && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone={roleTone(detailItem.authorRole)} dot={false}>
                    {detailItem.roleLabel}
                  </StatusPill>
                  <StatusPill tone={statusTone(detailItem.moderationStatus)}>
                    {detailItem.moderationStatusLabel}
                  </StatusPill>
                </div>
                <DialogTitle className="mt-2 text-lg font-extrabold text-[#172B4D]">
                  {detailItem.authorName}
                </DialogTitle>
                <DialogDescription className="text-xs text-[#718096]">
                  Submitted {fmtDateTime(detailItem.createdAt)} · Source:{' '}
                  {humanize(detailItem.source)}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4 py-2">
                <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-4 py-3">
                  <div className="flex items-center gap-2">
                    <StarIcons rating={detailItem.rating} size="md" />
                    <span className="font-mono text-sm font-bold text-[#172B4D]">
                      {detailItem.rating} / 5
                    </span>
                  </div>
                  {detailItem.clinicName && (
                    <span className="text-xs font-semibold text-[#315CEB]">
                      {detailItem.clinicName}
                      {detailItem.branchName ? ` (${detailItem.branchName})` : ''}
                    </span>
                  )}
                </div>

                <div className="rounded-xl border border-[#E6ECF7] bg-white p-4">
                  <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#718096]">
                    Submitted Comment
                  </div>
                  {detailItem.comment ? (
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-[#172B4D]">
                      {detailItem.comment}
                    </p>
                  ) : (
                    <p className="text-sm italic text-[#94A3B8]">
                      No written comment was included with this rating.
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="moderation-note" className="text-xs font-semibold text-[#455E87]">
                    Internal Moderation Note (optional)
                  </Label>
                  <Textarea
                    id="moderation-note"
                    value={moderationNote}
                    onChange={(e) => setModerationNote(e.target.value)}
                    rows={3}
                    placeholder="Add context for approving, unpublishing, or rejecting this review…"
                    className="rounded-xl text-sm"
                    data-testid="textarea-moderation-note"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={moderateMutation.isPending}
                    onClick={() =>
                      moderateMutation.mutate({
                        id: detailItem.id,
                        status: 'pending',
                        note: moderationNote,
                      })
                    }
                    className="rounded-xl border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100"
                    data-testid="button-dialog-unpublish"
                  >
                    <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                    Move to Pending
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={moderateMutation.isPending}
                    onClick={() =>
                      moderateMutation.mutate({
                        id: detailItem.id,
                        status: 'rejected',
                        note: moderationNote,
                      })
                    }
                    className="rounded-xl border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                    data-testid="button-dialog-reject"
                  >
                    <XCircle className="mr-1.5 h-3.5 w-3.5" />
                    Reject
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={moderateMutation.isPending}
                    onClick={() =>
                      moderateMutation.mutate({
                        id: detailItem.id,
                        status: 'approved',
                        note: moderationNote,
                      })
                    }
                    className="rounded-xl bg-emerald-600 text-white hover:bg-emerald-700"
                    data-testid="button-dialog-approve"
                  >
                    <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                    Approve & Publish
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title="Remove feedback entry?"
        description={
          deleteTarget
            ? `This will remove ${deleteTarget.authorName}'s ${deleteTarget.rating}-star review from moderation lists, analytics, and the public website carousel.`
            : ''
        }
        confirmLabel="Remove Feedback"
        pending={deleteMutation.isPending}
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
        }}
        testId="delete-feedback"
      />
    </div>
  );
}
