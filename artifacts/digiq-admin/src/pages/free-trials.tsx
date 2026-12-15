import { useState } from 'react';
import { useLocation } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Hourglass,
  Mail,
  MapPin,
  Phone,
  RotateCw,
  Search,
  Stethoscope,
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
  type Tone,
} from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  adminFetchJson,
  errorMessage,
  fmtDateTime,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import type { ClinicTrialInfo } from '@/lib/clinic-api';

interface FreeTrialClinicItem {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: 'individual' | 'group';
  phone: string;
  email: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  status: string;
  createdAt: string | null;
  trial: ClinicTrialInfo;
  branchCount: number;
  doctorCount: number;
}

interface FreeTrialListResponse {
  items: FreeTrialClinicItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    active: number;
    expiringSoon: number;
    expired: number;
  };
}

const CLINICS_API_BASE = `${import.meta.env.BASE_URL}api/clinics`;

const TRIAL_STATUS_META: Record<
  'active' | 'expiring_soon' | 'expired',
  { label: string; tone: Tone }
> = {
  active: { label: 'Active', tone: 'success' },
  expiring_soon: { label: 'Expiring Soon', tone: 'warning' },
  expired: { label: 'Expired', tone: 'failure' },
};

export default function FreeTrialsPage() {
  const [, setLocation] = useLocation();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expiring_soon' | 'expired'>('all');
  const [clinicTypeFilter, setClinicTypeFilter] = useState<'all' | 'individual' | 'group'>('all');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const query = useQuery<FreeTrialListResponse>({
    queryKey: ['admin-free-trials', statusFilter, clinicTypeFilter, search.trim(), page, pageSize],
    queryFn: async () => {
      const params = new URLSearchParams({
        status: statusFilter,
        clinicType: clinicTypeFilter,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set('search', search.trim());
      try {
        return await adminFetchJson<FreeTrialListResponse>(
          `${CLINICS_API_BASE}/free-trials?${params.toString()}`,
        );
      } catch (err) {
        if (isUnauthorized(err)) triggerUnauthorized();
        throw err;
      }
    },
  });

  const data = query.data;
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary ?? { total: 0, active: 0, expiringSoon: 0, expired: 0 };

  const hasFilters = Boolean(search.trim() || statusFilter !== 'all' || clinicTypeFilter !== 'all');

  return (
    <div className="space-y-6" data-testid="page-free-trials">
      <PageHeader
        eyebrow="Operations"
        title="Free Trials"
        description="Track clinics registered on the 30-day free trial, sorted by soonest expiring first."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="gap-1.5"
            data-testid="button-refresh-free-trials"
          >
            <RotateCw className={`h-3.5 w-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Free Trials"
          value={summary.total}
          hint="Clinics on 30-day trial"
          icon={<Hourglass className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={query.isLoading}
          testId="stat-free-trials-total"
        />
        <StatCard
          label="Active Trials"
          value={summary.active}
          hint="More than 5 days remaining"
          icon={<CheckCircle2 className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={query.isLoading}
          testId="stat-free-trials-active"
        />
        <StatCard
          label="Expiring Soon"
          value={summary.expiringSoon}
          hint="5 days or fewer remaining"
          icon={<AlertTriangle className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={query.isLoading}
          testId="stat-free-trials-expiring"
        />
        <StatCard
          label="Expired"
          value={summary.expired}
          hint="Patient bookings locked"
          icon={<XCircle className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#BE123C,#F43F5E)"
          loading={query.isLoading}
          testId="stat-free-trials-expired"
        />
      </div>

      <Panel
        title="Free Trial Clinics"
        subtitle="Sorted by soonest expiring first · Limits: 1 branch & 1 doctor during trial"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search clinic, phone, city..."
                className="h-9 pl-8 pr-8 text-xs"
                data-testid="input-search-free-trials"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setPage(1);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v as typeof statusFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-[155px] text-xs" data-testid="select-trial-status-filter">
                <SelectValue placeholder="Trial Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="expiring_soon">Expiring Soon (≤5d)</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={clinicTypeFilter}
              onValueChange={(v) => {
                setClinicTypeFilter(v as typeof clinicTypeFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-[140px] text-xs" data-testid="select-trial-type-filter">
                <SelectValue placeholder="Clinic Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="individual">Individual</SelectItem>
                <SelectItem value="group">Group</SelectItem>
              </SelectContent>
            </Select>

            {hasFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 text-xs"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                  setClinicTypeFilter('all');
                  setPage(1);
                }}
              >
                Reset
              </Button>
            )}
          </div>
        }
      >
        {query.isLoading ? (
          <TableSkeleton rows={6} cols={7} />
        ) : query.isError ? (
          <ErrorState
            message={errorMessage(query.error, 'Could not load free trial clinics.')}
            onRetry={() => void query.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CalendarClock className="h-6 w-6" />}
            title={hasFilters ? 'No matching trial clinics' : 'No clinics on free trial yet'}
            description={
              hasFilters
                ? 'Try adjusting your search term or status filter.'
                : 'Newly registered clinics will automatically appear here with their 30-day free trial countdown.'
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border/70 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    <th className="px-3 py-2.5">Clinic</th>
                    <th className="px-3 py-2.5">Type</th>
                    <th className="px-3 py-2.5">Contact</th>
                    <th className="px-3 py-2.5">Registered</th>
                    <th className="px-3 py-2.5">Trial Ends</th>
                    <th className="px-3 py-2.5">Days Remaining</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Usage</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {items.map((item) => {
                    const t = item.trial;
                    const statusKey =
                      t.trialStatus === 'expired'
                        ? 'expired'
                        : t.trialStatus === 'expiring_soon'
                          ? 'expiring_soon'
                          : 'active';
                    const meta = TRIAL_STATUS_META[statusKey];
                    const daysLeft = t.daysRemaining ?? 0;

                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-muted/35"
                        data-testid={`free-trial-row-${item.slug}`}
                      >
                        <td className="px-3 py-3">
                          <div className="font-bold text-foreground">{item.clinicName}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                            <span className="font-mono">/{item.slug}</span>
                            {item.city && (
                              <span className="inline-flex items-center gap-0.5">
                                <MapPin className="h-3 w-3" />
                                {item.city}
                                {item.state ? `, ${item.state}` : ''}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <StatusPill tone={item.clinicType === 'group' ? 'info' : 'teal'} dot={false}>
                            {item.clinicType === 'group' ? 'Group' : 'Individual'}
                          </StatusPill>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-1.5 font-medium text-foreground">
                            <Phone className="h-3 w-3 text-muted-foreground" />
                            <span>{item.phone}</span>
                          </div>
                          {item.email && (
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Mail className="h-3 w-3" />
                              <span className="truncate max-w-[180px]">{item.email}</span>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-muted-foreground">
                          {item.createdAt ? fmtDateTime(item.createdAt) : '—'}
                        </td>
                        <td className="px-3 py-3 font-medium text-foreground">
                          {t.trialEndDateDisplay || (t.trialEndsAt ? fmtDateTime(t.trialEndsAt) : '—')}
                        </td>
                        <td className="px-3 py-3">
                          {t.isExpired ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-bold text-rose-700">
                              <Clock className="h-3 w-3" />
                              0 days
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold tabular-nums ${
                                t.isExpiringSoon
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-sky-100 text-sky-800'
                              }`}
                            >
                              <Clock className="h-3 w-3" />
                              {daysLeft} {daysLeft === 1 ? 'day' : 'days'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                        </td>
                        <td className="px-3 py-3 text-[11px] text-muted-foreground">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1" title="Branches">
                              <Building2 className="h-3 w-3" />
                              {item.branchCount}/1
                            </span>
                            <span className="inline-flex items-center gap-1" title="Doctors">
                              <Stethoscope className="h-3 w-3" />
                              {item.doctorCount}/1
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 gap-1.5 text-xs"
                            onClick={() => setLocation(`/clinics/${encodeURIComponent(item.id)}`)}
                            data-testid={`button-view-trial-clinic-${item.slug}`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Details
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border/60 pt-3 text-xs text-muted-foreground">
                <span>
                  Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} trial clinics
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </Button>
                  <span className="px-2 font-semibold text-foreground">
                    Page {page} of {totalPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
