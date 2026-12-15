import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Calculator,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  FileText,
  Gauge,
  Gift,
  History,
  Info,
  Lock,
  Mail,
  MessageSquare,
  Package,
  PlusCircle,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Ticket,
} from 'lucide-react';
import type { ClinicMeResponse, ClinicStats } from '@/lib/clinic-api';
import { fetchPublicPlans } from '@/lib/enquiries-api';
import {
  billingCycleLabel,
  billingCycleShort,
  DEFAULT_FEATURE_CATALOG,
  formatInr,
  formatTierRange,
  formatUnitRateInr,
  pricingModelLabel,
  splitPlanFeatures,
  targetTypeLabel,
  type FeatureCatalogItem,
  type PlanBillingCycle,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import {
  ChannelMeterCard,
  QuotaAlertBanner,
  type ClinicQuotaUsageResponse,
  type TopupRequestChannelFilter,
  type TopupRequestStatusFilter,
  PlanUsageHistoryCard,
} from '@/components/quota-usage-card';
import {
  ClinicPlanCostEstimatorBar,
  computePlanCardMonthlyEstimate,
  DEFAULT_ESTIMATOR_INPUTS,
  PlanCardEstimateCallout,
  type PlanCardCostEstimate,
  type PlanCostEstimateInputs,
} from '@/components/plans/clinic-plan-cost-estimator';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { cn } from '@/lib/utils';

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

export interface PlanEnquiryContext {
  planId: string;
  planName: string;
  planCode: string | null;
  billingCycle: SubscriptionPlan['billingCycle'];
  isSwitch: boolean;
  currentPlanName?: string | null;
  currentPlanCode?: string | null;
}

export interface ClinicPlanTopupsViewProps {
  clinic: ClinicMeResponse['clinic'];
  stats?: ClinicStats | null;
  quotaUsage: ClinicQuotaUsageResponse | null | undefined;
  loading?: boolean;
  selectedMonth: string;
  onMonthChange: (month: string) => void;
  isBranchSession?: boolean;
  onRequestTopup?: (defaultChannel?: 'sms' | 'email', packId?: string | null) => void;
  onOpenDeliveryLogs: () => void;
  onViewSupportTickets: () => void;
  onEnquirePlan?: (context: PlanEnquiryContext) => void;
}

export function ClinicPlanTopupsView({
  clinic,
  stats,
  quotaUsage,
  loading = false,
  selectedMonth,
  onMonthChange,
  isBranchSession = false,
  onRequestTopup,
  onOpenDeliveryLogs,
  onViewSupportTickets,
  onEnquirePlan,
}: ClinicPlanTopupsViewProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Available public plans catalog
  const [publicPlans, setPublicPlans] = useState<SubscriptionPlan[]>([]);
  const [featureCatalog, setFeatureCatalog] =
    useState<FeatureCatalogItem[]>(DEFAULT_FEATURE_CATALOG);
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [plansReloadTick, setPlansReloadTick] = useState(0);
  const [selectedBillingCycle, setSelectedBillingCycle] = useState<'all' | PlanBillingCycle>('all');

  // Optional monthly cost estimator state (pre-seeded from current month usage when available)
  const [estimatorOpen, setEstimatorOpen] = useState(false);
  const [hasEditedEstimatorUsage, setHasEditedEstimatorUsage] = useState(false);
  const [estimatorPrefilledFromUsage, setEstimatorPrefilledFromUsage] = useState(() =>
    Boolean(quotaUsage && (quotaUsage.sms.used > 0 || quotaUsage.email.used > 0)),
  );
  const [estimatorInputs, setEstimatorInputs] = useState<PlanCostEstimateInputs>(() => {
    if (quotaUsage && (quotaUsage.sms.used > 0 || quotaUsage.email.used > 0)) {
      return {
        projectedPatients: DEFAULT_ESTIMATOR_INPUTS.projectedPatients,
        projectedSms: quotaUsage.sms.used,
        projectedEmail: quotaUsage.email.used,
      };
    }
    return { ...DEFAULT_ESTIMATOR_INPUTS };
  });

  useEffect(() => {
    if (!quotaUsage || hasEditedEstimatorUsage) return;
    if (quotaUsage.sms.used > 0 || quotaUsage.email.used > 0) {
      setEstimatorInputs((prev) => ({
        ...prev,
        projectedSms: quotaUsage.sms.used,
        projectedEmail: quotaUsage.email.used,
      }));
      setEstimatorPrefilledFromUsage(true);
    }
  }, [quotaUsage?.usageMonth, quotaUsage?.sms.used, quotaUsage?.email.used, hasEditedEstimatorUsage]);

  // Drawer top-up request history filters
  const [requestStatusFilter, setRequestStatusFilter] =
    useState<TopupRequestStatusFilter>('all');
  const [requestChannelFilter, setRequestChannelFilter] =
    useState<TopupRequestChannelFilter>('all');

  useEffect(() => {
    let cancelled = false;
    setLoadingPlans(true);
    setPlansError(null);
    fetchPublicPlans({ targetType: clinic.clinicType })
      .then((res) => {
        if (cancelled) return;
        setPublicPlans((res.items ?? []).filter((p) => p.pricingModel !== 'free_plan'));
        if (res.featureCatalog && res.featureCatalog.length > 0) {
          setFeatureCatalog(res.featureCatalog);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPlansError(
            err instanceof Error ? err.message : 'Unable to load available subscription plans.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPlans(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clinic.clinicType, plansReloadTick]);

  const featureLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of DEFAULT_FEATURE_CATALOG) {
      map.set(item.key, item.label);
    }
    for (const item of featureCatalog) {
      map.set(item.key, item.label);
    }
    return map;
  }, [featureCatalog]);

  const availableBillingCycles = useMemo(() => {
    const present = new Set<PlanBillingCycle>();
    for (const plan of publicPlans) {
      present.add(plan.billingCycle);
    }
    const order: PlanBillingCycle[] = ['monthly', 'quarterly', 'yearly'];
    return order.filter((cycle) => present.has(cycle));
  }, [publicPlans]);

  const effectiveBillingCycle: 'all' | PlanBillingCycle =
    selectedBillingCycle !== 'all' && !availableBillingCycles.includes(selectedBillingCycle)
      ? 'all'
      : selectedBillingCycle;

  const visiblePublicPlans = useMemo(() => {
    if (effectiveBillingCycle === 'all') return publicPlans;
    return publicPlans.filter((plan) => plan.billingCycle === effectiveBillingCycle);
  }, [publicPlans, effectiveBillingCycle]);

  const currentEstimatorUsage = useMemo(
    () =>
      quotaUsage
        ? {
            smsUsed: quotaUsage.sms.used,
            emailUsed: quotaUsage.email.used,
            monthLabel: quotaUsage.usageMonthLabel || selectedMonth,
          }
        : null,
    [quotaUsage, selectedMonth],
  );

  const handleEstimatorInputsChange = (patch: Partial<PlanCostEstimateInputs>) => {
    setEstimatorInputs((prev) => ({ ...prev, ...patch }));
    if (patch.projectedSms !== undefined || patch.projectedEmail !== undefined) {
      setHasEditedEstimatorUsage(true);
      setEstimatorPrefilledFromUsage(false);
    }
  };

  const handleUseCurrentUsageForEstimator = () => {
    if (!quotaUsage) return;
    setEstimatorInputs((prev) => ({
      ...prev,
      projectedSms: quotaUsage.sms.used,
      projectedEmail: quotaUsage.email.used,
    }));
    setHasEditedEstimatorUsage(false);
    setEstimatorPrefilledFromUsage(true);
  };

  const { planEstimatesById, lowestEstimatePlanId } = useMemo(() => {
    const map = new Map<string, PlanCardCostEstimate>();
    if (!estimatorOpen) {
      return { planEstimatesById: map, lowestEstimatePlanId: null as string | null };
    }
    let bestId: string | null = null;
    let bestTotal = Number.POSITIVE_INFINITY;
    for (const plan of visiblePublicPlans) {
      const estimate = computePlanCardMonthlyEstimate(plan, estimatorInputs);
      map.set(plan.id, estimate);
      if (!estimate.hasUncoveredOverage && estimate.totalMonthlyEstimate < bestTotal) {
        bestTotal = estimate.totalMonthlyEstimate;
        bestId = plan.id;
      }
    }
    return {
      planEstimatesById: map,
      lowestEstimatePlanId: visiblePublicPlans.length >= 2 ? bestId : null,
    };
  }, [estimatorOpen, visiblePublicPlans, estimatorInputs]);

  const currentPlan = quotaUsage?.plan ?? null;
  const planExpiry = quotaUsage?.planExpiry ?? clinic.planExpiry ?? null;
  const bookingLock = quotaUsage?.bookingLock ?? clinic.bookingLock ?? null;
  const trialInfo = clinic.trial ?? null;

  const allTopupCredits = quotaUsage?.topupCredits ?? [];
  const allTopupRequests = quotaUsage?.topupRequests ?? [];
  const hasActiveRequestFilter =
    requestStatusFilter !== 'all' || requestChannelFilter !== 'all';

  const filteredTopupRequests = useMemo(
    () =>
      allTopupRequests.filter((req) => {
        if (requestStatusFilter !== 'all' && req.status !== requestStatusFilter) {
          return false;
        }
        if (requestChannelFilter !== 'all' && req.channel !== requestChannelFilter) {
          return false;
        }
        return true;
      }),
    [allTopupRequests, requestStatusFilter, requestChannelFilter],
  );

  const drawerHistoryCount = allTopupCredits.length + allTopupRequests.length;
  const preferredTopupChannel: 'sms' | 'email' =
    quotaUsage?.activeAlerts.find((a) => a.severity === 'exceeded')?.channel ??
    quotaUsage?.activeAlerts[0]?.channel ??
    'sms';

  const showFreePlanDetailsInDrawer =
    Boolean(trialInfo?.isFreeTrial) || !currentPlan || trialInfo?.trialStatus === 'converted';

  return (
    <div className="space-y-6" data-testid="clinic-plan-topups-view">
      {/* =================================================================== */}
      {/* SECTION 1: CURRENT PLAN                                             */}
      {/* =================================================================== */}
      <section
        aria-label="Current Plan"
        data-testid="clinic-current-plan-section"
        className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-white/95 p-4 shadow-xs sm:p-5"
      >
        {/* Top bar: Current Plan summary + actions + month selector */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
              <Gauge className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-[#172B4D]">Current Plan</h2>
                {currentPlan ? (
                  <span
                    data-testid="current-plan-badge"
                    className="inline-flex items-center gap-1 rounded-full bg-[#EEF4FF] px-2.5 py-0.5 text-[11px] font-bold text-[#172C83] ring-1 ring-[#C7DAFA]"
                  >
                    <Sparkles className="h-3 w-3" />
                    {currentPlan.name}
                    {quotaUsage?.hasFixedMonthlyQuota ? ' · Fixed Monthly' : ' · Tiered'}
                  </span>
                ) : trialInfo?.isFreeTrial ? (
                  <span
                    data-testid="current-plan-badge"
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1',
                      trialInfo.isExpired
                        ? 'bg-rose-50 text-rose-700 ring-rose-200'
                        : trialInfo.isExpiringSoon
                          ? 'bg-amber-50 text-amber-800 ring-amber-200'
                          : 'bg-sky-50 text-sky-800 ring-sky-200',
                    )}
                  >
                    <Gift className="h-3 w-3" />
                    Free Trial
                    {trialInfo.isExpired ? ' · Expired' : ' · Active'}
                  </span>
                ) : (
                  <span
                    data-testid="current-plan-badge"
                    className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200"
                  >
                    Free Plan · No Paid Plan Assigned
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-[#5F6F86]">
                {currentPlan && quotaUsage?.hasFixedMonthlyQuota
                  ? `Live SMS & Email usage for ${quotaUsage.usageMonthLabel} tallied against included monthly quota plus credited top-ups.`
                  : currentPlan
                    ? `Active ${pricingModelLabel(currentPlan.pricingModel)} plan (${billingCycleLabel(currentPlan.billingCycle)}). Viewing ${quotaUsage?.usageMonthLabel || selectedMonth} messaging activity.`
                    : trialInfo?.isFreeTrial
                      ? `Exploring DigiQ on the ${trialInfo.trialDurationDays}-day Free Trial. Review available subscription plans below to upgrade anytime.`
                      : `Viewing ${quotaUsage?.usageMonthLabel || selectedMonth} messaging activity. Choose an available subscription plan below to unlock monthly allowances.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDrawerOpen(true)}
              data-testid="button-open-topups-drawer"
              className="h-9 rounded-xl border-[#C7DAFA] bg-[#F8FAFF] px-3 text-xs font-bold text-[#172C83] hover:bg-[#EEF4FF]"
            >
              <History className="mr-1.5 h-3.5 w-3.5 text-[#087DE5]" />
              Top-Ups &amp; Free Plan
              {drawerHistoryCount > 0 && (
                <span className="ml-1.5 rounded-full bg-[#172C83] px-1.5 py-0.2 font-mono text-[10px] font-extrabold text-white">
                  {drawerHistoryCount}
                </span>
              )}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenDeliveryLogs}
              data-testid="button-open-delivery-logs"
              className="h-9 rounded-xl border-[#DCE6F7] bg-white px-3 text-xs font-bold text-[#172B4D] hover:border-[#B6CBF2] hover:bg-[#F8FAFF] hover:text-[#172C83]"
            >
              <FileText className="mr-1.5 h-3.5 w-3.5 text-[#0B8E9B]" />
              Delivery Logs
              <ArrowRight className="ml-1 h-3 w-3 opacity-70" />
            </Button>

            {!isBranchSession && quotaUsage?.hasFixedMonthlyQuota && onRequestTopup && (
              <Button
                type="button"
                size="sm"
                onClick={() => onRequestTopup(preferredTopupChannel, null)}
                data-testid="button-card-request-topup"
                className="h-9 rounded-xl bg-[#087DE5] px-3.5 text-xs font-bold text-white hover:bg-[#0669C2]"
              >
                <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
                Request Top-Up
              </Button>
            )}

            <div className="flex items-center gap-1.5 pl-1">
              <label
                htmlFor="clinic-plan-quota-month"
                className="text-[11px] font-bold uppercase tracking-wider text-[#718096]"
              >
                Month
              </label>
              <Input
                id="clinic-plan-quota-month"
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  if (e.target.value) onMonthChange(e.target.value);
                }}
                className="h-9 w-38 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172B4D]"
                data-testid="input-quota-month"
              />
            </div>
          </div>
        </div>

        {/* Validity, Pricing & Lock Status Strip */}
        {currentPlan ? (
          <div
            data-testid="clinic-plan-expiry-strip"
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3',
              planExpiry?.isExpired
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : planExpiry?.isExpiringSoon
                  ? 'border-amber-300 bg-amber-50/90 text-amber-950'
                  : 'border-[#DCE6F7] bg-[#F8FAFF] text-[#172B4D]',
            )}
          >
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 shrink-0 text-[#172C83]" />
                <div>
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Plan Rate
                  </span>
                  <div className="font-mono font-extrabold text-[#172B4D]">
                    {formatInr(currentPlan.baseAmount)}
                    <span className="font-sans text-[11px] font-semibold text-[#5F6F86]">
                      {billingCycleShort(currentPlan.billingCycle)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Calendar
                  className={cn(
                    'h-4 w-4 shrink-0',
                    planExpiry?.isExpired
                      ? 'text-rose-600'
                      : planExpiry?.isExpiringSoon
                        ? 'text-amber-600'
                        : 'text-[#315CEB]',
                  )}
                />
                <div>
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Plan Start
                  </span>
                  <div className="font-bold text-[#172B4D]" data-testid="plan-start-date-display">
                    {planExpiry?.planStartDateDisplay ||
                      fmtShortDate(currentPlan.planStartedAt || currentPlan.assignedAt)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Clock
                  className={cn(
                    'h-4 w-4 shrink-0',
                    planExpiry?.isExpired
                      ? 'text-rose-600'
                      : planExpiry?.isExpiringSoon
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
                      planExpiry?.isExpired ? 'text-rose-700' : 'text-[#172B4D]',
                    )}
                    data-testid="plan-expiry-date-display"
                  >
                    {planExpiry?.planExpiryDateDisplay || fmtShortDate(currentPlan.planExpiresAt)}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {planExpiry?.isExpired ? (
                <span
                  data-testid="badge-plan-expiry-status"
                  className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-3 py-1 text-[11px] font-extrabold text-white"
                >
                  <Lock className="h-3 w-3" />
                  Plan Expired · Bookings Locked
                </span>
              ) : planExpiry?.daysRemaining != null ? (
                <span
                  data-testid="badge-plan-expiry-status"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-extrabold tabular-nums ring-1',
                    planExpiry.isExpiringSoon
                      ? 'bg-amber-100 text-amber-900 ring-amber-300'
                      : 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                  )}
                >
                  {planExpiry.daysRemaining} day
                  {planExpiry.daysRemaining === 1 ? '' : 's'} remaining
                </span>
              ) : null}

              {bookingLock?.bookingLocked && bookingLock.reason === 'quota_exhausted' && (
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
        ) : trialInfo?.isFreeTrial ? (
          <div
            data-testid="clinic-free-trial-strip"
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3',
              trialInfo.isExpired
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : trialInfo.isExpiringSoon
                  ? 'border-amber-300 bg-amber-50/90 text-amber-950'
                  : 'border-[#C7DAFA] bg-[#F3F7FF] text-[#172B4D]',
            )}
          >
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
              <div className="flex items-center gap-2">
                <Gift className="h-4 w-4 shrink-0 text-[#087DE5]" />
                <div>
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Trial Window
                  </span>
                  <div className="font-bold text-[#172B4D]">
                    {fmtShortDate(trialInfo.trialStartedAt)} →{' '}
                    {trialInfo.trialEndDateDisplay || fmtShortDate(trialInfo.trialEndsAt)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#315CEB]" />
                <div>
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Free Trial Limits
                  </span>
                  <div className="font-bold text-[#172B4D]">
                    Up to {trialInfo.maxBranches ?? 1} branch · Up to {trialInfo.maxDoctors ?? 1}{' '}
                    doctor
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {trialInfo.isExpired ? (
                <span
                  data-testid="badge-trial-expiry-status"
                  className="inline-flex items-center gap-1 rounded-full bg-rose-600 px-3 py-1 text-[11px] font-extrabold text-white"
                >
                  <Lock className="h-3 w-3" />
                  Free Trial Expired · Bookings Locked
                </span>
              ) : trialInfo.daysRemaining != null ? (
                <span
                  data-testid="badge-trial-expiry-status"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-extrabold tabular-nums ring-1',
                    trialInfo.isExpiringSoon
                      ? 'bg-amber-100 text-amber-900 ring-amber-300'
                      : 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                  )}
                >
                  {trialInfo.daysRemaining} day
                  {trialInfo.daysRemaining === 1 ? '' : 's'} remaining
                </span>
              ) : null}

              <button
                type="button"
                onClick={() => setDrawerOpen(true)}
                className="cursor-pointer text-xs font-bold text-[#087DE5] hover:text-[#172C83] hover:underline"
              >
                View free trial details
              </button>
            </div>
          </div>
        ) : null}

        {/* Branch-login read-only notice */}
        {isBranchSession && (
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
                Messaging quota, subscription plan changes, and top-ups are shared across your
                clinic group and managed from the{' '}
                <span className="font-bold text-[#172B4D]">main clinic login</span>. Sign in with
                the main clinic account to request SMS or Email top-ups.
              </p>
            </div>
          </div>
        )}

        {/* Inline Quota Alert Banner */}
        <QuotaAlertBanner
          quotaUsage={quotaUsage}
          isBranchSession={isBranchSession}
          onRequestTopup={!isBranchSession ? (ch) => onRequestTopup?.(ch, null) : undefined}
        />

        {/* SMS & Email Quota Meter Cards */}
        {loading || !quotaUsage ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="h-44 animate-pulse rounded-2xl border border-[#DCE6F7] bg-[#F8FAFF]" />
            <div className="h-44 animate-pulse rounded-2xl border border-[#DCE6F7] bg-[#F8FAFF]" />
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            <ChannelMeterCard metrics={quotaUsage.sms} />
            <ChannelMeterCard metrics={quotaUsage.email} />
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

        <PlanUsageHistoryCard quotaUsage={quotaUsage} />
      </section>

      {/* =================================================================== */}
      {/* SECTION 2: AVAILABLE PLANS                                          */}
      {/* =================================================================== */}
      <section
        aria-label="Available Plans"
        data-testid="clinic-available-plans-section"
        className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-white/95 p-4 shadow-xs sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EEF4FF] text-[#172C83]">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-extrabold text-[#172B4D]">Available Plans</h2>
                <span className="rounded-full bg-[#F3F7FF] px-2.5 py-0.5 text-[11px] font-bold text-[#4A5975] ring-1 ring-[#DCE6F7]">
                  {clinic.clinicType === 'group' ? 'Clinic Group' : 'Individual Clinic'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-[#5F6F86]">
                Compare active DigiQ subscription plans, included SMS &amp; Email quotas, clinic
                limits, and features.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!loadingPlans && !plansError && publicPlans.length > 0 && (
              <Button
                type="button"
                variant={estimatorOpen ? 'default' : 'outline'}
                size="sm"
                onClick={() => setEstimatorOpen((prev) => !prev)}
                aria-expanded={estimatorOpen}
                data-testid="button-toggle-cost-estimator"
                className={cn(
                  'h-8 rounded-xl px-3 text-xs font-bold',
                  estimatorOpen
                    ? 'bg-[#172C83] text-white hover:bg-[#102165]'
                    : 'border-[#C7DAFA] bg-[#F8FAFF] text-[#172C83] hover:bg-[#EEF4FF]',
                )}
              >
                <Calculator className="mr-1.5 h-3.5 w-3.5" />
                {estimatorOpen ? 'Hide Cost Estimator' : 'Compare Monthly Costs'}
              </Button>
            )}

            {!loadingPlans && !plansError && availableBillingCycles.length > 1 && (
              <div
                className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[#DCE6F7] bg-[#F6F9FF] p-1"
                role="group"
                aria-label="Filter plans by billing cycle"
                data-testid="clinic-plans-cycle-filter"
              >
                <button
                  type="button"
                  onClick={() => setSelectedBillingCycle('all')}
                  data-testid="clinic-plans-cycle-all"
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors',
                    effectiveBillingCycle === 'all'
                      ? 'bg-[#172C83] text-white shadow-xs'
                      : 'text-[#4A5975] hover:bg-white hover:text-[#172C83]',
                  )}
                >
                  All Cycles
                </button>
                {availableBillingCycles.map((cycle) => (
                  <button
                    key={cycle}
                    type="button"
                    onClick={() => setSelectedBillingCycle(cycle)}
                    data-testid={`clinic-plans-cycle-${cycle}`}
                    className={cn(
                      'rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors',
                      effectiveBillingCycle === cycle
                        ? 'bg-[#172C83] text-white shadow-xs'
                        : 'text-[#4A5975] hover:bg-white hover:text-[#172C83]',
                    )}
                  >
                    {billingCycleLabel(cycle)}
                  </button>
                ))}
              </div>
            )}

            {!loadingPlans && !plansError && visiblePublicPlans.length > 0 && (
              <span className="rounded-full bg-[#EEF4FF] px-2.5 py-1 font-mono text-[11px] font-bold text-[#172C83]">
                {visiblePublicPlans.length} active plan{visiblePublicPlans.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </div>

        {estimatorOpen && !loadingPlans && !plansError && publicPlans.length > 0 && (
          <ClinicPlanCostEstimatorBar
            inputs={estimatorInputs}
            onChange={handleEstimatorInputsChange}
            currentUsage={currentEstimatorUsage}
            prefilledFromUsage={estimatorPrefilledFromUsage}
            onUseCurrentUsage={handleUseCurrentUsageForEstimator}
          />
        )}

        {loadingPlans ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-72 animate-pulse rounded-2xl border border-[#DCE6F7] bg-[#F8FAFF]"
              />
            ))}
          </div>
        ) : plansError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800"
          >
            <span className="font-semibold">{plansError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPlansReloadTick((n) => n + 1)}
              className="h-8 rounded-lg border-rose-300 bg-white text-xs font-bold text-rose-700 hover:bg-rose-100"
            >
              <RotateCw className="mr-1.5 h-3.5 w-3.5" />
              Retry
            </Button>
          </div>
        ) : visiblePublicPlans.length === 0 ? (
          <div
            data-testid="available-plans-empty"
            className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-4 py-6 text-center text-xs text-[#5F6F86]"
          >
            {effectiveBillingCycle !== 'all'
              ? `No active ${billingCycleLabel(effectiveBillingCycle).toLowerCase()} plans are currently listed for your clinic type.`
              : 'No active public subscription plans are currently listed for your clinic type. Contact DigiQ Support for custom plan options.'}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {visiblePublicPlans.map((plan) => {
              const isCurrent = Boolean(currentPlan && currentPlan.id === plan.id);
              const isFixed = plan.pricingModel === 'fixed_monthly_quota';
              const { moduleKeys, communicationKeys } = splitPlanFeatures(
                plan.features ?? [],
                featureCatalog,
              );
              const allFeatureKeys = [...moduleKeys, ...communicationKeys];
              const sortedTiers = [...(plan.patientTiers ?? [])].sort(
                (a, b) => (a.tierOrder ?? a.minPatients) - (b.tierOrder ?? b.minPatients),
              );
              const planEstimate = estimatorOpen ? planEstimatesById.get(plan.id) ?? null : null;

              return (
                <div
                  key={plan.id}
                  data-testid={`available-plan-card-${plan.id}`}
                  data-current-plan={isCurrent ? 'true' : 'false'}
                  className={cn(
                    'flex flex-col justify-between rounded-2xl border p-4 transition-all',
                    isCurrent
                      ? 'border-[#087DE5] bg-gradient-to-b from-[#F4F8FF] to-white ring-2 ring-[#087DE5]/20 shadow-sm'
                      : 'border-[#DCE6F7] bg-white hover:border-[#B6CBF2] hover:shadow-xs',
                  )}
                >
                  <div className="space-y-3.5">
                    {/* Plan Header */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-[#F3F7FF] px-2 py-0.5 text-[10px] font-bold text-[#4A5975]">
                            {pricingModelLabel(plan.pricingModel)}
                          </span>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                            {targetTypeLabel(plan.targetType)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {isCurrent && (
                            <span
                              data-testid={`badge-current-plan-${plan.id}`}
                              className="inline-flex items-center gap-1 rounded-full bg-[#087DE5] px-2.5 py-0.5 text-[10px] font-extrabold text-white"
                            >
                              <Check className="h-3 w-3" />
                              Current Plan
                            </span>
                          )}
                          {!isCurrent && plan.isRecommended && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                              <Sparkles className="h-3 w-3" />
                              Recommended
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <h3 className="text-sm font-extrabold text-[#172B4D]">{plan.name}</h3>
                        {plan.planCode && (
                          <span className="font-mono text-[10.5px] font-semibold text-[#718096]">
                            {plan.planCode}
                          </span>
                        )}
                      </div>

                      {plan.description && (
                        <p className="mt-1 line-clamp-2 text-xs text-[#5F6F86]">
                          {plan.description}
                        </p>
                      )}
                    </div>

                    {/* Pricing */}
                    <div className="rounded-xl border border-[#E6ECF7] bg-[#FAFCFF] px-3.5 py-3">
                      <div className="flex items-baseline gap-1">
                        <span className="font-mono text-2xl font-extrabold text-[#172C83] tabular-nums">
                          {formatInr(plan.baseAmount)}
                        </span>
                        <span className="text-xs font-bold text-[#5F6F86]">
                          {billingCycleShort(plan.billingCycle)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium text-[#5F6F86]">
                        <span>Billed {billingCycleLabel(plan.billingCycle)}</span>
                        {plan.setupFee != null && plan.setupFee > 0 && (
                          <span>· Setup {formatInr(plan.setupFee)}</span>
                        )}
                        {plan.trialDays != null && plan.trialDays > 0 && (
                          <span>· {plan.trialDays}-day trial</span>
                        )}
                      </div>
                    </div>

                    {/* Estimated Monthly Total (when estimator is active) */}
                    {planEstimate && (
                      <PlanCardEstimateCallout
                        plan={plan}
                        estimate={planEstimate}
                        projectedPatients={estimatorInputs.projectedPatients}
                        isLowestEstimate={lowestEstimatePlanId === plan.id}
                      />
                    )}

                    {/* Included Quotas OR Patient Tiers */}
                    {isFixed ? (
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-xl border border-[#E5EEFB] bg-white px-3 py-2">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#5F6F86]">
                            <MessageSquare className="h-3 w-3 text-[#087DE5]" />
                            SMS / mo
                          </div>
                          <div className="mt-0.5 font-mono text-sm font-extrabold text-[#172B4D] tabular-nums">
                            {(plan.monthlySmsQuota ?? 0).toLocaleString('en-IN')}
                          </div>
                          {plan.smsTopupPerUnitPrice != null && (
                            <div className="mt-0.5 font-mono text-[10px] text-[#718096]">
                              +{formatUnitRateInr(plan.smsTopupPerUnitPrice)}/sms
                            </div>
                          )}
                        </div>
                        <div className="rounded-xl border border-[#E5EEFB] bg-white px-3 py-2">
                          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#5F6F86]">
                            <Mail className="h-3 w-3 text-[#0B8E9B]" />
                            Email / mo
                          </div>
                          <div className="mt-0.5 font-mono text-sm font-extrabold text-[#172B4D] tabular-nums">
                            {(plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')}
                          </div>
                          {plan.emailTopupPerUnitPrice != null && (
                            <div className="mt-0.5 font-mono text-[10px] text-[#718096]">
                              +{formatUnitRateInr(plan.emailTopupPerUnitPrice)}/email
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-[#E5EEFB] bg-white px-3 py-2.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#5F6F86]">
                          Per-Patient Tiers
                        </div>
                        {sortedTiers.length > 0 ? (
                          <div className="mt-1.5 space-y-1">
                            {sortedTiers.slice(0, 4).map((tier, idx) => (
                              <div
                                key={tier.id ?? idx}
                                className="flex items-center justify-between text-[11.5px]"
                              >
                                <span className="font-medium text-[#4A5975]">
                                  {formatTierRange(tier)} patients
                                </span>
                                <span className="font-mono font-bold text-[#172C83]">
                                  {formatInr(tier.pricePerPatient)}/pt
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-1 text-[11px] text-[#718096]">
                            Contact DigiQ Support for custom volume pricing.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Clinic & Doctor Limits */}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#4A5975]">
                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F8FAFF] px-2.5 py-1 ring-1 ring-[#E5EEFB]">
                        <Building2 className="h-3 w-3 text-[#315CEB]" />
                        {plan.maxClinics != null
                          ? `Up to ${plan.maxClinics} clinic${plan.maxClinics === 1 ? '' : 's'}`
                          : 'Unlimited clinics'}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F8FAFF] px-2.5 py-1 ring-1 ring-[#E5EEFB]">
                        <Stethoscope className="h-3 w-3 text-[#0B8E9B]" />
                        {plan.maxDoctors != null
                          ? `Up to ${plan.maxDoctors} doctor${plan.maxDoctors === 1 ? '' : 's'}`
                          : 'Unlimited doctors'}
                      </span>
                    </div>

                    {/* Features & Highlights */}
                    {(allFeatureKeys.length > 0 || (plan.customHighlights?.length ?? 0) > 0) && (
                      <ul className="space-y-1.5 border-t border-[#EEF4FF] pt-3 text-xs text-[#4A5975]">
                        {allFeatureKeys.slice(0, 6).map((key) => (
                          <li key={key} className="flex items-start gap-2">
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            <span>{featureLabelMap.get(key) ?? key}</span>
                          </li>
                        ))}
                        {(plan.customHighlights ?? []).slice(0, 3).map((hl, idx) => (
                          <li key={`hl-${idx}`} className="flex items-start gap-2">
                            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#087DE5]" />
                            <span>{hl}</span>
                          </li>
                        ))}
                        {allFeatureKeys.length > 6 && (
                          <li className="pl-5 text-[11px] font-semibold text-[#718096]">
                            +{allFeatureKeys.length - 6} more included feature
                            {allFeatureKeys.length - 6 === 1 ? '' : 's'}
                          </li>
                        )}
                      </ul>
                    )}
                  </div>

                  {/* Plan Card Footer Action */}
                  <div className="mt-4 border-t border-[#EEF4FF] pt-3">
                    {isCurrent ? (
                      <div className="flex items-center justify-center gap-1.5 rounded-xl bg-[#EEF4FF] px-3 py-2 text-xs font-extrabold text-[#172C83]">
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#087DE5]" />
                        Active on Your Clinic
                      </div>
                    ) : isBranchSession ? (
                      <div className="flex items-center justify-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-[11px] font-semibold text-slate-600">
                        <Info className="h-3.5 w-3.5" />
                        Plan changes managed by main clinic
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          if (onEnquirePlan) {
                            onEnquirePlan({
                              planId: plan.id,
                              planName: plan.name,
                              planCode: plan.planCode ?? null,
                              billingCycle: plan.billingCycle,
                              isSwitch: Boolean(currentPlan),
                              currentPlanName: currentPlan?.name ?? null,
                              currentPlanCode: currentPlan?.planCode ?? null,
                            });
                          } else {
                            onViewSupportTickets();
                          }
                        }}
                        data-testid={`button-enquire-plan-${plan.id}`}
                        className="h-9 w-full rounded-xl border-[#C7DAFA] bg-white text-xs font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                      >
                        {currentPlan ? 'Request Plan Switch via Support' : 'Enquire via Support'}
                        <ExternalLink className="ml-1.5 h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* SECTION 3: AVAILABLE TOP-UPS                                        */}
      {/* =================================================================== */}
      <section
        aria-label="Available Top-Ups"
        data-testid="quota-topup-packs-section"
        className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-white/95 p-4 shadow-xs sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EEF4FF] text-[#172C83]">
              <Package className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-[#172B4D]">Available Top-Ups</h2>
              <p className="mt-0.5 text-xs text-[#5F6F86]">
                Preset SMS &amp; Email top-up packs and custom per-message rates for your active
                plan.
              </p>
            </div>
          </div>
          {quotaUsage?.hasFixedMonthlyQuota && currentPlan && (
            <span className="rounded-full bg-[#EEF4FF] px-2.5 py-1 text-[11px] font-bold text-[#172C83]">
              {currentPlan.name}
            </span>
          )}
        </div>

        {quotaUsage?.hasFixedMonthlyQuota && currentPlan ? (
          <div className="grid gap-4 md:grid-cols-2">
            {(['sms', 'email'] as const).map((ch) => {
              const isSms = ch === 'sms';
              const ChIcon = isSms ? MessageSquare : Mail;
              const chLabel = isSms ? 'SMS' : 'Email';
              const packs = (currentPlan.topupPacks ?? []).filter((p) => p.channel === ch);
              const unitRate = isSms
                ? currentPlan.smsTopupPerUnitPrice
                : currentPlan.emailTopupPerUnitPrice;

              return (
                <div
                  key={ch}
                  data-testid={`quota-packs-${ch}`}
                  className="flex flex-col justify-between rounded-xl border border-[#E5EEFB] bg-[#FAFCFF] p-4"
                >
                  <div>
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#172B4D]">
                        <ChIcon className="h-4 w-4 text-[#087DE5]" />
                        {chLabel} Top-Up Packs
                      </span>
                      {unitRate != null && (
                        <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[10.5px] font-bold text-[#4A5975] ring-1 ring-[#DCE6F7]">
                          {fmtINR(unitRate, 4)} / {chLabel.toLowerCase()}
                        </span>
                      )}
                    </div>

                    {packs.length > 0 ? (
                      <div className="space-y-2">
                        {packs.map((pack) => (
                          <div
                            key={pack.id}
                            className="flex items-center justify-between gap-2 rounded-xl border border-[#E5EEFB] bg-white px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-[#172B4D]">
                                {pack.label ||
                                  `${pack.quantity.toLocaleString('en-IN')} ${chLabel} Pack`}
                              </div>
                              <div className="text-[11px] text-[#718096]">
                                +{pack.quantity.toLocaleString('en-IN')} {chLabel} messages
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2.5">
                              <div className="font-mono text-xs font-extrabold text-[#172C83]">
                                {fmtINR(pack.price)}
                              </div>
                              {!isBranchSession && onRequestTopup && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => onRequestTopup(ch, pack.id)}
                                  data-testid={`button-request-pack-${pack.id}`}
                                  className="h-7 rounded-lg border-[#B6CBF2] bg-white px-2.5 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                                >
                                  Request
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-xl border border-dashed border-[#DCE6F7] bg-white px-3.5 py-3 text-[11.5px] text-[#718096]">
                        No preset {chLabel} packs configured for this plan. Custom quantities can be
                        requested{unitRate != null ? ` at ${fmtINR(unitRate, 4)}/msg` : ''}.
                      </p>
                    )}
                  </div>

                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5EEFB] pt-3 text-[11px]">
                    <span className="font-medium text-[#5F6F86]">
                      {unitRate != null
                        ? `Custom quantity rate: ${fmtINR(unitRate, 4)}/msg`
                        : 'Custom quantities supported via DigiQ Support'}
                    </span>
                    {!isBranchSession && onRequestTopup ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onRequestTopup(ch, null)}
                        data-testid={`button-packs-request-topup-${ch}`}
                        className="h-7 rounded-lg border-[#B6CBF2] bg-white px-2.5 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                      >
                        Request {chLabel} Top-Up
                      </Button>
                    ) : isBranchSession ? (
                      <span className="text-[11px] font-semibold text-[#718096]">
                        Main clinic login required
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            data-testid="quota-non-fixed-plan-notice"
            className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#DCE6F7] bg-[#F8FAFF] px-4 py-3.5 text-xs text-[#4A5975]"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
            <div>
              {currentPlan ? (
                <>
                  Your clinic is currently on the{' '}
                  <span className="font-bold text-[#172B4D]">{currentPlan.name}</span> (Tiered
                  Per-Patient) plan. Monthly SMS &amp; Email top-up packs apply only to Fixed
                  Monthly quota plans.
                </>
              ) : (
                <>
                  No Fixed Monthly quota plan is currently assigned to this clinic. SMS &amp; Email
                  top-up packs and per-unit rates become available once a Fixed Monthly plan is
                  active.
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* RIGHT-SIDE DRAWER: TOP-UPS DONE & FREE PLAN DETAILS                 */}
      {/* =================================================================== */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent
          side="right"
          data-testid="clinic-topups-drawer"
          className="flex w-full flex-col gap-0 overflow-hidden border-l border-[#DCE6F7] bg-[#F8FAFF] p-0 sm:max-w-xl"
        >
          <SheetHeader className="border-b border-[#DCE6F7] bg-white px-5 py-4 pr-12 text-left">
            <div className="flex items-center gap-2.5">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
                <History className="h-4.5 w-4.5" />
              </div>
              <div>
                <SheetTitle className="text-base font-extrabold text-[#172B4D]">
                  Top-Ups &amp; Free Plan Details
                </SheetTitle>
                <SheetDescription className="text-xs text-[#5F6F86]">
                  {clinic.clinicName} · {quotaUsage?.usageMonthLabel || selectedMonth}
                </SheetDescription>
              </div>
            </div>
          </SheetHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {/* Free Plan / Free Trial Details Card */}
            {showFreePlanDetailsInDrawer && (
              <div
                data-testid="drawer-free-plan-section"
                className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Gift className="h-4 w-4 text-[#087DE5]" />
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
                      {trialInfo?.isFreeTrial ? 'Free Trial Details' : 'Free Plan Status'}
                    </h3>
                  </div>
                  {trialInfo?.isFreeTrial ? (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-bold ring-1',
                        trialInfo.isExpired
                          ? 'bg-rose-50 text-rose-700 ring-rose-200'
                          : trialInfo.isExpiringSoon
                            ? 'bg-amber-50 text-amber-800 ring-amber-200'
                            : 'bg-emerald-50 text-emerald-700 ring-emerald-200',
                      )}
                    >
                      {trialInfo.isExpired
                        ? 'Expired'
                        : trialInfo.daysRemaining != null
                          ? `${trialInfo.daysRemaining} day${trialInfo.daysRemaining === 1 ? '' : 's'} left`
                          : 'Active'}
                    </span>
                  ) : trialInfo?.trialStatus === 'converted' && currentPlan ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10.5px] font-bold text-emerald-700 ring-1 ring-emerald-200">
                      <CheckCircle2 className="h-3 w-3" />
                      Upgraded
                    </span>
                  ) : (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10.5px] font-bold text-slate-600 ring-1 ring-slate-200">
                      Free Plan
                    </span>
                  )}
                </div>

                {trialInfo?.isFreeTrial ? (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Trial Started
                        </div>
                        <div className="mt-0.5 font-bold text-[#172B4D]">
                          {fmtShortDate(trialInfo.trialStartedAt)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Trial Ends
                        </div>
                        <div
                          className={cn(
                            'mt-0.5 font-bold',
                            trialInfo.isExpired ? 'text-rose-700' : 'text-[#172B4D]',
                          )}
                        >
                          {trialInfo.trialEndDateDisplay || fmtShortDate(trialInfo.trialEndsAt)}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Branch Limit
                        </div>
                        <div className="mt-0.5 font-mono font-bold text-[#172B4D]">
                          {stats ? `${stats.branchCount} / ` : ''}
                          {trialInfo.maxBranches ?? 1} max
                        </div>
                      </div>
                      <div className="rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Doctor Limit
                        </div>
                        <div className="mt-0.5 font-mono font-bold text-[#172B4D]">
                          {stats ? `${stats.doctorCount} / ` : ''}
                          {trialInfo.maxDoctors ?? 1} max
                        </div>
                      </div>
                    </div>

                    {trialInfo.limitMessage && (
                      <p className="rounded-xl border border-[#E5EEFB] bg-[#F8FAFF] px-3 py-2 text-[11.5px] text-[#4A5975]">
                        {trialInfo.limitMessage}
                      </p>
                    )}

                    {trialInfo.isExpired && trialInfo.bookingLockedMessage && (
                      <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
                        {trialInfo.bookingLockedMessage}
                      </p>
                    )}
                  </div>
                ) : trialInfo?.trialStatus === 'converted' && currentPlan ? (
                  <p className="text-xs text-[#5F6F86]">
                    Your clinic completed its Free Trial and is now enrolled on the{' '}
                    <span className="font-bold text-[#172B4D]">{currentPlan.name}</span> plan.
                  </p>
                ) : (
                  <p className="text-xs text-[#5F6F86]">
                    No paid subscription plan is currently assigned to your clinic. Browse the
                    Available Plans section on the main screen or reach out via Support Tickets to
                    activate a plan.
                  </p>
                )}
              </div>
            )}

            {/* Credited Top-Up Balances */}
            <div
              data-testid="quota-topup-credits-section"
              className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
                  Credited Top-Up Balances ({quotaUsage?.usageMonthLabel || selectedMonth})
                </h3>
                <span className="rounded-full bg-[#EEF4FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]">
                  {allTopupCredits.length} credit{allTopupCredits.length === 1 ? '' : 's'}
                </span>
              </div>

              {allTopupCredits.length === 0 ? (
                <div
                  data-testid="quota-topup-credits-empty"
                  className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-4 text-center text-xs text-[#718096]"
                >
                  No top-up credits have been added for{' '}
                  {quotaUsage?.usageMonthLabel || selectedMonth}.
                </div>
              ) : (
                <div className="divide-y divide-[#EEF4FF]">
                  {allTopupCredits.map((credit) => (
                    <div
                      key={credit.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <span
                          className={cn(
                            'mt-0.5 inline-flex items-center rounded-lg px-2 py-0.5 text-[10.5px] font-extrabold uppercase',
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

            {/* Filterable Top-Up Request History */}
            <div
              data-testid="quota-topup-requests-section"
              className="rounded-2xl border border-[#DCE6F7] bg-white p-4 shadow-xs"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Ticket className="h-4 w-4 text-[#087DE5]" />
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
                    Top-Up Request History
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    data-testid="quota-topup-requests-count"
                    className="rounded-full bg-[#EEF4FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#172C83]"
                  >
                    {hasActiveRequestFilter
                      ? `${filteredTopupRequests.length} of ${allTopupRequests.length}`
                      : `${allTopupRequests.length} request${allTopupRequests.length === 1 ? '' : 's'}`}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setDrawerOpen(false);
                      onViewSupportTickets();
                    }}
                    data-testid="button-topup-requests-open-support"
                    className="h-7 rounded-lg px-2 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
                  >
                    Open Support
                    <ExternalLink className="ml-1 h-3 w-3" />
                  </Button>
                </div>
              </div>

              <div
                data-testid="quota-topup-requests-filters"
                className="mb-3 space-y-2 rounded-xl border border-[#EEF4FF] bg-[#FAFCFF] px-3 py-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="Filter top-up requests by status"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#5F6F86]">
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

                <div
                  role="group"
                  aria-label="Filter top-up requests by channel"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#5F6F86]">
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

              {allTopupRequests.length === 0 ? (
                <div
                  data-testid="quota-topup-requests-empty"
                  className="rounded-xl border border-dashed border-[#DCE6F7] bg-[#FAFCFF] px-3.5 py-4 text-center text-xs text-[#718096]"
                >
                  No top-up requests have been submitted yet.
                  {isBranchSession
                    ? ' Requests submitted from the main clinic login will appear here.'
                    : quotaUsage?.hasFixedMonthlyQuota
                      ? ' Use Request Top-Up whenever you need extra SMS or Email messages.'
                      : ''}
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
                        className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-xs"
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
                              <button
                                type="button"
                                onClick={() => {
                                  setDrawerOpen(false);
                                  onViewSupportTickets();
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 font-mono font-bold text-[#172C83] hover:underline"
                              >
                                <Ticket className="h-3 w-3" />
                                {req.ticketNumber}
                              </button>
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
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
