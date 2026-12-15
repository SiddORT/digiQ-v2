import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Mail,
  MessageSquare,
  RotateCcw,
  TrendingDown,
  Users,
} from 'lucide-react';
import {
  calculateFixedMonthlyEstimate,
  calculateMonthlyEstimate,
  formatInr,
  formatUnitRateInr,
  isFixedMonthlyPlan,
  type FixedMonthlyCostEstimate,
  type MonthlyCostEstimate,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface PlanCostEstimateInputs {
  projectedPatients: number;
  projectedSms: number;
  projectedEmail: number;
}

export const DEFAULT_ESTIMATOR_INPUTS: PlanCostEstimateInputs = {
  projectedPatients: 300,
  projectedSms: 500,
  projectedEmail: 1500,
};

export interface PlanCardCostEstimate {
  kind: 'fixed_monthly_quota' | 'per_patient_tiered';
  totalMonthlyEstimate: number;
  hasUncoveredOverage: boolean;
  fixedEstimate?: FixedMonthlyCostEstimate;
  tieredEstimate?: MonthlyCostEstimate;
}

export function computePlanCardMonthlyEstimate(
  plan: SubscriptionPlan,
  inputs: PlanCostEstimateInputs,
): PlanCardCostEstimate {
  if (isFixedMonthlyPlan(plan)) {
    const divisor =
      plan.billingCycle === 'yearly' ? 12 : plan.billingCycle === 'quarterly' ? 3 : 1;
    const fixedMonthlyPrice = Math.round((plan.baseAmount / divisor) * 100) / 100;
    const fixedEstimate = calculateFixedMonthlyEstimate({
      fixedMonthlyPrice,
      monthlySmsQuota: plan.monthlySmsQuota ?? 0,
      monthlyEmailQuota: plan.monthlyEmailQuota ?? 0,
      projectedSms: inputs.projectedSms,
      projectedEmail: inputs.projectedEmail,
      smsTopupPerUnitPrice: plan.smsTopupPerUnitPrice,
      emailTopupPerUnitPrice: plan.emailTopupPerUnitPrice,
    });
    const hasUncoveredOverage =
      fixedEstimate.sms.uncoveredOverage > 0 || fixedEstimate.email.uncoveredOverage > 0;
    return {
      kind: 'fixed_monthly_quota',
      totalMonthlyEstimate: fixedEstimate.totalMonthlyEstimate,
      hasUncoveredOverage,
      fixedEstimate,
    };
  }

  const tieredEstimate = calculateMonthlyEstimate(
    plan.baseAmount,
    plan.billingCycle,
    plan.patientTiers ?? [],
    inputs.projectedPatients,
  );
  return {
    kind: 'per_patient_tiered',
    totalMonthlyEstimate: tieredEstimate.totalMonthlyEstimate,
    hasUncoveredOverage: false,
    tieredEstimate,
  };
}

function parseNonNegativeInt(raw: string): number {
  if (!raw.trim()) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, 10_000_000);
}

export interface ClinicPlanCostEstimatorBarProps {
  inputs: PlanCostEstimateInputs;
  onChange: (patch: Partial<PlanCostEstimateInputs>) => void;
  currentUsage?: {
    smsUsed: number;
    emailUsed: number;
    monthLabel: string;
  } | null;
  prefilledFromUsage: boolean;
  onUseCurrentUsage?: () => void;
}

export function ClinicPlanCostEstimatorBar({
  inputs,
  onChange,
  currentUsage,
  prefilledFromUsage,
  onUseCurrentUsage,
}: ClinicPlanCostEstimatorBarProps) {
  const matchesCurrentUsage =
    currentUsage != null &&
    inputs.projectedSms === currentUsage.smsUsed &&
    inputs.projectedEmail === currentUsage.emailUsed;

  return (
    <div
      data-testid="clinic-plan-cost-estimator"
      className="rounded-2xl border border-[#C7DAFA] bg-gradient-to-br from-[#F4F8FF] via-white to-[#F7FBFF] p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#172C83] text-white">
            <Calculator className="h-4 w-4" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-extrabold text-[#172B4D]">
                Monthly Cost Estimator
              </h3>
              {prefilledFromUsage && currentUsage && (
                <span
                  data-testid="estimator-prefilled-badge"
                  className="inline-flex items-center rounded-full bg-[#EEF4FF] px-2 py-0.5 text-[10px] font-bold text-[#172C83] ring-1 ring-[#C7DAFA]"
                >
                  Pre-filled from {currentUsage.monthLabel} usage
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[#5F6F86]">
              Enter your expected monthly volume to compare projected totals across Fixed Monthly
              and Per-Patient Tiered plans below.
            </p>
          </div>
        </div>

        {currentUsage && onUseCurrentUsage && !matchesCurrentUsage && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onUseCurrentUsage}
            data-testid="button-estimator-use-current-usage"
            className="h-8 rounded-lg border-[#C7DAFA] bg-white px-2.5 text-[11px] font-bold text-[#172C83] hover:bg-[#EEF4FF]"
          >
            <RotateCcw className="mr-1.5 h-3 w-3 text-[#087DE5]" />
            Use {currentUsage.monthLabel} usage
          </Button>
        )}
      </div>

      <div className="mt-3.5 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-[#DCE6F7] bg-white px-3 py-2.5">
          <label
            htmlFor="estimator-projected-patients"
            className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#4A5975]"
          >
            <Users className="h-3.5 w-3.5 text-[#315CEB]" />
            Projected Patients / mo
          </label>
          <Input
            id="estimator-projected-patients"
            type="number"
            min={0}
            step={50}
            value={inputs.projectedPatients}
            onChange={(e) =>
              onChange({ projectedPatients: parseNonNegativeInt(e.target.value) })
            }
            data-testid="input-estimator-patients"
            className="mt-1.5 h-8 rounded-lg border-[#DCE6F7] bg-[#FAFCFF] font-mono text-xs font-bold text-[#172B4D]"
          />
          <p className="mt-1 text-[10.5px] text-[#718096]">
            Used for Per-Patient Tiered plans
          </p>
        </div>

        <div className="rounded-xl border border-[#DCE6F7] bg-white px-3 py-2.5">
          <label
            htmlFor="estimator-projected-sms"
            className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#4A5975]"
          >
            <MessageSquare className="h-3.5 w-3.5 text-[#087DE5]" />
            Projected SMS / mo
          </label>
          <Input
            id="estimator-projected-sms"
            type="number"
            min={0}
            step={50}
            value={inputs.projectedSms}
            onChange={(e) => onChange({ projectedSms: parseNonNegativeInt(e.target.value) })}
            data-testid="input-estimator-sms"
            className="mt-1.5 h-8 rounded-lg border-[#DCE6F7] bg-[#FAFCFF] font-mono text-xs font-bold text-[#172B4D]"
          />
          <p className="mt-1 text-[10.5px] text-[#718096]">
            {currentUsage
              ? `${currentUsage.monthLabel}: ${currentUsage.smsUsed.toLocaleString('en-IN')} SMS used`
              : 'Used for Fixed Monthly plans'}
          </p>
        </div>

        <div className="rounded-xl border border-[#DCE6F7] bg-white px-3 py-2.5">
          <label
            htmlFor="estimator-projected-email"
            className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#4A5975]"
          >
            <Mail className="h-3.5 w-3.5 text-[#0B8E9B]" />
            Projected Email / mo
          </label>
          <Input
            id="estimator-projected-email"
            type="number"
            min={0}
            step={100}
            value={inputs.projectedEmail}
            onChange={(e) => onChange({ projectedEmail: parseNonNegativeInt(e.target.value) })}
            data-testid="input-estimator-email"
            className="mt-1.5 h-8 rounded-lg border-[#DCE6F7] bg-[#FAFCFF] font-mono text-xs font-bold text-[#172B4D]"
          />
          <p className="mt-1 text-[10.5px] text-[#718096]">
            {currentUsage
              ? `${currentUsage.monthLabel}: ${currentUsage.emailUsed.toLocaleString('en-IN')} Emails used`
              : 'Used for Fixed Monthly plans'}
          </p>
        </div>
      </div>
    </div>
  );
}

export interface PlanCardEstimateCalloutProps {
  plan: SubscriptionPlan;
  estimate: PlanCardCostEstimate;
  projectedPatients: number;
  isLowestEstimate: boolean;
}

export function PlanCardEstimateCallout({
  plan,
  estimate,
  projectedPatients,
  isLowestEstimate,
}: PlanCardEstimateCalloutProps) {
  const fixed = estimate.fixedEstimate;
  const tiered = estimate.tieredEstimate;

  return (
    <div
      data-testid={`plan-card-estimate-${plan.id}`}
      className={cn(
        'rounded-xl border px-3.5 py-2.5',
        isLowestEstimate
          ? 'border-emerald-300 bg-emerald-50/75'
          : 'border-[#C7DAFA] bg-[#EEF4FF]/65',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 text-[10.5px] font-extrabold uppercase tracking-wider text-[#172C83]">
          <Calculator className="h-3 w-3 text-[#087DE5]" />
          Est. Monthly Cost
        </span>
        {isLowestEstimate && (
          <span
            data-testid={`badge-lowest-estimate-${plan.id}`}
            className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-extrabold text-white"
          >
            <TrendingDown className="h-2.5 w-2.5" />
            Lowest Est.
          </span>
        )}
      </div>

      <div className="mt-1 flex items-baseline gap-1">
        <span
          data-testid={`plan-card-estimate-total-${plan.id}`}
          className="font-mono text-lg font-extrabold text-[#172B4D] tabular-nums"
        >
          {formatInr(estimate.totalMonthlyEstimate)}
        </span>
        <span className="text-[11px] font-semibold text-[#5F6F86]">/mo</span>
      </div>

      {fixed ? (
        <div className="mt-1 space-y-0.5 text-[11px] text-[#4A5975]">
          <div className="flex flex-wrap items-center gap-x-1.5">
            <span>Base {formatInr(fixed.fixedMonthlyPrice)}</span>
            {fixed.totalTopupCost > 0 && (
              <span className="font-semibold text-[#172C83]">
                + {formatInr(fixed.totalTopupCost)} est. overage
              </span>
            )}
          </div>

          {fixed.totalTopupCost === 0 && !estimate.hasUncoveredOverage ? (
            <div className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              Projected SMS &amp; Email fit within included quota
            </div>
          ) : (
            <div className="space-y-0.5 text-[10.5px]">
              {fixed.sms.remainingOverage > 0 && (
                <div className="text-[#5F6F86]">
                  {fixed.sms.perUnitRate !== null ? (
                    <>
                      SMS overage: {fixed.sms.remainingOverage.toLocaleString('en-IN')} ×{' '}
                      {formatUnitRateInr(fixed.sms.perUnitRate)} ={' '}
                      <span className="font-mono font-bold text-[#172B4D]">
                        {formatInr(fixed.sms.channelExtraCost)}
                      </span>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      +{fixed.sms.uncoveredOverage.toLocaleString('en-IN')} SMS over quota (top-up
                      pack needed)
                    </span>
                  )}
                </div>
              )}
              {fixed.email.remainingOverage > 0 && (
                <div className="text-[#5F6F86]">
                  {fixed.email.perUnitRate !== null ? (
                    <>
                      Email overage: {fixed.email.remainingOverage.toLocaleString('en-IN')} ×{' '}
                      {formatUnitRateInr(fixed.email.perUnitRate)} ={' '}
                      <span className="font-mono font-bold text-[#172B4D]">
                        {formatInr(fixed.email.channelExtraCost)}
                      </span>
                    </>
                  ) : (
                    <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      +{fixed.email.uncoveredOverage.toLocaleString('en-IN')} Emails over quota
                      (top-up pack needed)
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : tiered ? (
        <div className="mt-1 space-y-0.5 text-[11px] text-[#4A5975]">
          <div>
            Base {formatInr(tiered.monthlyBaseEquivalent)}/mo +{' '}
            <span className="font-semibold text-[#172C83]">
              {formatInr(tiered.variablePatientCost)}
            </span>{' '}
            for {projectedPatients.toLocaleString('en-IN')} patient
            {projectedPatients === 1 ? '' : 's'}
          </div>
          {(plan.patientTiers?.length ?? 0) === 0 && (
            <div className="text-[10.5px] text-[#718096]">
              Base rate only · custom volume pricing
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
