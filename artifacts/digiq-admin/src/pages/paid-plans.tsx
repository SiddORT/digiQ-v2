import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bell,
  BellRing,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Loader2,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  X,
  XCircle,
} from 'lucide-react';
import { useAdminPermission } from '@/components/app-shell';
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import {
  adminFetchJson,
  asApiError,
  errorMessage,
  fmtDateTime,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import type { ClinicBookingLockInfo, ClinicPlanExpiryInfo } from '@/lib/clinic-api';

const CLINICS_API_BASE = `${import.meta.env.BASE_URL}api/clinics`;

interface ReminderMilestoneDispatch {
  milestoneDays: number;
  dispatched: boolean;
  dispatchedAt: string | null;
  clinicInAppSentAt: string | null;
  clinicEmailSentAt: string | null;
  adminInAppSentAt: string | null;
  adminEmailSentAt: string | null;
}

interface ManualReminderStatus {
  lastSentAt: string | null;
  cooldownSeconds: number;
  nextAllowedAt: string | null;
  cooldownRemainingSeconds: number;
  isOnCooldown: boolean;
}

interface SendRenewalReminderResponse {
  clinicId: string;
  clinicName: string;
  planName: string;
  planStatus: string;
  daysRemaining: number | null;
  planExpiryDateDisplay: string;
  inAppSent: boolean;
  emailSent: boolean;
  emailRecipient: string | null;
  emailSkippedReason: string | null;
  sentAt: string;
  manualReminder: ManualReminderStatus;
  message: string;
}

interface PaidPlanSummary {
  id: string;
  name: string;
  planCode: string;
  pricingModel: string;
  billingCycle: string;
  currency: string;
  baseAmount: number;
  status: string;
}

interface PaidPlanClinicItem {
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
  planStartedAt: string | null;
  planExpiresAt: string | null;
  planExpiry: ClinicPlanExpiryInfo;
  bookingLock?: ClinicBookingLockInfo;
  plan: PaidPlanSummary;
  reminderDispatches: Record<'5' | '3' | '1', ReminderMilestoneDispatch | undefined>;
  manualReminder?: ManualReminderStatus | null;
  branchCount: number;
  doctorCount: number;
}

interface PaidPlanListResponse {
  items: PaidPlanClinicItem[];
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

const PLAN_STATUS_META: Record<
  'active' | 'expiring_soon' | 'expired',
  { label: string; tone: Tone }
> = {
  active: { label: 'Active', tone: 'success' },
  expiring_soon: { label: 'Expiring Soon', tone: 'warning' },
  expired: { label: 'Expired', tone: 'failure' },
};

const BILLING_CYCLE_LABELS: Record<string, string> = {
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
};

const BILLING_CYCLE_SUFFIX: Record<string, string> = {
  monthly: '/mo',
  quarterly: '/qtr',
  yearly: '/yr',
};

const MILESTONE_KEYS: Array<'5' | '3' | '1'> = ['5', '3', '1'];

function formatPlanAmount(amount: number, currency: string, billingCycle: string): string {
  const symbol = currency === 'INR' ? '₹' : `${currency} `;
  const formatted = Number.isInteger(amount)
    ? amount.toLocaleString('en-IN')
    : amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const suffix = BILLING_CYCLE_SUFFIX[billingCycle.toLowerCase()] ?? '';
  return `${symbol}${formatted}${suffix}`;
}

function MilestoneChip({
  dayKey,
  dispatch,
  clinicSlug,
}: {
  dayKey: '5' | '3' | '1';
  dispatch?: ReminderMilestoneDispatch;
  clinicSlug: string;
}) {
  const sent = Boolean(dispatch?.dispatched);
  const chipLabel = `${dayKey}d`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
            sent
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-dashed border-border bg-muted/40 text-muted-foreground'
          }`}
          data-testid={`reminder-chip-${clinicSlug}-${dayKey}d`}
        >
          {sent ? <Check className="h-3 w-3" /> : <Bell className="h-2.5 w-2.5 opacity-60" />}
          {chipLabel}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[260px] text-xs">
        <div className="font-semibold">
          {dayKey}-day renewal reminder {sent ? 'dispatched' : 'not yet sent'}
        </div>
        {sent && dispatch ? (
          <div className="mt-1.5 space-y-1 text-[11px] opacity-90">
            <div>Recorded: {dispatch.dispatchedAt ? fmtDateTime(dispatch.dispatchedAt) : '—'}</div>
            <div>
              Clinic email:{' '}
              {dispatch.clinicEmailSentAt ? fmtDateTime(dispatch.clinicEmailSentAt) : 'Not sent'}
            </div>
            <div>
              Clinic in-app:{' '}
              {dispatch.clinicInAppSentAt ? fmtDateTime(dispatch.clinicInAppSentAt) : 'Not sent'}
            </div>
            <div>
              Admin email:{' '}
              {dispatch.adminEmailSentAt ? fmtDateTime(dispatch.adminEmailSentAt) : 'Not sent'}
            </div>
            <div>
              Admin in-app:{' '}
              {dispatch.adminInAppSentAt ? fmtDateTime(dispatch.adminInAppSentAt) : 'Not sent'}
            </div>
          </div>
        ) : (
          <div className="mt-1 text-[11px] opacity-85">
            Automatically sent to clinic and Super Admins when {dayKey}{' '}
            {dayKey === '1' ? 'day remains' : 'days remain'} in this billing cycle.
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function formatCooldownRemaining(seconds: number): string {
  const secs = Math.max(1, Math.ceil(seconds));
  if (secs < 60) return `${secs}s`;
  const mins = Math.ceil(secs / 60);
  return `${mins}m`;
}

export default function PaidPlansPage() {
  const [, setLocation] = useLocation();
  const { can } = useAdminPermission();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canSendReminder = can('clinics', 'edit');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'expiring_soon' | 'expired'>('all');
  const [billingCycleFilter, setBillingCycleFilter] = useState<'all' | 'monthly' | 'quarterly' | 'yearly'>('all');
  const [clinicTypeFilter, setClinicTypeFilter] = useState<'all' | 'individual' | 'group'>('all');
  const [page, setPage] = useState(1);
  const [confirmTarget, setConfirmTarget] = useState<PaidPlanClinicItem | null>(null);
  const pageSize = 25;

  const query = useQuery<PaidPlanListResponse>({
    queryKey: [
      'admin-paid-plans',
      statusFilter,
      billingCycleFilter,
      clinicTypeFilter,
      search.trim(),
      page,
      pageSize,
    ],
    queryFn: async () => {
      const params = new URLSearchParams({
        status: statusFilter,
        billingCycle: billingCycleFilter,
        clinicType: clinicTypeFilter,
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set('search', search.trim());
      try {
        return await adminFetchJson<PaidPlanListResponse>(
          `${CLINICS_API_BASE}/paid-plans?${params.toString()}`,
        );
      } catch (err) {
        if (isUnauthorized(err)) triggerUnauthorized();
        throw err;
      }
    },
  });

  const sendReminderMutation = useMutation<SendRenewalReminderResponse, unknown, PaidPlanClinicItem>({
    mutationFn: async (clinic) => {
      try {
        return await adminFetchJson<SendRenewalReminderResponse>(
          `${CLINICS_API_BASE}/${encodeURIComponent(clinic.id)}/send-renewal-reminder`,
          { method: 'POST' },
          'Failed to send renewal reminder.',
        );
      } catch (err) {
        if (isUnauthorized(err)) triggerUnauthorized();
        throw err;
      }
    },
    onSuccess: (res) => {
      setConfirmTarget(null);
      toast({
        title: 'Renewal reminder sent',
        description: res.message,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin-paid-plans'] });
    },
    onError: (err) => {
      setConfirmTarget(null);
      const apiErr = asApiError(err);
      toast({
        variant: 'destructive',
        title: apiErr.status === 429 ? 'Reminder cooldown active' : 'Could not send reminder',
        description: errorMessage(err, 'Failed to send renewal reminder.'),
      });
      if (apiErr.status === 429) {
        void queryClient.invalidateQueries({ queryKey: ['admin-paid-plans'] });
      }
    },
  });

  const data = query.data;
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary ?? { total: 0, active: 0, expiringSoon: 0, expired: 0 };

  const hasFilters = Boolean(
    search.trim() ||
      statusFilter !== 'all' ||
      billingCycleFilter !== 'all' ||
      clinicTypeFilter !== 'all',
  );

  return (
    <div className="space-y-6" data-testid="page-paid-plans">
      <PageHeader
        eyebrow="Operations"
        title="Paid Plans & Renewals"
        description="Track clinics on paid subscription plans sorted by soonest expiry, along with 5, 3, and 1 day renewal reminder status."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="gap-1.5"
            data-testid="button-refresh-paid-plans"
          >
            <RotateCw className={`h-3.5 w-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Paid Plans"
          value={summary.total}
          hint="Clinics with an assigned plan"
          icon={<CreditCard className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={query.isLoading}
          testId="stat-paid-plans-total"
        />
        <StatCard
          label="Active Plans"
          value={summary.active}
          hint="More than 5 days remaining"
          icon={<CheckCircle2 className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={query.isLoading}
          testId="stat-paid-plans-active"
        />
        <StatCard
          label="Expiring Soon"
          value={summary.expiringSoon}
          hint="5 days or fewer remaining"
          icon={<AlertTriangle className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={query.isLoading}
          testId="stat-paid-plans-expiring"
        />
        <StatCard
          label="Expired"
          value={summary.expired}
          hint="Patient bookings locked"
          icon={<XCircle className="h-4.5 w-4.5" />}
          accent="linear-gradient(135deg,#BE123C,#F43F5E)"
          loading={query.isLoading}
          testId="stat-paid-plans-expired"
        />
      </div>

      <Panel
        title="Paid Subscription Clinics"
        subtitle="Sorted by soonest expiry first · Hover a 5d, 3d, or 1d reminder badge to inspect dispatch timestamps"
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
                placeholder="Search clinic, phone, plan..."
                className="h-9 pl-8 pr-8 text-xs"
                data-testid="input-search-paid-plans"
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
              <SelectTrigger className="h-9 w-[160px] text-xs" data-testid="select-paid-plan-status-filter">
                <SelectValue placeholder="Plan Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="expiring_soon">Expiring Soon (≤5d)</SelectItem>
                <SelectItem value="expired">Expired</SelectItem>
                <SelectItem value="active">Active</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={billingCycleFilter}
              onValueChange={(v) => {
                setBillingCycleFilter(v as typeof billingCycleFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-[135px] text-xs" data-testid="select-paid-plan-cycle-filter">
                <SelectValue placeholder="Billing Cycle" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Cycles</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
                <SelectItem value="quarterly">Quarterly</SelectItem>
                <SelectItem value="yearly">Yearly</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={clinicTypeFilter}
              onValueChange={(v) => {
                setClinicTypeFilter(v as typeof clinicTypeFilter);
                setPage(1);
              }}
            >
              <SelectTrigger className="h-9 w-[135px] text-xs" data-testid="select-paid-plan-type-filter">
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
                  setBillingCycleFilter('all');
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
            message={errorMessage(query.error, 'Could not load paid plan clinics.')}
            onRetry={() => void query.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CalendarClock className="h-6 w-6" />}
            title={hasFilters ? 'No matching paid plan clinics' : 'No clinics on paid plans yet'}
            description={
              hasFilters
                ? 'Try adjusting your search term, status, or billing cycle filter.'
                : 'Clinics assigned to a subscription plan will appear here with their expiry countdown and reminder status.'
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border/70 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    <th className="px-3 py-2.5">Clinic</th>
                    <th className="px-3 py-2.5">Contact</th>
                    <th className="px-3 py-2.5">Plan &amp; Cycle</th>
                    <th className="px-3 py-2.5">Plan Expires</th>
                    <th className="px-3 py-2.5">Status</th>
                    <th className="px-3 py-2.5">Renewal Reminders</th>
                    <th className="px-3 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {items.map((item) => {
                    const exp = item.planExpiry;
                    const statusKey =
                      exp.planStatus === 'expired'
                        ? 'expired'
                        : exp.planStatus === 'expiring_soon'
                          ? 'expiring_soon'
                          : 'active';
                    const meta = PLAN_STATUS_META[statusKey];
                    const daysLeft = exp.daysRemaining;
                    const cycleKey = (item.plan.billingCycle || 'monthly').toLowerCase();
                    const cycleLabel = BILLING_CYCLE_LABELS[cycleKey] ?? item.plan.billingCycle;
                    const needsRenewal = statusKey === 'expired' || statusKey === 'expiring_soon';

                    return (
                      <tr
                        key={item.id}
                        className="transition-colors hover:bg-muted/35"
                        data-testid={`paid-plan-row-${item.slug}`}
                      >
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-foreground">{item.clinicName}</span>
                            <StatusPill tone={item.clinicType === 'group' ? 'info' : 'teal'} dot={false}>
                              {item.clinicType === 'group' ? 'Group' : 'Individual'}
                            </StatusPill>
                          </div>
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
                          <div className="flex items-center gap-1.5 font-medium text-foreground">
                            <Phone className="h-3 w-3 text-muted-foreground" />
                            <span>{item.phone}</span>
                          </div>
                          {item.email && (
                            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Mail className="h-3 w-3" />
                              <span className="max-w-[190px] truncate">{item.email}</span>
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-foreground">{item.plan.name}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/80">
                              {cycleLabel}
                            </span>
                            <span className="tabular-nums">
                              {formatPlanAmount(item.plan.baseAmount, item.plan.currency, cycleKey)}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="font-medium text-foreground">
                            {exp.planExpiryDateDisplay ||
                              (exp.planExpiresAt ? fmtDateTime(exp.planExpiresAt) : 'No expiry')}
                          </div>
                          <div className="mt-1">
                            {exp.isExpired ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                                <Clock className="h-3 w-3" />
                                0 days left
                              </span>
                            ) : daysLeft !== null ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                                  exp.isExpiringSoon
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-sky-100 text-sky-800'
                                }`}
                              >
                                <Clock className="h-3 w-3" />
                                {daysLeft} {daysLeft === 1 ? 'day' : 'days'} left
                              </span>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">Open-ended</span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {MILESTONE_KEYS.map((dayKey) => (
                              <MilestoneChip
                                key={dayKey}
                                dayKey={dayKey}
                                dispatch={item.reminderDispatches?.[dayKey]}
                                clinicSlug={item.slug}
                              />
                            ))}
                            {item.manualReminder?.lastSentAt && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700"
                                    data-testid={`manual-reminder-badge-${item.slug}`}
                                  >
                                    <BellRing className="h-3 w-3" />
                                    Manual
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-[260px] text-xs">
                                  <div className="font-semibold">Manual renewal reminder sent</div>
                                  <div className="mt-1 space-y-0.5 text-[11px] opacity-90">
                                    <div>Last sent: {fmtDateTime(item.manualReminder.lastSentAt)}</div>
                                    {item.manualReminder.isOnCooldown &&
                                      item.manualReminder.nextAllowedAt && (
                                        <div>
                                          Next allowed: {fmtDateTime(item.manualReminder.nextAllowedAt)}
                                        </div>
                                      )}
                                  </div>
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canSendReminder && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex">
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-8 gap-1.5 text-xs"
                                      disabled={
                                        !exp.planExpiresAt ||
                                        Boolean(item.manualReminder?.isOnCooldown) ||
                                        (sendReminderMutation.isPending &&
                                          sendReminderMutation.variables?.id === item.id)
                                      }
                                      onClick={() => setConfirmTarget(item)}
                                      data-testid={`button-send-reminder-${item.slug}`}
                                    >
                                      {sendReminderMutation.isPending &&
                                      sendReminderMutation.variables?.id === item.id ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Send className="h-3.5 w-3.5" />
                                      )}
                                      {item.manualReminder?.isOnCooldown
                                        ? `Cooldown (${formatCooldownRemaining(item.manualReminder.cooldownRemainingSeconds)})`
                                        : 'Send Reminder'}
                                    </Button>
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-[260px] text-xs">
                                  {!exp.planExpiresAt
                                    ? 'Open-ended plans have no expiry date for renewal reminders.'
                                    : item.manualReminder?.isOnCooldown
                                      ? `Manual reminder recently sent (${fmtDateTime(item.manualReminder.lastSentAt)}). Next reminder allowed at ${fmtDateTime(item.manualReminder.nextAllowedAt)}.`
                                      : 'Send a manual renewal reminder email and in-app notification to this clinic.'}
                                </TooltipContent>
                              </Tooltip>
                            )}
                            <Button
                              type="button"
                              variant={needsRenewal ? 'default' : 'outline'}
                              size="sm"
                              className="h-8 gap-1.5 text-xs"
                              onClick={() =>
                                setLocation(`/clinics/${encodeURIComponent(item.id)}?tab=plan-quota`)
                              }
                              data-testid={`button-renew-paid-plan-${item.slug}`}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {needsRenewal ? 'Renew Plan' : 'Manage Plan'}
                            </Button>
                          </div>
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
                  Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} paid plan clinics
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

      <AlertDialog
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => {
          if (!open && !sendReminderMutation.isPending) {
            setConfirmTarget(null);
          }
        }}
      >
        <AlertDialogContent data-testid="dialog-confirm-send-reminder">
          <AlertDialogHeader>
            <AlertDialogTitle>Send manual renewal reminder?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  This will immediately dispatch a renewal reminder to{' '}
                  <span className="font-semibold text-foreground">
                    {confirmTarget?.clinicName}
                  </span>{' '}
                  for their{' '}
                  <span className="font-semibold text-foreground">
                    {confirmTarget?.plan.name}
                  </span>{' '}
                  plan
                  {confirmTarget?.planExpiry.planExpiryDateDisplay
                    ? confirmTarget.planExpiry.isExpired
                      ? ` (expired ${confirmTarget.planExpiry.planExpiryDateDisplay})`
                      : ` (expires ${confirmTarget.planExpiry.planExpiryDateDisplay})`
                    : ''}
                  .
                </p>
                <div className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground/90">
                  <div>• In-app notification in Clinic Portal</div>
                  <div>
                    • Email:{' '}
                    {confirmTarget?.email ? (
                      <span className="font-medium">{confirmTarget.email}</span>
                    ) : (
                      <span className="text-muted-foreground">No email address on file</span>
                    )}
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  A 1-hour cooldown applies after sending to prevent duplicate alerts, and the action is recorded in Audit Logs.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={sendReminderMutation.isPending}
              data-testid="button-cancel-send-reminder"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={sendReminderMutation.isPending || !confirmTarget}
              onClick={(e) => {
                e.preventDefault();
                if (confirmTarget) {
                  sendReminderMutation.mutate(confirmTarget);
                }
              }}
              data-testid="button-confirm-send-reminder"
            >
              {sendReminderMutation.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="mr-1.5 h-3.5 w-3.5" />
                  Send Reminder
                </>
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
