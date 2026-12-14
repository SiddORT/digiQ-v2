import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Gauge,
  Loader2,
  Mail,
  MessageSquare,
  PlusCircle,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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
  pricingModel: 'per_patient_tiered' | 'fixed_monthly_quota';
  billingCycle: 'monthly' | 'quarterly' | 'yearly';
  currency: string;
  baseAmount: number;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  smsTopupPerUnitPrice: number | null;
  emailTopupPerUnitPrice: number | null;
  status: 'active' | 'inactive';
  assignedAt: string | null;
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

export interface ClinicQuotaUsageResponse {
  clinicId: string;
  clinicName: string;
  usageMonth: string;
  usageMonthLabel: string;
  hasFixedMonthlyQuota: boolean;
  plan: AssignedPlanSummary | null;
  sms: ChannelQuotaMetrics;
  email: ChannelQuotaMetrics;
  activeAlerts: QuotaActiveAlert[];
  topupCredits: QuotaTopupCreditItem[];
}

export interface AssignablePlanOption {
  id: string;
  name: string;
  planCode: string | null;
  pricingModel: 'per_patient_tiered' | 'fixed_monthly_quota';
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

export function QuotaAlertBanner({
  quotaUsage,
  onOpenDetails,
  className,
}: {
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  onOpenDetails?: () => void;
  className?: string;
}) {
  if (!quotaUsage || !quotaUsage.activeAlerts || quotaUsage.activeAlerts.length === 0) {
    return null;
  }

  const hasExceeded = quotaUsage.activeAlerts.some((a) => a.severity === 'exceeded');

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
              {hasExceeded ? 'Monthly Messaging Quota Reached' : 'Monthly Messaging Quota Running Low'}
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

      {onOpenDetails && (
        <Button
          type="button"
          size="sm"
          variant={hasExceeded ? 'secondary' : 'outline'}
          onClick={onOpenDetails}
          className={cn(
            'h-8 shrink-0 rounded-xl text-xs font-bold',
            hasExceeded
              ? 'bg-white text-rose-700 hover:bg-rose-50'
              : 'border-amber-400 bg-white text-amber-900 hover:bg-amber-100',
          )}
        >
          View Quota Usage
        </Button>
      )}
    </div>
  );
}

function ChannelMeterCard({ metrics }: { metrics: ChannelQuotaMetrics }) {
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

export function QuotaUsageSection({
  quotaUsage,
  loading,
  selectedMonth,
  onMonthChange,
  mode = 'clinic',
  canManage = false,
  availablePlans = [],
  onAssignPlan,
  onCreditTopup,
}: {
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  loading?: boolean;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  mode?: 'clinic' | 'superadmin';
  canManage?: boolean;
  availablePlans?: AssignablePlanOption[];
  onAssignPlan?: (planId: string | null) => Promise<void>;
  onCreditTopup?: (payload: {
    channel: 'sms' | 'email';
    topupPackId?: string | null;
    quantity?: number | null;
    amount?: number | null;
    label?: string | null;
    note?: string | null;
    usageMonth: string;
  }) => Promise<void>;
}) {
  const [selectedPlanId, setSelectedPlanId] = useState<string>(quotaUsage?.plan?.id ?? '');
  const [savingPlan, setSavingPlan] = useState(false);

  const [topupChannel, setTopupChannel] = useState<'sms' | 'email'>('sms');
  const [topupPackId, setTopupPackId] = useState<string>('');
  const [customQty, setCustomQty] = useState<string>('500');
  const [customAmount, setCustomAmount] = useState<string>('');
  const [topupNote, setTopupNote] = useState<string>('');
  const [savingTopup, setSavingTopup] = useState(false);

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

        <div className="flex items-center gap-2">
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

      {/* Inline Alert Banner */}
      <QuotaAlertBanner quotaUsage={quotaUsage} />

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

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <select
                  value={selectedPlanId === '__none__' ? '' : effectivePlanSelection}
                  onChange={(e) => setSelectedPlanId(e.target.value || '__none__')}
                  className="h-9 min-w-[220px] flex-1 rounded-xl border border-[#DCE6F7] bg-white px-3 text-xs font-semibold text-[#172B4D] focus:border-[#315CEB] focus:outline-none"
                  data-testid="select-clinic-plan"
                >
                  <option value="">No plan assigned</option>
                  {availablePlans
                    .filter((p) => p.status === 'active' || p.id === currentPlanId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.pricingModel === 'fixed_monthly_quota'
                          ? ` — Fixed Monthly (${(p.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS / ${(p.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Email)`
                          : ' — Tiered Per-Patient'}
                      </option>
                    ))}
                </select>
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
                    onAssignPlan(nextId).finally(() => setSavingPlan(false));
                  }}
                  className="h-9 rounded-xl bg-[#172C83] px-4 text-xs font-bold text-white hover:bg-[#0F2066]"
                  data-testid="button-save-clinic-plan"
                >
                  {savingPlan && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Save Plan
                </Button>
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

      {/* Top-up Credits Ledger */}
      {quotaUsage && quotaUsage.topupCredits.length > 0 && (
        <div className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
              Credited Top-Up Balances ({quotaUsage.usageMonthLabel})
            </h4>
            <span className="rounded-full bg-[#EEF4FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
              {quotaUsage.topupCredits.length} credit{quotaUsage.topupCredits.length === 1 ? '' : 's'}
            </span>
          </div>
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
