import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Gauge,
  History,
  Info,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Package,
  PlusCircle,
  Send,
  Sparkles,
  Ticket,
} from 'lucide-react';
import type { ClinicBookingLockInfo, ClinicPlanExpiryInfo } from '@/lib/clinic-api';
import { computeDefaultExpiryDateInput } from '@/lib/plans-api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export interface QuotaTopupPackOption {
  id: string;
  channel: 'sms' | 'email';
  packOrder: number;
  label: string | null;
  quantity: number;
  price: number;
}

export interface AssignedPlanSummary {
  id: string;
  name: string;
  planCode: string | null;
  targetType: 'individual' | 'group' | 'both';
  pricingModel: 'free_plan' | 'per_patient_tiered' | 'fixed_monthly_quota';
  billingCycle: 'monthly' | 'quarterly' | 'yearly';
  currency: string;
  baseAmount: number;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  smsTopupPerUnitPrice: number | null;
  emailTopupPerUnitPrice: number | null;
  status: 'active' | 'inactive';
  assignedAt: string | null;
  planStartedAt?: string | null;
  planExpiresAt?: string | null;
  planStartDateDisplay?: string | null;
  planExpiryDateDisplay?: string | null;
  daysRemaining?: number | null;
  planStatus?: 'none' | 'active' | 'expiring_soon' | 'expired';
  isExpired?: boolean;
  isExpiringSoon?: boolean;
  topupPacks: QuotaTopupPackOption[];
}

export interface ChannelQuotaMetrics {
  channel: 'sms' | 'email';
  planQuota: number | null;
  topupCredited: number;
  totalAllowance: number | null;
  used: number;
  remaining: number | null;
  overage: number;
  topupRemaining: number;
  utilizationPercent: number | null;
  alertStatus: 'ok' | 'approaching' | 'exceeded' | 'unmetered';
  warningThresholdPercent: number;
  warningAlertSentAt: string | null;
  exceededAlertSentAt: string | null;
  overageRatePerUnit: number | null;
  estimatedOverageCost: number | null;
}

export interface QuotaActiveAlert {
  channel: 'sms' | 'email';
  severity: 'warning' | 'exceeded';
  title: string;
  message: string;
  utilizationPercent: number;
  used: number;
  totalAllowance: number;
  remaining: number;
  overage: number;
}

export interface QuotaTopupCreditItem {
  id: string;
  clinicId: string;
  usageMonth: string;
  channel: 'sms' | 'email';
  quantity: number;
  amount: number | null;
  topupPackId: string | null;
  label: string | null;
  note: string | null;
  creditedByAdminId: string | null;
  createdAt: string | null;
}

export interface QuotaTopupRequestItem {
  ticketId: string;
  ticketNumber: string;
  ticketStatus: string;
  status: 'pending' | 'credited' | 'closed';
  channel: 'sms' | 'email';
  usageMonth: string;
  usageMonthLabel: string;
  topupPackId: string | null;
  packLabel: string;
  isCustomQuantity: boolean;
  quantity: number;
  estimatedAmount: number | null;
  currency: string;
  note: string | null;
  creditedCreditId: string | null;
  creditedQuantity: number | null;
  creditedAmount: number | null;
  creditedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  matchesSelectedMonth?: boolean;
}

export interface QuotaCurrentPeriodSummary {
  planName: string;
  planCode: string | null;
  pricingModel: string | null;
  isFreeTrial: boolean;
  periodStartedAt: string | null;
  periodExpiresAt: string | null;
  periodStartDateDisplay: string | null;
  periodExpiryDateDisplay: string | null;
  smsUsed: number;
  emailUsed: number;
  smsQuota: number | null;
  emailQuota: number | null;
  status: string;
}

export interface PlanUsageHistoryItem {
  id: string;
  clinicId: string;
  subscriptionPlanId: string | null;
  planName: string;
  planCode: string | null;
  pricingModel: string | null;
  isFreeTrial: boolean;
  usageMonth: string;
  usageMonthLabel: string;
  periodStartedAt: string | null;
  periodEndedAt: string | null;
  periodStartDateDisplay: string | null;
  periodEndDateDisplay: string | null;
  smsUsed: number;
  emailUsed: number;
  smsQuota: number | null;
  emailQuota: number | null;
  transitionReason: 'trial_converted' | 'plan_changed' | 'plan_renewed' | 'plan_removed' | string;
  transitionReasonLabel: string;
  changedByAdminId: string | null;
  createdAt: string | null;
}

export interface ClinicQuotaUsageResponse {
  clinicId: string;
  clinicName: string;
  usageMonth: string;
  usageMonthLabel: string;
  hasFixedMonthlyQuota: boolean;
  plan: AssignedPlanSummary | null;
  planExpiry?: ClinicPlanExpiryInfo;
  bookingLock?: ClinicBookingLockInfo;
  sms: ChannelQuotaMetrics;
  email: ChannelQuotaMetrics;
  activeAlerts: QuotaActiveAlert[];
  topupCredits: QuotaTopupCreditItem[];
  topupRequests?: QuotaTopupRequestItem[];
  currentPeriod?: QuotaCurrentPeriodSummary;
  planUsageHistory?: PlanUsageHistoryItem[];
}

export interface AssignablePlanOption {
  id: string;
  name: string;
  planCode: string | null;
  pricingModel: 'free_plan' | 'per_patient_tiered' | 'fixed_monthly_quota';
  billingCycle: string;
  baseAmount: number;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  status: string;
}

function fmtINR(amount: number | null | undefined, digits = 2): string {
  if (amount == null || Number.isNaN(amount)) return '—';
  return `₹${amount.toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function PlanUsageHistoryCard({
  quotaUsage,
  className,
}: {
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  className?: string;
}) {
  if (!quotaUsage) return null;

  const cp = quotaUsage.currentPeriod;
  const currentName = cp?.planName ?? (quotaUsage.plan ? quotaUsage.plan.name : 'Free Trial');
  const isFreeTrial = cp ? cp.isFreeTrial : !quotaUsage.plan;
  const startDisplay =
    cp?.periodStartDateDisplay ??
    quotaUsage.planExpiry?.planStartDateDisplay ??
    fmtShortDate(quotaUsage.plan?.planStartedAt || quotaUsage.plan?.assignedAt);
  const endDisplay =
    cp?.periodExpiryDateDisplay ??
    quotaUsage.planExpiry?.planExpiryDateDisplay ??
    (quotaUsage.plan?.planExpiresAt ? fmtShortDate(quotaUsage.plan.planExpiresAt) : null);
  const smsUsed = cp?.smsUsed ?? quotaUsage.sms.used;
  const emailUsed = cp?.emailUsed ?? quotaUsage.email.used;
  const smsQuota = cp ? cp.smsQuota : quotaUsage.sms.totalAllowance;
  const emailQuota = cp ? cp.emailQuota : quotaUsage.email.totalAllowance;
  const status = cp?.status ?? quotaUsage.planExpiry?.planStatus ?? 'active';

  return (
    <div
      data-testid="quota-plan-usage-history-section"
      className={cn('rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs', className)}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-[#172C83]" />
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
            Plan &amp; Usage History
          </h4>
        </div>
        <span className="rounded-full bg-[#EEF4FF] px-2.5 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
          {(quotaUsage.planUsageHistory?.length ?? 0) === 0
            ? 'Active period'
            : `${quotaUsage.planUsageHistory?.length ?? 0} archived`}
        </span>
      </div>

      <div className="space-y-2.5">
        <div
          data-testid="plan-usage-history-current-row"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C7DAFA] bg-[#F8FAFF] px-3.5 py-3 text-xs"
        >
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-extrabold text-[#172B4D]">{currentName}</span>
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide',
                  status === 'expired'
                    ? 'bg-rose-100 text-rose-700'
                    : isFreeTrial
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-700',
                )}
              >
                {status === 'expired'
                  ? 'Expired'
                  : isFreeTrial
                    ? 'Current · Free Trial'
                    : 'Current Active'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5F6F86]">
              <span>
                {startDisplay && startDisplay !== '—'
                  ? endDisplay
                    ? `${startDisplay} – ${endDisplay}`
                    : `Started ${startDisplay}`
                  : quotaUsage.usageMonthLabel}
              </span>
              <span>·</span>
              <span>{quotaUsage.usageMonthLabel} live usage</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-lg bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-800 tabular-nums ring-1 ring-sky-200/70">
              <MessageSquare className="h-3 w-3 text-sky-600" />
              SMS: {smsUsed.toLocaleString('en-IN')}
              {smsQuota != null ? ` / ${smsQuota.toLocaleString('en-IN')}` : ''}
            </span>
            <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-800 tabular-nums ring-1 ring-indigo-200/70">
              <Mail className="h-3 w-3 text-indigo-600" />
              Email: {emailUsed.toLocaleString('en-IN')}
              {emailQuota != null ? ` / ${emailQuota.toLocaleString('en-IN')}` : ''}
            </span>
          </div>
        </div>

        {!quotaUsage.planUsageHistory || quotaUsage.planUsageHistory.length === 0 ? (
          <div
            data-testid="plan-usage-history-empty"
            className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-3 text-center text-[11.5px] text-[#718096]"
          >
            Previous Free Trial and past plan usage snapshots will be recorded here whenever a plan
            is upgraded, switched, or renewed.
          </div>
        ) : (
          <div className="divide-y divide-[#EEF4FF] rounded-xl border border-[#EEF4FF] bg-white">
            {quotaUsage.planUsageHistory.map((item) => (
              <div
                key={item.id}
                data-testid="plan-usage-history-archived-row"
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-[#172B4D]">{item.planName}</span>
                    {item.isFreeTrial && (
                      <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-amber-200/80">
                        Free Trial
                      </span>
                    )}
                    <span className="inline-flex items-center rounded-full bg-[#F1F5FB] px-2 py-0.5 text-[10px] font-bold text-[#4A5975]">
                      {item.transitionReasonLabel}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#718096]">
                    <span>
                      {item.periodStartDateDisplay && item.periodEndDateDisplay
                        ? `${item.periodStartDateDisplay} – ${item.periodEndDateDisplay}`
                        : item.periodEndDateDisplay
                          ? `Ended ${item.periodEndDateDisplay}`
                          : item.usageMonthLabel}
                    </span>
                    <span>·</span>
                    <span>{item.usageMonthLabel}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-[#334155] tabular-nums ring-1 ring-slate-200/80">
                    <MessageSquare className="h-3 w-3 text-[#64748B]" />
                    SMS: {item.smsUsed.toLocaleString('en-IN')}
                    {item.smsQuota != null ? ` / ${item.smsQuota.toLocaleString('en-IN')}` : ''}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-[#334155] tabular-nums ring-1 ring-slate-200/80">
                    <Mail className="h-3 w-3 text-[#64748B]" />
                    Email: {item.emailUsed.toLocaleString('en-IN')}
                    {item.emailQuota != null ? ` / ${item.emailQuota.toLocaleString('en-IN')}` : ''}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function QuotaAlertBanner({
  quotaUsage,
  onOpenDetails,
  onRequestTopup,
  isBranchSession = false,
  className,
}: {
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  onOpenDetails?: () => void;
  onRequestTopup?: (defaultChannel?: 'sms' | 'email') => void;
  isBranchSession?: boolean;
  className?: string;
}) {
  if (!quotaUsage || !quotaUsage.activeAlerts || quotaUsage.activeAlerts.length === 0) {
    return null;
  }

  const hasExceeded = quotaUsage.activeAlerts.some((a) => a.severity === 'exceeded');
  const preferredChannel: 'sms' | 'email' =
    quotaUsage.activeAlerts.find((a) => a.severity === 'exceeded')?.channel ??
    quotaUsage.activeAlerts[0]?.channel ??
    'sms';

  return (
    <div
      role="alert"
      data-testid="clinic-quota-alert-banner"
      data-quota-severity={hasExceeded ? 'exceeded' : 'warning'}
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 shadow-xs',
        hasExceeded
          ? 'border-rose-300 bg-gradient-to-r from-rose-600 via-rose-600 to-red-600 text-white'
          : 'border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50/90 to-yellow-50 text-amber-950',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <div
          className={cn(
            'mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl',
            hasExceeded ? 'bg-white/20 text-white' : 'bg-amber-500 text-white',
          )}
        >
          <AlertTriangle className="h-4 w-4" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold sm:text-[13px]">
            <span>
              {hasExceeded
                ? quotaUsage.bookingLock?.reason === 'quota_exhausted'
                  ? 'Monthly Messaging Quota Reached · Patient Bookings Locked'
                  : 'Monthly Messaging Quota Reached'
                : 'Monthly Messaging Quota Running Low'}
            </span>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[10.5px] font-bold',
                hasExceeded ? 'bg-white/20 text-white' : 'bg-amber-600 text-white',
              )}
            >
              {quotaUsage.usageMonthLabel}
            </span>
          </div>
          <div className="space-y-0.5">
            {quotaUsage.activeAlerts.map((alert) => (
              <p
                key={alert.channel}
                className={cn(
                  'text-[11.5px] font-medium',
                  hasExceeded ? 'text-rose-50' : 'text-amber-900/90',
                )}
              >
                <span className="font-bold">{alert.title}:</span> {alert.message}
              </p>
            ))}
          </div>
        </div>
      </div>

      {((!isBranchSession && onRequestTopup) || isBranchSession || onOpenDetails) && (
        <div className="flex flex-wrap items-center gap-2">
          {!isBranchSession && onRequestTopup && quotaUsage.hasFixedMonthlyQuota && (
            <Button
              type="button"
              size="sm"
              variant={hasExceeded ? 'secondary' : 'default'}
              onClick={() => onRequestTopup(preferredChannel)}
              data-testid="button-banner-request-topup"
              className={cn(
                'h-8 shrink-0 rounded-xl text-xs font-bold',
                hasExceeded
                  ? 'bg-white text-rose-700 hover:bg-rose-50'
                  : 'bg-amber-600 text-white hover:bg-amber-700',
              )}
            >
              <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
              Request Top-Up
            </Button>
          )}
          {isBranchSession && quotaUsage.hasFixedMonthlyQuota && (
            <span
              data-testid="banner-branch-topup-readonly-notice"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[11px] font-bold',
                hasExceeded
                  ? 'bg-white/15 text-white ring-1 ring-white/30'
                  : 'bg-amber-100/90 text-amber-900 ring-1 ring-amber-300/80',
              )}
            >
              <Info className="h-3.5 w-3.5 shrink-0" />
              Top-ups are managed from the main clinic login
            </span>
          )}
          {onOpenDetails && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onOpenDetails}
              className={cn(
                'h-8 shrink-0 rounded-xl text-xs font-bold',
                hasExceeded
                  ? 'border-white/50 bg-white/10 text-white hover:bg-white/20 hover:text-white'
                  : 'border-amber-400 bg-white text-amber-900 hover:bg-amber-100',
              )}
            >
              View Plan &amp; Top-Ups
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export interface RequestTopupSubmitPayload {
  channel: 'sms' | 'email';
  topupPackId?: string | null;
  quantity?: number | null;
  usageMonth: string;
  note?: string | null;
}

export interface RequestTopupSubmitResult {
  ticketNumber?: string;
  message?: string;
}

export function RequestTopupDialog({
  open,
  onOpenChange,
  quotaUsage,
  selectedMonth,
  initialChannel = 'sms',
  initialPackId = null,
  onSubmit,
  onViewSupportTickets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  selectedMonth: string;
  initialChannel?: 'sms' | 'email';
  initialPackId?: string | null;
  onSubmit: (payload: RequestTopupSubmitPayload) => Promise<RequestTopupSubmitResult | void>;
  onViewSupportTickets?: () => void;
}) {
  const [channel, setChannel] = useState<'sms' | 'email'>(initialChannel);
  const [selectionMode, setSelectionMode] = useState<string>('custom');
  const [customQty, setCustomQty] = useState<string>('500');
  const [note, setNote] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedTicket, setSubmittedTicket] = useState<{
    ticketNumber?: string;
    message: string;
  } | null>(null);

  const allPacks = quotaUsage?.plan?.topupPacks ?? [];
  const channelPacks = allPacks.filter((p) => p.channel === channel);

  // Reset form when dialog opens or initialChannel/initialPackId changes
  useEffect(() => {
    if (!open) return;
    setChannel(initialChannel);
    const initialChannelPacks = (quotaUsage?.plan?.topupPacks ?? []).filter(
      (p) => p.channel === initialChannel,
    );
    const matchedPack =
      initialPackId && initialChannelPacks.some((p) => p.id === initialPackId)
        ? initialPackId
        : null;
    setSelectionMode(
      matchedPack ?? (initialChannelPacks.length > 0 ? initialChannelPacks[0].id : 'custom'),
    );
    setCustomQty('500');
    setNote('');
    setErrorMsg(null);
    setSubmittedTicket(null);
  }, [open, initialChannel, initialPackId, quotaUsage?.plan?.id]);

  function handleChannelSwitch(nextChannel: 'sms' | 'email') {
    setChannel(nextChannel);
    setErrorMsg(null);
    const packsForNext = allPacks.filter((p) => p.channel === nextChannel);
    setSelectionMode(packsForNext.length > 0 ? packsForNext[0].id : 'custom');
  }

  const parsedCustomQty = Number.parseInt(customQty, 10);
  const unitPrice =
    channel === 'sms'
      ? quotaUsage?.plan?.smsTopupPerUnitPrice ?? null
      : quotaUsage?.plan?.emailTopupPerUnitPrice ?? null;
  const customEstimatedCost =
    unitPrice != null && Number.isFinite(parsedCustomQty) && parsedCustomQty > 0
      ? parsedCustomQty * unitPrice
      : null;

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    const isCustom = selectionMode === 'custom';
    if (isCustom && (!Number.isFinite(parsedCustomQty) || parsedCustomQty < 1)) {
      setErrorMsg('Please enter a valid quantity of at least 1 message.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await onSubmit({
        channel,
        topupPackId: isCustom ? null : selectionMode,
        quantity: isCustom ? parsedCustomQty : null,
        usageMonth: quotaUsage?.usageMonth || selectedMonth,
        note: note.trim() || null,
      });
      setSubmittedTicket({
        ticketNumber: result?.ticketNumber,
        message:
          result?.message ||
          'Your top-up request has been sent to DigiQ Super Admin for processing.',
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to submit top-up request. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90dvh] max-w-lg flex-col gap-0 overflow-hidden rounded-2xl border-[#DCE6F7] p-0 sm:rounded-2xl sm:p-0"
        data-testid="dialog-request-topup"
      >
        <div className="shrink-0 border-b border-[#EEF4FF] bg-gradient-to-r from-[#F6F9FF] to-[#EEF4FF] py-4 pl-6 pr-12">
          <DialogHeader className="text-left">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
                <PlusCircle className="h-4.5 w-4.5" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base font-extrabold text-[#172B4D]">
                  Request Messaging Top-Up Pack
                </DialogTitle>
                <DialogDescription className="text-xs text-[#5F6F86]">
                  {quotaUsage?.plan?.name ? `${quotaUsage.plan.name} · ` : ''}
                  {quotaUsage?.usageMonthLabel || selectedMonth} · Routed directly to DigiQ Support
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        {submittedTicket ? (
          <div className="flex min-h-0 flex-1 flex-col" data-testid="topup-request-success">
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <div className="flex items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div className="space-y-1">
                  <div className="text-sm font-extrabold text-emerald-950">
                    Top-Up Request Submitted
                  </div>
                  <p className="text-xs font-medium text-emerald-900/90">
                    {submittedTicket.message}
                  </p>
                  {submittedTicket.ticketNumber && (
                    <div className="pt-1">
                      <span
                        className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-0.5 font-mono text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200"
                        data-testid="topup-request-ticket-number"
                      >
                        <Ticket className="h-3 w-3" />
                        {submittedTicket.ticketNumber}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <DialogFooter className="shrink-0 gap-2 border-t border-[#EEF4FF] bg-[#F8FAFF]/60 px-6 py-3.5 sm:justify-end sm:space-x-0">
              {onViewSupportTickets && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onViewSupportTickets}
                  className="rounded-xl border-[#DCE6F7] text-xs font-bold text-[#172C83]"
                  data-testid="button-view-topup-ticket"
                >
                  View in Support Tickets
                </Button>
              )}
              <Button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-xl bg-[#172C83] text-xs font-bold text-white hover:bg-[#0F2066]"
                data-testid="button-done-topup-request"
              >
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleFormSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
              {/* Channel selector */}
            <div>
              <label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                1. Choose Messaging Channel
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                {(['sms', 'email'] as const).map((ch) => {
                  const isSelected = channel === ch;
                  const chMetrics = ch === 'sms' ? quotaUsage?.sms : quotaUsage?.email;
                  const ChIcon = ch === 'sms' ? MessageSquare : Mail;
                  return (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => handleChannelSwitch(ch)}
                      data-testid={`button-topup-channel-${ch}`}
                      className={cn(
                        'flex flex-col items-start rounded-xl border p-3 text-left transition-all',
                        isSelected
                          ? 'border-[#087DE5] bg-[#EEF4FF]/80 ring-2 ring-[#087DE5]/20'
                          : 'border-[#DCE6F7] bg-white hover:border-[#B6CBF2]',
                      )}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#172B4D]">
                          <ChIcon className="h-3.5 w-3.5 text-[#087DE5]" />
                          {ch === 'sms' ? 'SMS' : 'Email'}
                        </span>
                        {chMetrics && chMetrics.alertStatus !== 'ok' && chMetrics.alertStatus !== 'unmetered' && (
                          <span
                            className={cn(
                              'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                              chMetrics.alertStatus === 'exceeded'
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-amber-100 text-amber-800',
                            )}
                          >
                            {chMetrics.alertStatus === 'exceeded' ? 'Exceeded' : 'Low'}
                          </span>
                        )}
                      </div>
                      {chMetrics && chMetrics.totalAllowance != null && (
                        <span className="mt-1 font-mono text-[11px] font-semibold text-[#5F6F86]">
                          {chMetrics.used.toLocaleString('en-IN')} /{' '}
                          {chMetrics.totalAllowance.toLocaleString('en-IN')} used
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Pack or custom quantity selector */}
            <div>
              <label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                2. Select Top-Up Pack or Custom Quantity
              </label>
              <div className="space-y-2">
                {channelPacks.map((pack) => {
                  const isSelected = selectionMode === pack.id;
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      onClick={() => {
                        setSelectionMode(pack.id);
                        setErrorMsg(null);
                      }}
                      data-testid={`button-topup-pack-${pack.id}`}
                      className={cn(
                        'flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition-all',
                        isSelected
                          ? 'border-[#087DE5] bg-[#EEF4FF]/80 ring-2 ring-[#087DE5]/20'
                          : 'border-[#DCE6F7] bg-white hover:border-[#B6CBF2]',
                      )}
                    >
                      <div>
                        <div className="text-xs font-extrabold text-[#172B4D]">
                          {pack.label || `${pack.quantity.toLocaleString('en-IN')} ${channel.toUpperCase()} Pack`}
                        </div>
                        <div className="text-[11px] font-medium text-[#5F6F86]">
                          +{pack.quantity.toLocaleString('en-IN')} {channel === 'sms' ? 'SMS' : 'Email'} messages
                        </div>
                      </div>
                      <div className="font-mono text-sm font-extrabold text-[#172C83]">
                        {fmtINR(pack.price)}
                      </div>
                    </button>
                  );
                })}

                {/* Custom Quantity option */}
                <button
                  type="button"
                  onClick={() => {
                    setSelectionMode('custom');
                    setErrorMsg(null);
                  }}
                  data-testid="button-topup-pack-custom"
                  className={cn(
                    'flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition-all',
                    selectionMode === 'custom'
                      ? 'border-[#087DE5] bg-[#EEF4FF]/80 ring-2 ring-[#087DE5]/20'
                      : 'border-[#DCE6F7] bg-white hover:border-[#B6CBF2]',
                  )}
                >
                  <div>
                    <div className="text-xs font-extrabold text-[#172B4D]">Custom Quantity</div>
                    <div className="text-[11px] font-medium text-[#5F6F86]">
                      Request a specific number of {channel === 'sms' ? 'SMS' : 'Email'} messages
                    </div>
                  </div>
                  {unitPrice != null && (
                    <span className="font-mono text-[11px] font-semibold text-[#5F6F86]">
                      {fmtINR(unitPrice, 4)}/msg
                    </span>
                  )}
                </button>
              </div>

              {selectionMode === 'custom' && (
                <div className="mt-2.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFF] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-bold text-[#4A5975]">
                      Requested Quantity ({channel === 'sms' ? 'SMS' : 'Email'} messages)
                    </label>
                    {customEstimatedCost != null && (
                      <span className="font-mono text-[11px] font-bold text-[#172C83]">
                        Est. {fmtINR(customEstimatedCost)}
                      </span>
                    )}
                  </div>
                  <Input
                    type="number"
                    min={1}
                    max={10000000}
                    required
                    value={customQty}
                    onChange={(e) => setCustomQty(e.target.value)}
                    placeholder="e.g. 500"
                    className="mt-1.5 h-9 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold"
                    data-testid="input-request-topup-quantity"
                  />
                </div>
              )}
            </div>

            {/* Optional note */}
            <div>
              <label className="mb-1.5 block text-xs font-bold text-[#172B4D]">
                3. Note for DigiQ Support <span className="font-normal text-[#718096]">(optional)</span>
              </label>
              <Textarea
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. High OPD volume this week — please credit before tomorrow morning."
                className="rounded-xl border-[#DCE6F7] text-xs"
                data-testid="textarea-request-topup-note"
              />
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700"
              >
                {errorMsg}
              </div>
            )}
            </div>

            <DialogFooter className="shrink-0 gap-2 border-t border-[#EEF4FF] bg-[#F8FAFF]/60 px-6 py-3.5 sm:justify-end sm:space-x-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
                className="rounded-xl border-[#DCE6F7] text-xs font-bold"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting}
                className="rounded-xl bg-[#087DE5] px-4 text-xs font-bold text-white hover:bg-[#0669C2]"
                data-testid="button-submit-topup-request"
              >
                {submitting ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="mr-1.5 h-3.5 w-3.5" />
                )}
                Submit Top-Up Request
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ChannelMeterCard({ metrics }: { metrics: ChannelQuotaMetrics }) {
  const isSms = metrics.channel === 'sms';
  const Icon = isSms ? MessageSquare : Mail;
  const label = isSms ? 'SMS Messages' : 'Email Messages';

  const statusConfig = {
    ok: {
      badge: 'Healthy',
      badgeClass: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
      barClass: 'bg-emerald-500',
      iconBg: 'bg-emerald-50 text-emerald-700',
    },
    approaching: {
      badge: `Approaching (${metrics.warningThresholdPercent}%+)`,
      badgeClass: 'bg-amber-50 text-amber-800 ring-amber-200',
      barClass: 'bg-amber-500',
      iconBg: 'bg-amber-50 text-amber-700',
    },
    exceeded: {
      badge: metrics.overage > 0 ? 'Exceeded' : 'Limit Reached',
      badgeClass: 'bg-rose-50 text-rose-700 ring-rose-200',
      barClass: 'bg-rose-600',
      iconBg: 'bg-rose-50 text-rose-700',
    },
    unmetered: {
      badge: 'Unmetered',
      badgeClass: 'bg-slate-100 text-slate-600 ring-slate-200',
      barClass: 'bg-[#315CEB]',
      iconBg: 'bg-[#EEF4FF] text-[#172C83]',
    },
  }[metrics.alertStatus];

  const barWidth =
    metrics.utilizationPercent != null ? Math.min(100, Math.max(0, metrics.utilizationPercent)) : 0;

  return (
    <div
      data-testid={`quota-meter-${metrics.channel}`}
      className="flex flex-col justify-between rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className={cn('grid h-9 w-9 place-items-center rounded-xl', statusConfig.iconBg)}>
              <Icon className="h-4.5 w-4.5" />
            </div>
            <div>
              <h4 className="text-sm font-extrabold text-[#172B4D]">{label}</h4>
              <p className="text-[11px] font-medium text-[#718096]">
                {metrics.totalAllowance != null
                  ? `Plan ${metrics.planQuota?.toLocaleString('en-IN') ?? 0} + Top-up ${metrics.topupCredited.toLocaleString('en-IN')}`
                  : 'No Fixed Monthly cap active'}
              </p>
            </div>
          </div>
          <span
            className={cn(
              'inline-flex items-center rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ring-1',
              statusConfig.badgeClass,
            )}
          >
            {statusConfig.badge}
          </span>
        </div>

        <div className="mt-4 flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5">
            <span
              className="font-mono text-2xl font-extrabold text-[#172B4D] tabular-nums"
              data-testid={`quota-used-${metrics.channel}`}
            >
              {metrics.used.toLocaleString('en-IN')}
            </span>
            {metrics.totalAllowance != null && (
              <span className="font-mono text-xs font-semibold text-[#718096] tabular-nums">
                / {metrics.totalAllowance.toLocaleString('en-IN')}
              </span>
            )}
          </div>
          {metrics.utilizationPercent != null && (
            <span className="font-mono text-xs font-extrabold text-[#4A5975] tabular-nums">
              {metrics.utilizationPercent.toFixed(1)}%
            </span>
          )}
        </div>

        {metrics.totalAllowance != null && (
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EEF4FF]">
            <div
              className={cn('h-full rounded-full transition-all duration-300', statusConfig.barClass)}
              style={{ width: `${barWidth}%` }}
            />
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-3 gap-2 border-t border-[#EEF4FF] pt-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
            Remaining
          </div>
          <div
            className="mt-0.5 font-mono text-sm font-extrabold text-[#172B4D] tabular-nums"
            data-testid={`quota-remaining-${metrics.channel}`}
          >
            {metrics.remaining != null ? metrics.remaining.toLocaleString('en-IN') : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
            Top-up Bal.
          </div>
          <div
            className="mt-0.5 font-mono text-sm font-extrabold text-[#172C83] tabular-nums"
            data-testid={`quota-topup-${metrics.channel}`}
          >
            {metrics.topupRemaining.toLocaleString('en-IN')}
          </div>
        </div>
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
            Overage
          </div>
          <div
            className={cn(
              'mt-0.5 font-mono text-sm font-extrabold tabular-nums',
              metrics.overage > 0 ? 'text-rose-600' : 'text-[#172B4D]',
            )}
            data-testid={`quota-overage-${metrics.channel}`}
          >
            {metrics.overage.toLocaleString('en-IN')}
          </div>
        </div>
      </div>

      {metrics.overage > 0 && metrics.overageRatePerUnit != null && (
        <div className="mt-2.5 flex items-center justify-between rounded-xl bg-rose-50 px-3 py-1.5 text-[11px] font-semibold text-rose-800">
          <span>Est. overage ({fmtINR(metrics.overageRatePerUnit, 4)}/msg)</span>
          <span className="font-mono font-extrabold">{fmtINR(metrics.estimatedOverageCost)}</span>
        </div>
      )}
    </div>
  );
}

export type TopupRequestStatusFilter = 'all' | 'pending' | 'credited' | 'closed';
export type TopupRequestChannelFilter = 'all' | 'sms' | 'email';

const TOPUP_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: TopupRequestStatusFilter;
  label: string;
}> = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'credited', label: 'Credited' },
  { value: 'closed', label: 'Closed' },
];

const TOPUP_CHANNEL_FILTER_OPTIONS: ReadonlyArray<{
  value: TopupRequestChannelFilter;
  label: string;
}> = [
  { value: 'all', label: 'All' },
  { value: 'sms', label: 'SMS' },
  { value: 'email', label: 'Email' },
];

export function QuotaUsageSection({
  quotaUsage,
  loading,
  selectedMonth,
  onMonthChange,
  mode = 'clinic',
  isBranchSession = false,
  canManage = false,
  availablePlans = [],
  onAssignPlan,
  onCreditTopup,
  onRequestTopup,
  onViewSupportTickets,
}: {
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  loading?: boolean;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  mode?: 'clinic' | 'superadmin';
  isBranchSession?: boolean;
  canManage?: boolean;
  availablePlans?: AssignablePlanOption[];
  onAssignPlan?: (
    planId: string | null,
    options?: { planStartedAt?: string | null; planExpiresAt?: string | null },
  ) => Promise<void>;
  onCreditTopup?: (payload: {
    channel: 'sms' | 'email';
    topupPackId?: string | null;
    quantity?: number | null;
    amount?: number | null;
    label?: string | null;
    note?: string | null;
    usageMonth: string;
  }) => Promise<void>;
  onRequestTopup?: (defaultChannel?: 'sms' | 'email') => void;
  onViewSupportTickets?: () => void;
}) {
  const [selectedPlanId, setSelectedPlanId] = useState<string>(quotaUsage?.plan?.id ?? '');
  const [planExpiresAtInput, setPlanExpiresAtInput] = useState<string>('');
  const [savingPlan, setSavingPlan] = useState(false);

  const [topupChannel, setTopupChannel] = useState<'sms' | 'email'>('sms');
  const [topupPackId, setTopupPackId] = useState<string>('');
  const [customQty, setCustomQty] = useState<string>('500');
  const [customAmount, setCustomAmount] = useState<string>('');
  const [topupNote, setTopupNote] = useState<string>('');
  const [savingTopup, setSavingTopup] = useState(false);

  const [requestStatusFilter, setRequestStatusFilter] =
    useState<TopupRequestStatusFilter>('all');
  const [requestChannelFilter, setRequestChannelFilter] =
    useState<TopupRequestChannelFilter>('all');

  const allTopupRequests = quotaUsage?.topupRequests ?? [];
  const hasActiveRequestFilter =
    requestStatusFilter !== 'all' || requestChannelFilter !== 'all';
  const filteredTopupRequests = allTopupRequests.filter((req) => {
    if (requestStatusFilter !== 'all' && req.status !== requestStatusFilter) {
      return false;
    }
    if (requestChannelFilter !== 'all' && req.channel !== requestChannelFilter) {
      return false;
    }
    return true;
  });

  // Sync selectedPlanId when clinic's plan changes externally
  const currentPlanId = quotaUsage?.plan?.id ?? '';
  const effectivePlanSelection = selectedPlanId || currentPlanId;

  const channelPacks = (quotaUsage?.plan?.topupPacks ?? []).filter(
    (p) => p.channel === topupChannel,
  );

  async function handlePlanSave() {
    if (!onAssignPlan) return;
    setSavingPlan(true);
    try {
      await onAssignPlan(effectivePlanSelection ? effectivePlanSelection : null);
    } finally {
      setSavingPlan(false);
    }
  }

  async function handleTopupSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!onCreditTopup) return;
    setSavingTopup(true);
    try {
      if (topupPackId) {
        await onCreditTopup({
          channel: topupChannel,
          topupPackId,
          note: topupNote.trim() || null,
          usageMonth: selectedMonth,
        });
      } else {
        const qty = Number.parseInt(customQty, 10);
        if (!Number.isFinite(qty) || qty < 1) return;
        const parsedAmt = customAmount.trim() ? Number.parseFloat(customAmount) : null;
        await onCreditTopup({
          channel: topupChannel,
          quantity: qty,
          amount: parsedAmt != null && Number.isFinite(parsedAmt) ? parsedAmt : null,
          note: topupNote.trim() || null,
          usageMonth: selectedMonth,
        });
      }
      setTopupNote('');
      setTopupPackId('');
    } finally {
      setSavingTopup(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="clinic-quota-usage-section">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE6F7] bg-white/95 px-4 py-3.5 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold text-[#172B4D]">
                Monthly SMS &amp; Email Quota Usage
              </h3>
              {quotaUsage?.plan ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#EEF4FF] px-2.5 py-0.5 text-[11px] font-bold text-[#172C83]">
                  <Sparkles className="h-3 w-3" />
                  {quotaUsage.plan.name}
                  {quotaUsage.hasFixedMonthlyQuota ? ' · Fixed Monthly' : ' · Tiered'}
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
                  No Subscription Plan Assigned
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[#718096]">
              {quotaUsage?.hasFixedMonthlyQuota
                ? `Live sends for ${quotaUsage.usageMonthLabel} tallied against included monthly quota plus credited top-ups.`
                : `Showing ${quotaUsage?.usageMonthLabel || selectedMonth} sends. Assign a Fixed Monthly plan to enforce SMS & Email allowances.`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === 'clinic' && !isBranchSession && quotaUsage?.hasFixedMonthlyQuota && onRequestTopup && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                const preferred =
                  quotaUsage.activeAlerts.find((a) => a.severity === 'exceeded')?.channel ??
                  quotaUsage.activeAlerts[0]?.channel ??
                  'sms';
                onRequestTopup(preferred);
              }}
              data-testid="button-card-request-topup"
              className="h-9 rounded-xl bg-[#087DE5] px-3.5 text-xs font-bold text-white hover:bg-[#0669C2]"
            >
              <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
              Request Top-Up
            </Button>
          )}
          <label className="text-[11px] font-bold uppercase tracking-wider text-[#718096]">
            Month
          </label>
          <Input
            type="month"
            value={selectedMonth}
            onChange={(e) => {
              if (e.target.value) onMonthChange(e.target.value);
            }}
            className="h-9 w-40 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172B4D]"
            data-testid="input-quota-month"
          />
        </div>
      </div>

      {/* Plan Validity & Expiry Strip */}
      {quotaUsage?.plan && (
        <div
          data-testid="clinic-plan-expiry-strip"
          className={cn(
            'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 shadow-xs',
            quotaUsage.planExpiry?.isExpired
              ? 'border-rose-300 bg-rose-50 text-rose-950'
              : quotaUsage.planExpiry?.isExpiringSoon
                ? 'border-amber-300 bg-amber-50/90 text-amber-950'
                : 'border-[#DCE6F7] bg-[#F8FAFF] text-[#172B4D]',
          )}
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
            <div className="flex items-center gap-2">
              <Calendar
                className={cn(
                  'h-4 w-4 shrink-0',
                  quotaUsage.planExpiry?.isExpired
                    ? 'text-rose-600'
                    : quotaUsage.planExpiry?.isExpiringSoon
                      ? 'text-amber-600'
                      : 'text-[#315CEB]',
                )}
              />
              <div>
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Plan Start
                </span>
                <div className="font-bold text-[#172B4D]" data-testid="plan-start-date-display">
                  {quotaUsage.planExpiry?.planStartDateDisplay ||
                    fmtShortDate(quotaUsage.plan.planStartedAt || quotaUsage.plan.assignedAt)}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Clock
                className={cn(
                  'h-4 w-4 shrink-0',
                  quotaUsage.planExpiry?.isExpired
                    ? 'text-rose-600'
                    : quotaUsage.planExpiry?.isExpiringSoon
                      ? 'text-amber-600'
                      : 'text-[#087DE5]',
                )}
              />
              <div>
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Plan Expiry
                </span>
                <div
                  className={cn(
                    'font-bold',
                    quotaUsage.planExpiry?.isExpired ? 'text-rose-700' : 'text-[#172B4D]',
                  )}
                  data-testid="plan-expiry-date-display"
                >
                  {quotaUsage.planExpiry?.planExpiryDateDisplay ||
                    fmtShortDate(quotaUsage.plan.planExpiresAt)}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {quotaUsage.planExpiry?.isExpired ? (
              <span
                data-testid="badge-plan-expiry-status"
                className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-3 py-1 text-[11px] font-extrabold text-white"
              >
                <Lock className="h-3 w-3" />
                Plan Expired · Bookings Locked
              </span>
            ) : quotaUsage.planExpiry?.daysRemaining != null ? (
              <span
                data-testid="badge-plan-expiry-status"
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-extrabold tabular-nums ring-1',
                  quotaUsage.planExpiry.isExpiringSoon
                    ? 'bg-amber-100 text-amber-900 ring-amber-300'
                    : 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                )}
              >
                {quotaUsage.planExpiry.daysRemaining} day
                {quotaUsage.planExpiry.daysRemaining === 1 ? '' : 's'} remaining
              </span>
            ) : null}

            {quotaUsage.bookingLock?.bookingLocked &&
              quotaUsage.bookingLock.reason === 'quota_exhausted' && (
                <span
                  data-testid="badge-quota-booking-locked"
                  className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-3 py-1 text-[11px] font-extrabold text-white"
                >
                  <Lock className="h-3 w-3" />
                  Bookings Locked · Quota Exhausted
                </span>
              )}
          </div>
        </div>
      )}

      {/* Branch-login read-only notice */}
      {mode === 'clinic' && isBranchSession && (
        <div
          role="note"
          data-testid="branch-topup-readonly-notice"
          className="flex items-start gap-2.5 rounded-2xl border border-[#C7DAFA] bg-[#F3F7FF] px-4 py-3 text-xs text-[#172C83]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
          <div className="space-y-0.5">
            <div className="font-extrabold">
              Shared Group Quota · Read-Only on Branch Login
            </div>
            <p className="text-[11.5px] font-medium text-[#4A5975]">
              Messaging quota and top-ups are shared across your clinic group and managed from the{' '}
              <span className="font-bold text-[#172B4D]">main clinic login</span>. Sign in with the
              main clinic account to request SMS or Email top-ups.
            </p>
          </div>
        </div>
      )}

      {/* Inline Alert Banner */}
      <QuotaAlertBanner
        quotaUsage={quotaUsage}
        isBranchSession={mode === 'clinic' && isBranchSession}
        onRequestTopup={mode === 'clinic' && !isBranchSession ? onRequestTopup : undefined}
      />

      {/* Meter Cards */}
      {loading || !quotaUsage ? (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="h-44 animate-pulse rounded-2xl border border-[#DCE6F7] bg-white/80" />
          <div className="h-44 animate-pulse rounded-2xl border border-[#DCE6F7] bg-white/80" />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <ChannelMeterCard metrics={quotaUsage.sms} />
          <ChannelMeterCard metrics={quotaUsage.email} />
        </div>
      )}

      {/* Super Admin Plan Assignment & Top-up Credit Controls */}
      {mode === 'superadmin' && canManage && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Plan assignment */}
          {onAssignPlan && (
            <div className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-[#172C83]" />
                <h4 className="text-sm font-extrabold text-[#172B4D]">Assigned Subscription Plan</h4>
              </div>
              <p className="mt-1 text-xs text-[#718096]">
                Assign a Fixed Monthly plan to activate monthly SMS &amp; Email quotas and automatic 80%/100% alerts.
              </p>

              <div className="mt-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedPlanId === '__none__' ? '' : effectivePlanSelection}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setSelectedPlanId(nextVal || '__none__');
                      if (nextVal) {
                        const matched = availablePlans.find((p) => p.id === nextVal);
                        setPlanExpiresAtInput(
                          computeDefaultExpiryDateInput(matched?.billingCycle),
                        );
                      } else {
                        setPlanExpiresAtInput('');
                      }
                    }}
                    className="h-9 min-w-[220px] flex-1 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D] focus:border-[#315CEB] focus:outline-none"
                    data-testid="select-clinic-plan"
                  >
                    <option value="">No plan assigned</option>
                    {availablePlans
                      .filter(
                        (p) =>
                          (p.status === 'active' && p.pricingModel !== 'free_plan') ||
                          p.id === currentPlanId,
                      )
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                          {p.pricingModel === 'fixed_monthly_quota'
                            ? ` — Fixed Monthly (${(p.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS / ${(p.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Email)`
                            : ' — Tiered Per-Patient'}
                        </option>
                      ))}
                  </select>
                </div>

                {selectedPlanId !== '__none__' && effectivePlanSelection && (
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[180px] flex-1">
                      <label className="mb-1 block text-[11px] font-bold text-[#4A5975]">
                        Plan Expiry Date (leave blank for default billing cycle)
                      </label>
                      <Input
                        type="date"
                        value={planExpiresAtInput}
                        onChange={(e) => setPlanExpiresAtInput(e.target.value)}
                        className="h-9 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold"
                        data-testid="input-clinic-plan-expiry"
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingPlan}
                      onClick={() => {
                        const nextId =
                          selectedPlanId === '__none__'
                            ? null
                            : (selectedPlanId || currentPlanId) || null;
                        setSavingPlan(true);
                        onAssignPlan(
                          nextId,
                          nextId && planExpiresAtInput
                            ? { planExpiresAt: planExpiresAtInput }
                            : undefined,
                        ).finally(() => setSavingPlan(false));
                      }}
                      className="h-9 rounded-xl bg-[#172C83] px-4 text-xs font-bold text-white hover:bg-[#0F2066]"
                      data-testid="button-save-clinic-plan"
                    >
                      {savingPlan && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      {currentPlanId ? 'Save / Renew Plan' : 'Enable Plan'}
                    </Button>
                  </div>
                )}

                {(selectedPlanId === '__none__' || !effectivePlanSelection) && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={savingPlan}
                      onClick={() => {
                        setSavingPlan(true);
                        onAssignPlan(null).finally(() => setSavingPlan(false));
                      }}
                      className="h-9 rounded-xl bg-[#172C83] px-4 text-xs font-bold text-white hover:bg-[#0F2066]"
                      data-testid="button-save-clinic-plan"
                    >
                      {savingPlan && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      Remove Plan
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Top-up Credit form */}
          {onCreditTopup && (
            <form
              onSubmit={handleTopupSubmit}
              className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
            >
              <div className="flex items-center gap-2">
                <PlusCircle className="h-4 w-4 text-[#087DE5]" />
                <h4 className="text-sm font-extrabold text-[#172B4D]">
                  Credit Top-Up Balance ({quotaUsage?.usageMonthLabel || selectedMonth})
                </h4>
              </div>
              <p className="mt-1 text-xs text-[#718096]">
                Add SMS or Email top-up credits to increase this clinic&apos;s monthly allowance immediately.
              </p>

              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#4A5975]">Channel</label>
                  <select
                    value={topupChannel}
                    onChange={(e) => {
                      setTopupChannel(e.target.value as 'sms' | 'email');
                      setTopupPackId('');
                    }}
                    className="h-9 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
                    data-testid="select-topup-channel"
                  >
                    <option value="sms">SMS Top-Up</option>
                    <option value="email">Email Top-Up</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#4A5975]">
                    Top-Up Pack or Custom
                  </label>
                  <select
                    value={topupPackId}
                    onChange={(e) => setTopupPackId(e.target.value)}
                    className="h-9 w-full rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D]"
                    data-testid="select-topup-pack"
                  >
                    <option value="">Custom quantity</option>
                    {channelPacks.map((pack) => (
                      <option key={pack.id} value={pack.id}>
                        {pack.label || `${pack.quantity.toLocaleString('en-IN')} ${pack.channel.toUpperCase()}`} —{' '}
                        {pack.quantity.toLocaleString('en-IN')} msgs ({fmtINR(pack.price)})
                      </option>
                    ))}
                  </select>
                </div>

                {!topupPackId && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-[#4A5975]">
                        Quantity (messages)
                      </label>
                      <Input
                        type="number"
                        min={1}
                        required
                        value={customQty}
                        onChange={(e) => setCustomQty(e.target.value)}
                        className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                        data-testid="input-topup-quantity"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-bold text-[#4A5975]">
                        Billed Amount (₹, optional)
                      </label>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="e.g. 250"
                        value={customAmount}
                        onChange={(e) => setCustomAmount(e.target.value)}
                        className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold"
                        data-testid="input-topup-amount"
                      />
                    </div>
                  </>
                )}

                <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
                  <Input
                    type="text"
                    placeholder="Optional note (e.g. Invoice #1042 or goodwill credit)"
                    value={topupNote}
                    onChange={(e) => setTopupNote(e.target.value)}
                    className="h-9 flex-1 rounded-xl border-[#DCE6F7] text-xs"
                    data-testid="input-topup-note"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={savingTopup}
                    className="h-9 rounded-xl bg-[#087DE5] px-4 text-xs font-bold text-white hover:bg-[#0669C2]"
                    data-testid="button-credit-topup"
                  >
                    {savingTopup && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                    Credit Balance
                  </Button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Available Top-Up Packs & Per-Unit Pricing */}
      {quotaUsage && (
        <div
          data-testid="quota-topup-packs-section"
          className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Package className="h-4 w-4 text-[#172C83]" />
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
                Available Top-Up Packs &amp; Rates
              </h4>
            </div>
            {quotaUsage.hasFixedMonthlyQuota && quotaUsage.plan && (
              <span className="rounded-full bg-[#EEF4FF] px-2.5 py-0.5 text-[11px] font-bold text-[#172C83]">
                {quotaUsage.plan.name}
              </span>
            )}
          </div>

          {quotaUsage.hasFixedMonthlyQuota && quotaUsage.plan ? (
            <div className="grid gap-3 md:grid-cols-2">
              {(['sms', 'email'] as const).map((ch) => {
                const isSms = ch === 'sms';
                const ChIcon = isSms ? MessageSquare : Mail;
                const chLabel = isSms ? 'SMS' : 'Email';
                const packs = (quotaUsage.plan?.topupPacks ?? []).filter((p) => p.channel === ch);
                const unitRate = isSms
                  ? quotaUsage.plan?.smsTopupPerUnitPrice
                  : quotaUsage.plan?.emailTopupPerUnitPrice;

                return (
                  <div
                    key={ch}
                    data-testid={`quota-packs-${ch}`}
                    className="flex flex-col justify-between rounded-xl border border-[#E5EEFB] bg-[#FAFCFF] p-3.5"
                  >
                    <div>
                      <div className="mb-2.5 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#172B4D]">
                          <ChIcon className="h-3.5 w-3.5 text-[#087DE5]" />
                          {chLabel} Top-Up Options
                        </span>
                        {unitRate != null && (
                          <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[10.5px] font-bold text-[#4A5975] ring-1 ring-[#DCE6F7]">
                            {fmtINR(unitRate, 4)} / {chLabel.toLowerCase()}
                          </span>
                        )}
                      </div>

                      {packs.length > 0 ? (
                        <div className="space-y-1.5">
                          {packs.map((pack) => (
                            <div
                              key={pack.id}
                              className="flex items-center justify-between gap-2 rounded-lg border border-[#E5EEFB] bg-white px-3 py-2 text-xs"
                            >
                              <div>
                                <div className="font-bold text-[#172B4D]">
                                  {pack.label || `${pack.quantity.toLocaleString('en-IN')} ${chLabel} Pack`}
                                </div>
                                <div className="text-[11px] text-[#718096]">
                                  +{pack.quantity.toLocaleString('en-IN')} {chLabel} messages
                                </div>
                              </div>
                              <div className="font-mono text-xs font-extrabold text-[#172C83]">
                                {fmtINR(pack.price)}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="rounded-lg border border-dashed border-[#DCE6F7] bg-white px-3 py-2.5 text-[11.5px] text-[#718096]">
                          No preset {chLabel} packs configured for this plan. Custom quantities can be
                          requested{unitRate != null ? ` at ${fmtINR(unitRate, 4)}/msg` : ''}.
                        </p>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#E5EEFB] pt-2.5 text-[11px]">
                      <span className="text-[#5F6F86]">
                        {unitRate != null
                          ? `Custom quantity rate: ${fmtINR(unitRate, 4)}/msg`
                          : 'Custom quantities supported via Support'}
                      </span>
                      {mode === 'clinic' && !isBranchSession && onRequestTopup && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onRequestTopup(ch)}
                          data-testid={`button-packs-request-topup-${ch}`}
                          className="h-7 rounded-lg border-[#B6CBF2] bg-white px-2.5 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                        >
                          Request {chLabel}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              data-testid="quota-non-fixed-plan-notice"
              className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#DCE6F7] bg-[#F8FAFF] px-3.5 py-3 text-xs text-[#4A5975]"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
              <div>
                {quotaUsage.plan ? (
                  <>
                    Your clinic is currently on the{' '}
                    <span className="font-bold text-[#172B4D]">{quotaUsage.plan.name}</span>{' '}
                    (Tiered Per-Patient) plan. Monthly SMS &amp; Email top-up packs apply only to
                    Fixed Monthly quota plans.
                  </>
                ) : (
                  <>
                    No Fixed Monthly quota plan is currently assigned to this clinic. SMS &amp;
                    Email top-up packs and per-unit rates become available once a Fixed Monthly plan
                    is active.
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Top-Up Request History */}
      {quotaUsage && (
        <div
          data-testid="quota-topup-requests-section"
          className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Ticket className="h-4 w-4 text-[#087DE5]" />
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
                Top-Up Request History
              </h4>
            </div>
            <div className="flex items-center gap-2">
              <span
                data-testid="quota-topup-requests-count"
                className="rounded-full bg-[#EEF4FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]"
              >
                {hasActiveRequestFilter
                  ? `${filteredTopupRequests.length} of ${allTopupRequests.length} request${allTopupRequests.length === 1 ? '' : 's'}`
                  : `${allTopupRequests.length} request${allTopupRequests.length === 1 ? '' : 's'}`}
              </span>
              {mode === 'clinic' && onViewSupportTickets && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={onViewSupportTickets}
                  data-testid="button-topup-requests-open-support"
                  className="h-7 rounded-lg px-2 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                >
                  Open Support
                  <ExternalLink className="ml-1 h-3 w-3" />
                </Button>
              )}
            </div>
          </div>

          <div
            data-testid="quota-topup-requests-filters"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div
                role="group"
                aria-label="Filter top-up requests by status"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Status
                </span>
                {TOPUP_STATUS_FILTER_OPTIONS.map((opt) => {
                  const active = requestStatusFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setRequestStatusFilter(opt.value)}
                      data-testid={`filter-topup-status-${opt.value}`}
                      className={cn(
                        'cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors',
                        active
                          ? 'border-[#172C83] bg-[#172C83] text-white shadow-2xs'
                          : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:border-[#B6CBF2] hover:bg-[#EEF4FF] hover:text-[#172C83]',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div
                role="group"
                aria-label="Filter top-up requests by channel"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Channel
                </span>
                {TOPUP_CHANNEL_FILTER_OPTIONS.map((opt) => {
                  const active = requestChannelFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setRequestChannelFilter(opt.value)}
                      data-testid={`filter-topup-channel-${opt.value}`}
                      className={cn(
                        'cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors',
                        active
                          ? 'border-[#087DE5] bg-[#087DE5] text-white shadow-2xs'
                          : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:border-[#B6CBF2] hover:bg-[#EEF4FF] hover:text-[#172C83]',
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {hasActiveRequestFilter && (
              <button
                type="button"
                onClick={() => {
                  setRequestStatusFilter('all');
                  setRequestChannelFilter('all');
                }}
                data-testid="button-clear-topup-filters"
                className="cursor-pointer text-[11px] font-bold text-[#087DE5] hover:text-[#172C83] hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>

          {allTopupRequests.length === 0 ? (
            <div
              data-testid="quota-topup-requests-empty"
              className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-4 text-center text-xs text-[#718096]"
            >
              No top-up requests have been submitted yet.
              {mode === 'clinic' &&
                (isBranchSession
                  ? ' Requests submitted from the main clinic login will appear here.'
                  : quotaUsage.hasFixedMonthlyQuota
                    ? ' Use Request Top-Up above whenever you need extra SMS or Email messages.'
                    : '')}
            </div>
          ) : filteredTopupRequests.length === 0 ? (
            <div
              data-testid="quota-topup-requests-filtered-empty"
              className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-4 text-center text-xs text-[#718096]"
            >
              <p>No top-up requests match the selected filters.</p>
              <button
                type="button"
                onClick={() => {
                  setRequestStatusFilter('all');
                  setRequestChannelFilter('all');
                }}
                className="mt-1.5 cursor-pointer font-bold text-[#087DE5] hover:text-[#172C83] hover:underline"
              >
                Show all requests
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#EEF4FF]">
              {filteredTopupRequests.map((req) => {
                const statusBadge =
                  req.status === 'credited'
                    ? {
                        label: 'Credited',
                        className: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                      }
                    : req.status === 'closed'
                      ? {
                          label: 'Closed',
                          className: 'bg-slate-100 text-slate-600 ring-slate-200',
                        }
                      : {
                          label: 'Pending',
                          className: 'bg-amber-50 text-amber-800 ring-amber-200',
                        };

                const displayAmount =
                  req.status === 'credited' && req.creditedAmount != null
                    ? req.creditedAmount
                    : req.estimatedAmount;
                const displayQty =
                  req.status === 'credited' && req.creditedQuantity != null
                    ? req.creditedQuantity
                    : req.quantity;

                return (
                  <div
                    key={req.ticketId}
                    data-testid={`topup-request-row-${req.ticketNumber}`}
                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <span
                        className={cn(
                          'mt-0.5 inline-flex shrink-0 items-center rounded-lg px-2 py-0.5 text-[10.5px] font-extrabold uppercase',
                          req.channel === 'sms'
                            ? 'bg-sky-50 text-sky-700'
                            : 'bg-indigo-50 text-indigo-700',
                        )}
                      >
                        {req.channel}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-[#172B4D]">
                            +{displayQty.toLocaleString('en-IN')} messages
                          </span>
                          <span className="text-[#5F6F86]">· {req.packLabel}</span>
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold ring-1',
                              statusBadge.className,
                            )}
                          >
                            {statusBadge.label}
                          </span>
                          {req.usageMonthLabel && (
                            <span className="rounded-full bg-[#F3F7FF] px-2 py-0.5 text-[10px] font-semibold text-[#4A5975]">
                              {req.usageMonthLabel}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#718096]">
                          {mode === 'clinic' && onViewSupportTickets ? (
                            <button
                              type="button"
                              onClick={onViewSupportTickets}
                              className="inline-flex items-center gap-1 font-mono font-bold text-[#172C83] hover:underline"
                            >
                              <Ticket className="h-3 w-3" />
                              {req.ticketNumber}
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-mono font-bold text-[#4A5975]">
                              <Ticket className="h-3 w-3" />
                              {req.ticketNumber}
                            </span>
                          )}
                          <span>Requested {fmtShortDate(req.createdAt)}</span>
                          {req.status === 'credited' && req.creditedAt && (
                            <span className="text-emerald-700">
                              · Credited {fmtShortDate(req.creditedAt)}
                            </span>
                          )}
                        </div>
                        {req.note && (
                          <p className="mt-0.5 text-[11px] text-[#718096]">{req.note}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-[11px] text-[#718096]">
                      {displayAmount != null && (
                        <span className="font-mono font-bold text-[#172B4D]">
                          {req.status === 'credited' ? '' : 'Est. '}
                          {fmtINR(displayAmount)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Plan & Usage History */}
      <PlanUsageHistoryCard quotaUsage={quotaUsage} />

      {/* Top-up Credits Ledger */}
      {quotaUsage && (
        <div
          data-testid="quota-topup-credits-section"
          className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
        >
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
              Credited Top-Up Balances ({quotaUsage.usageMonthLabel})
            </h4>
            <span className="rounded-full bg-[#EEF4FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
              {quotaUsage.topupCredits.length} credit{quotaUsage.topupCredits.length === 1 ? '' : 's'}
            </span>
          </div>
          {quotaUsage.topupCredits.length === 0 ? (
            <div
              data-testid="quota-topup-credits-empty"
              className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-4 text-center text-xs text-[#718096]"
            >
              No top-up credits have been added for {quotaUsage.usageMonthLabel}.
            </div>
          ) : (
            <div className="divide-y divide-[#EEF4FF]">
              {quotaUsage.topupCredits.map((credit) => (
                <div
                  key={credit.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={cn(
                        'inline-flex items-center rounded-lg px-2 py-0.5 text-[10.5px] font-extrabold uppercase',
                        credit.channel === 'sms'
                          ? 'bg-sky-50 text-sky-700'
                          : 'bg-indigo-50 text-indigo-700',
                      )}
                    >
                      {credit.channel}
                    </span>
                    <div>
                      <span className="font-bold text-[#172B4D]">
                        +{credit.quantity.toLocaleString('en-IN')} messages
                      </span>
                      {credit.label && (
                        <span className="ml-1.5 text-[#5F6F86]">· {credit.label}</span>
                      )}
                      {credit.note && (
                        <p className="text-[11px] text-[#718096]">{credit.note}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-[#718096]">
                    {credit.amount != null && (
                      <span className="font-mono font-bold text-[#172B4D]">
                        {fmtINR(credit.amount)}
                      </span>
                    )}
                    <span>{fmtShortDate(credit.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {quotaUsage && quotaUsage.hasFixedMonthlyQuota && quotaUsage.activeAlerts.length === 0 && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-2 text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            Both SMS and Email usage are comfortably within the monthly allowance for{' '}
            {quotaUsage.usageMonthLabel}. Alerts automatically trigger at 80% and 100%.
          </span>
        </div>
      )}
    </div>
  );
}
