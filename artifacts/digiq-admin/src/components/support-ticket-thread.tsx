import { useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import {
  ArrowUpRight,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Coins,
  Gauge,
  Layers,
  LifeBuoy,
  Loader2,
  Mail,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Ticket,
  UserRound,
  Zap,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { formatRelativeTime } from '@/lib/notifications-api';
import type { SupportTicketItem, TicketStatus } from '@/lib/support-api';
import { cn } from '@/lib/utils';

export const TICKET_STATUS_STYLE: Record<
  TicketStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  open: {
    label: 'Open',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
  },
  replied: {
    label: 'Replied',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
    dotClass: 'bg-sky-500',
  },
  resolved: {
    label: 'Resolved',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dotClass: 'bg-emerald-500',
  },
};

export function TicketStatusBadge({
  status,
  className,
}: {
  status: TicketStatus;
  className?: string;
}) {
  const cfg = TICKET_STATUS_STYLE[status] || TICKET_STATUS_STYLE.open;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold',
        cfg.badgeClass,
        className,
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', cfg.dotClass)} />
      {cfg.label}
    </span>
  );
}

interface SupportTicketThreadProps {
  ticket: SupportTicketItem;
  viewerRole: 'patient' | 'clinic' | 'super_admin';
  onSendReply: (message: string) => Promise<void>;
  onResolve: () => Promise<void>;
  onReopen?: () => Promise<void>;
  sendingReply?: boolean;
  resolving?: boolean;
  reopening?: boolean;
  canReply?: boolean;
  canResolve?: boolean;
  canReopen?: boolean;
  canCreditTopup?: boolean;
  onOpenCreditTopup?: () => void;
  canAssignPlan?: boolean;
  onOpenAssignPlan?: () => void;
  clinicQuotaHref?: string;
}

function formatBillingCycleLabel(cycle: string | null | undefined): string {
  if (cycle === 'yearly') return 'Yearly';
  if (cycle === 'quarterly') return 'Quarterly';
  return 'Monthly';
}

function formatTopupCurrency(amount: number | null, currency?: string): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  const symbol = !currency || currency.toUpperCase() === 'INR' ? '₹' : `${currency.toUpperCase()} `;
  return `${symbol}${amount.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function SupportTicketThread({
  ticket,
  viewerRole,
  onSendReply,
  onResolve,
  onReopen,
  sendingReply = false,
  resolving = false,
  reopening = false,
  canReply = true,
  canResolve = true,
  canReopen,
  canCreditTopup = false,
  onOpenCreditTopup,
  canAssignPlan = false,
  onOpenAssignPlan,
  clinicQuotaHref,
}: SupportTicketThreadProps) {
  const [replyText, setReplyText] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);

  const isResolved = ticket.status === 'resolved';
  const allowReopen = (canReopen ?? canResolve) && Boolean(onReopen);
  const replies = ticket.replies ?? [];

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const clean = replyText.trim();
    if (!clean) {
      setReplyError('Please enter a message before sending.');
      return;
    }
    setReplyError(null);
    try {
      await onSendReply(clean);
      setReplyText('');
    } catch (err: any) {
      setReplyError(err?.message || 'Could not send reply.');
    }
  }

  return (
    <div className="flex h-full flex-col" data-testid={`ticket-thread-${ticket.id}`}>
      {/* Ticket Header Metadata */}
      <div className="border-b border-[#E6ECF7] bg-[#F8FAFE] px-4 py-3.5 sm:px-5 sm:py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-lg bg-[#EAF3FF] px-2 py-0.5 font-mono text-xs font-extrabold text-[#172C83]">
                {ticket.ticketNumber}
              </span>
              <TicketStatusBadge status={ticket.status} />
              <span className="rounded-lg border border-[#DCE6F7] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#4A5975]">
                {ticket.categoryLabel}
              </span>
              <span
                className={cn(
                  'rounded-lg px-2 py-0.5 text-[11px] font-bold',
                  ticket.targetType === 'system'
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'bg-teal-50 text-teal-700',
                )}
              >
                {ticket.targetType === 'system' ? 'DigiQ System' : 'Clinic Query'}
              </span>
            </div>
            <h3 className="mt-2 text-base font-extrabold text-[#172B4D]">{ticket.subject}</h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
              <span className="inline-flex items-center gap-1">
                {ticket.requester.type === 'patient' ? (
                  <UserRound className="h-3.5 w-3.5 text-[#315CEB]" />
                ) : (
                  <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                )}
                <span className="font-semibold text-[#172B4D]">{ticket.requester.name}</span>
                {ticket.requester.branchName ? ` · ${ticket.requester.branchName}` : ''}
                {ticket.requester.phone ? ` (${ticket.requester.phone})` : ''}
              </span>
              {ticket.target.clinicName && (
                <span className="inline-flex items-center gap-1">
                  <Building2 className="h-3.5 w-3.5 text-[#0D9488]" />
                  To: {ticket.target.clinicName}
                  {ticket.target.branchName ? ` · ${ticket.target.branchName}` : ''}
                </span>
              )}
              {ticket.booking && (
                <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#172C83] ring-1 ring-[#DCE6F7]">
                  <Ticket className="h-3 w-3" />
                  Token {ticket.booking.tokenCode}
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                {formatRelativeTime(ticket.createdAt)}
              </span>
            </div>
          </div>

          {!isResolved && canResolve && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={resolving}
              onClick={onResolve}
              data-testid="button-resolve-ticket"
              className="h-9 shrink-0 rounded-xl border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 hover:bg-emerald-100 hover:text-emerald-900"
            >
              {resolving ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
              )}
              Mark as Resolved
            </Button>
          )}
        </div>
      </div>

      {/* Conversation Messages */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5 sm:px-5 sm:py-4">
        {/* Structured Top-Up Request Card */}
        {ticket.topupRequest && (
          <div
            data-testid="ticket-topup-request-card"
            className={cn(
              'rounded-2xl border p-4',
              ticket.topupRequest.status === 'credited'
                ? 'border-emerald-200 bg-emerald-50/60'
                : 'border-[#C7DBFA] bg-gradient-to-br from-[#F4F8FF] to-white',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-xl text-white',
                    ticket.topupRequest.status === 'credited'
                      ? 'bg-emerald-600'
                      : 'bg-gradient-to-br from-[#172C83] to-[#315CEB]',
                  )}
                >
                  <Zap className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#172C83]">
                      {ticket.topupRequest.channel === 'sms' ? 'SMS' : 'Email'} Top-Up Request
                    </span>
                    <span
                      data-testid="ticket-topup-status-badge"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold',
                        ticket.topupRequest.status === 'credited'
                          ? 'border-emerald-200 bg-emerald-100 text-emerald-800'
                          : 'border-amber-200 bg-amber-50 text-amber-800',
                      )}
                    >
                      {ticket.topupRequest.status === 'credited' ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          Credited
                        </>
                      ) : (
                        <>
                          <Clock className="h-3 w-3" />
                          Pending Fulfillment
                        </>
                      )}
                    </span>
                  </div>
                  {ticket.topupRequest.planName && (
                    <p className="mt-0.5 text-[11px] font-medium text-[#5F6F86]">
                      Plan: <span className="font-semibold text-[#172B4D]">{ticket.topupRequest.planName}</span>
                    </p>
                  )}
                </div>
              </div>

              {viewerRole === 'super_admin' &&
                (Boolean(clinicQuotaHref) ||
                  (ticket.topupRequest.status === 'pending' &&
                    canCreditTopup &&
                    Boolean(onOpenCreditTopup))) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {clinicQuotaHref && (
                      <Button
                        size="sm"
                        variant="outline"
                        asChild
                        data-testid="link-topup-clinic-plan-quota"
                        className="h-9 shrink-0 rounded-xl border-[#C7DBFA] bg-white px-3 text-xs font-bold text-[#172C83] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                      >
                        <Link href={clinicQuotaHref}>
                          <Gauge className="mr-1.5 h-3.5 w-3.5 text-[#315CEB]" />
                          Plan &amp; Quota
                          <ArrowUpRight className="ml-1 h-3.5 w-3.5 text-[#315CEB]" />
                        </Link>
                      </Button>
                    )}

                    {ticket.topupRequest.status === 'pending' &&
                      canCreditTopup &&
                      onOpenCreditTopup && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={onOpenCreditTopup}
                          data-testid="button-open-credit-topup"
                          className="h-9 shrink-0 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3.5 text-xs font-bold text-white shadow-sm hover:opacity-95"
                        >
                          <Coins className="mr-1.5 h-3.5 w-3.5" />
                          Credit Top-Up
                        </Button>
                      )}
                  </div>
                )}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Channel
                </div>
                <div
                  className="mt-1 inline-flex items-center gap-1.5 text-xs font-extrabold text-[#172B4D]"
                  data-testid="topup-meta-channel"
                >
                  {ticket.topupRequest.channel === 'sms' ? (
                    <Smartphone className="h-3.5 w-3.5 text-[#315CEB]" />
                  ) : (
                    <Mail className="h-3.5 w-3.5 text-[#315CEB]" />
                  )}
                  {ticket.topupRequest.channel === 'sms' ? 'SMS' : 'Email'}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  {ticket.topupRequest.isCustomQuantity ? 'Custom Quantity' : 'Requested Pack'}
                </div>
                <div
                  className="mt-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="topup-meta-quantity"
                >
                  +{ticket.topupRequest.quantity.toLocaleString('en-IN')}{' '}
                  {ticket.topupRequest.channel === 'sms' ? 'SMS' : 'Emails'}
                </div>
                {!ticket.topupRequest.isCustomQuantity && (
                  <div className="truncate text-[10px] font-medium text-[#5F6F86]">
                    {ticket.topupRequest.packLabel}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Usage Month
                </div>
                <div
                  className="mt-1 inline-flex items-center gap-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="topup-meta-month"
                >
                  <Calendar className="h-3 w-3 text-[#315CEB]" />
                  {ticket.topupRequest.usageMonthLabel || ticket.topupRequest.usageMonth}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Estimated Amount
                </div>
                <div
                  className="mt-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="topup-meta-amount"
                >
                  {formatTopupCurrency(
                    ticket.topupRequest.estimatedAmount,
                    ticket.topupRequest.currency,
                  )}
                </div>
              </div>
            </div>

            {ticket.topupRequest.status === 'credited' && (
              <div
                data-testid="ticket-topup-credited-banner"
                className="mt-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-100/70 px-3 py-2 text-xs font-semibold text-emerald-900"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                <span>
                  Credited +
                  {(
                    ticket.topupRequest.creditedQuantity ?? ticket.topupRequest.quantity
                  ).toLocaleString('en-IN')}{' '}
                  {ticket.topupRequest.channel === 'sms' ? 'SMS' : 'Emails'}
                  {ticket.topupRequest.creditedAmount !== null
                    ? ` (${formatTopupCurrency(
                        ticket.topupRequest.creditedAmount,
                        ticket.topupRequest.currency,
                      )})`
                    : ''}
                  {ticket.topupRequest.creditedByLabel
                    ? ` by ${ticket.topupRequest.creditedByLabel}`
                    : ''}
                  {ticket.topupRequest.creditedAt
                    ? ` · ${formatRelativeTime(ticket.topupRequest.creditedAt)}`
                    : ''}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Structured Plan Switch / Enquiry Request Card */}
        {ticket.planRequest && (
          <div
            data-testid="ticket-plan-request-card"
            className={cn(
              'rounded-2xl border p-4',
              ticket.planRequest.status === 'assigned'
                ? 'border-emerald-200 bg-emerald-50/60'
                : 'border-[#C7DBFA] bg-gradient-to-br from-[#F4F8FF] to-white',
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-xl text-white',
                    ticket.planRequest.status === 'assigned'
                      ? 'bg-emerald-600'
                      : 'bg-gradient-to-br from-[#172C83] to-[#315CEB]',
                  )}
                >
                  <Layers className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#172C83]">
                      {ticket.planRequest.requestType === 'plan_switch'
                        ? 'Plan Switch Request'
                        : 'Plan Enquiry Request'}
                    </span>
                    <span
                      data-testid="ticket-plan-status-badge"
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold',
                        ticket.planRequest.status === 'assigned'
                          ? 'border-emerald-200 bg-emerald-100 text-emerald-800'
                          : 'border-amber-200 bg-amber-50 text-amber-800',
                      )}
                    >
                      {ticket.planRequest.status === 'assigned' ? (
                        <>
                          <CheckCircle2 className="h-3 w-3" />
                          Assigned
                        </>
                      ) : (
                        <>
                          <Clock className="h-3 w-3" />
                          Pending Assignment
                        </>
                      )}
                    </span>
                  </div>
                  {ticket.planRequest.currentPlanName && (
                    <p className="mt-0.5 text-[11px] font-medium text-[#5F6F86]">
                      Current plan:{' '}
                      <span className="font-semibold text-[#172B4D]">
                        {ticket.planRequest.currentPlanName}
                        {ticket.planRequest.currentPlanCode
                          ? ` (${ticket.planRequest.currentPlanCode})`
                          : ''}
                      </span>
                    </p>
                  )}
                </div>
              </div>

              {viewerRole === 'super_admin' &&
                (Boolean(clinicQuotaHref) ||
                  (ticket.planRequest.status === 'pending' &&
                    canAssignPlan &&
                    Boolean(onOpenAssignPlan))) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {clinicQuotaHref && (
                      <Button
                        size="sm"
                        variant="outline"
                        asChild
                        data-testid="link-plan-clinic-plan-quota"
                        className="h-9 shrink-0 rounded-xl border-[#C7DBFA] bg-white px-3 text-xs font-bold text-[#172C83] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                      >
                        <Link href={clinicQuotaHref}>
                          <Gauge className="mr-1.5 h-3.5 w-3.5 text-[#315CEB]" />
                          Plan &amp; Quota
                          <ArrowUpRight className="ml-1 h-3.5 w-3.5 text-[#315CEB]" />
                        </Link>
                      </Button>
                    )}

                    {ticket.planRequest.status === 'pending' &&
                      canAssignPlan &&
                      onOpenAssignPlan && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={onOpenAssignPlan}
                          data-testid="button-open-assign-plan"
                          className="h-9 shrink-0 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3.5 text-xs font-bold text-white shadow-sm hover:opacity-95"
                        >
                          <Layers className="mr-1.5 h-3.5 w-3.5" />
                          {ticket.planRequest.requestType === 'plan_switch'
                            ? 'Switch Plan'
                            : 'Assign Plan'}
                        </Button>
                      )}
                  </div>
                )}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Requested Plan
                </div>
                <div
                  className="mt-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="plan-meta-name"
                >
                  {ticket.planRequest.requestedPlanName}
                </div>
                {ticket.planRequest.requestedPlanCode && (
                  <div className="truncate font-mono text-[10px] font-semibold text-[#5F6F86]">
                    {ticket.planRequest.requestedPlanCode}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Billing Cycle
                </div>
                <div
                  className="mt-1 inline-flex items-center gap-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="plan-meta-cycle"
                >
                  <Calendar className="h-3 w-3 text-[#315CEB]" />
                  {formatBillingCycleLabel(ticket.planRequest.billingCycle)}
                </div>
                <div className="truncate text-[10px] font-medium text-[#5F6F86]">
                  {ticket.planRequest.pricingModel === 'fixed_monthly_quota'
                    ? 'Fixed Monthly'
                    : 'Tiered Per-Patient'}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Base Price
                </div>
                <div
                  className="mt-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="plan-meta-price"
                >
                  {formatTopupCurrency(
                    ticket.planRequest.baseAmount,
                    ticket.planRequest.currency,
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2EAF7] bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                  Monthly Quota
                </div>
                <div
                  className="mt-1 text-xs font-extrabold text-[#172B4D]"
                  data-testid="plan-meta-quota"
                >
                  {ticket.planRequest.pricingModel === 'fixed_monthly_quota'
                    ? `${(ticket.planRequest.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS · ${(ticket.planRequest.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Email`
                    : 'Tiered usage'}
                </div>
              </div>
            </div>

            {ticket.planRequest.status === 'pending' &&
              ticket.planRequest.clinicCurrentPlanId &&
              ticket.planRequest.clinicCurrentPlanId === ticket.planRequest.requestedPlanId && (
                <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs font-medium text-amber-900">
                  This clinic is already on {ticket.planRequest.requestedPlanName}. Assigning it again will renew its billing cycle.
                </div>
              )}

            {ticket.planRequest.status === 'assigned' && (
              <div
                data-testid="ticket-plan-assigned-banner"
                className="mt-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-100/70 px-3 py-2 text-xs font-semibold text-emerald-900"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                <span>
                  Assigned{' '}
                  {ticket.planRequest.assignedPlanName || ticket.planRequest.requestedPlanName}
                  {ticket.planRequest.assignedPlanExpiryDisplay
                    ? ` (valid until ${ticket.planRequest.assignedPlanExpiryDisplay})`
                    : ''}
                  {ticket.planRequest.assignedByLabel
                    ? ` by ${ticket.planRequest.assignedByLabel}`
                    : ''}
                  {ticket.planRequest.assignedAt
                    ? ` · ${formatRelativeTime(ticket.planRequest.assignedAt)}`
                    : ''}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Initial Ticket Message */}
        <div className="rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#172C83] text-white">
                {ticket.requester.type === 'patient' ? (
                  <UserRound className="h-3.5 w-3.5" />
                ) : (
                  <Building2 className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="font-bold text-[#172B4D]">{ticket.requester.name}</span>
              <span className="rounded-md bg-[#EAF3FF] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#172C83]">
                {ticket.requester.type === 'patient' ? 'Patient' : 'Clinic'} · Initial Query
              </span>
            </div>
            <span className="text-[11px] text-[#718096]">{formatRelativeTime(ticket.createdAt)}</span>
          </div>
          <p className="mt-2.5 whitespace-pre-wrap text-sm leading-relaxed text-[#2D3B55]">
            {ticket.description}
          </p>
        </div>

        {/* Replies */}
        {replies.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-[#DCE6F7] bg-white px-4 py-3 text-xs text-[#718096]">
            <MessageSquare className="h-4 w-4 text-[#8A9BB5]" />
            No replies yet. Start the conversation below.
          </div>
        ) : (
          <div className="space-y-3">
            {replies.map((reply) => {
              const isSelf = reply.senderType === viewerRole;
              const roleBadge =
                reply.senderType === 'super_admin'
                  ? 'DigiQ Support'
                  : reply.senderType === 'clinic'
                    ? 'Clinic'
                    : 'Patient';
              return (
                <div
                  key={reply.id}
                  data-testid={`ticket-reply-${reply.id}`}
                  className={cn(
                    'rounded-2xl border p-3.5 sm:p-4',
                    isSelf
                      ? 'ml-2 border-[#B8D4FA] bg-[#EFF6FF]/75 sm:ml-8'
                      : 'mr-2 border-[#E6ECF7] bg-white sm:mr-8',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-white',
                          reply.senderType === 'super_admin'
                            ? 'bg-indigo-600'
                            : reply.senderType === 'clinic'
                              ? 'bg-teal-600'
                              : 'bg-[#087DE5]',
                        )}
                      >
                        {reply.senderType === 'super_admin' ? (
                          <ShieldCheck className="h-3.5 w-3.5" />
                        ) : reply.senderType === 'clinic' ? (
                          <Building2 className="h-3.5 w-3.5" />
                        ) : (
                          <UserRound className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <span className="font-bold text-[#172B4D]">{reply.senderLabel}</span>
                      <span className="rounded-md bg-[#EEF2FA] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#4A5975]">
                        {roleBadge}
                      </span>
                    </div>
                    <span className="text-[11px] text-[#718096]">
                      {formatRelativeTime(reply.createdAt)}
                    </span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#2D3B55]">
                    {reply.message}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        {/* Resolved banner */}
        {isResolved && (
          <div
            className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 sm:flex-row sm:items-center sm:justify-between"
            data-testid="ticket-resolved-banner"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <div>
                <span className="font-bold">Ticket Resolved</span>
                {ticket.resolvedByLabel ? ` by ${ticket.resolvedByLabel}` : ''}
                {ticket.resolvedAt ? ` · ${formatRelativeTime(ticket.resolvedAt)}` : ''}. This thread is closed for further replies.
              </div>
            </div>
            {allowReopen && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reopening}
                onClick={onReopen}
                data-testid="button-reopen-ticket"
                className="h-8 shrink-0 self-start rounded-lg border-amber-300 bg-white text-xs font-bold text-amber-800 hover:bg-amber-50 hover:text-amber-900 sm:self-auto"
              >
                {reopening ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                )}
                Reopen Ticket
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Reply Composer */}
      {!isResolved && canReply && (
        <form
          onSubmit={handleSubmit}
          className="border-t border-[#E6ECF7] bg-[#F8FAFE] px-4 py-3.5 sm:px-5"
        >
          {replyError && (
            <div className="mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700">
              {replyError}
            </div>
          )}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
            <Textarea
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder="Write a reply..."
              rows={2}
              maxLength={4000}
              className="min-h-[68px] flex-1 resize-none rounded-xl border-[#DCE6F7] bg-white text-sm"
              data-testid="input-ticket-reply"
            />
            <Button
              type="submit"
              disabled={sendingReply || !replyText.trim()}
              data-testid="button-send-ticket-reply"
              className="h-10 shrink-0 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 text-xs font-bold text-white hover:opacity-95"
            >
              {sendingReply ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-3.5 w-3.5" />
              )}
              Send Reply
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function SupportEmptySelection({ label }: { label?: string }) {
  return (
    <div className="flex h-full min-h-[220px] flex-col items-center justify-center p-6 text-center sm:p-8 lg:min-h-[360px]">
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-[#EAF3FF] text-[#172C83]">
        <LifeBuoy className="h-6 w-6" />
      </div>
      <p className="mt-3 text-sm font-extrabold text-[#172B4D]">Select a support ticket</p>
      <p className="mt-1 max-w-xs text-xs text-[#718096]">
        {label || 'Choose a ticket from the list to view the full conversation, post replies, or mark it resolved.'}
      </p>
    </div>
  );
}
