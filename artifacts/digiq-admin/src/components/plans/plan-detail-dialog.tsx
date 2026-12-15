import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Stethoscope,
  Calculator,
  CheckCircle2,
  Sparkles,
  CalendarClock,
  Pencil,
  Copy,
  Layers,
  Mail,
  MessageCircle,
  MessageSquare,
  Radio,
  XCircle,
  Gift,
  ShieldCheck,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusPill } from '@/components/kit';
import {
  billingCycleLabel,
  billingCycleShort,
  calculateFixedMonthlyEstimate,
  calculateMonthlyEstimate,
  formatInr,
  formatTierRange,
  formatTopupPackSummary,
  formatUnitRateInr,
  isFixedMonthlyPlan,
  isFreePlan,
  pricingModelLabel,
  splitCatalogByCategory,
  splitPlanFeatures,
  targetTypeLabel,
  type FeatureCatalogItem,
  type SubscriptionPlan,
} from '@/lib/plans-api';
import { fmtDateTime } from '@/lib/auth';

const VOLUME_PRESETS = [100, 300, 750, 1500, 3000];

export function PlanDetailDialog({
  plan,
  open,
  onOpenChange,
  featureCatalog,
  onEdit,
  onDuplicate,
}: {
  plan: SubscriptionPlan | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  featureCatalog: FeatureCatalogItem[];
  onEdit: (plan: SubscriptionPlan) => void;
  onDuplicate: (plan: SubscriptionPlan) => void;
}) {
  const [patientVolume, setPatientVolume] = useState(300);
  const [projectedSms, setProjectedSms] = useState(800);
  const [projectedEmail, setProjectedEmail] = useState(3000);
  const [selectedPackCounts, setSelectedPackCounts] = useState<Record<number, number>>({});

  useEffect(() => {
    if (open && plan) {
      setPatientVolume(300);
      setProjectedSms((plan.monthlySmsQuota ?? 500) + 250);
      setProjectedEmail((plan.monthlyEmailQuota ?? 2000) + 1000);
      setSelectedPackCounts({});
    }
  }, [open, plan?.id, plan?.monthlySmsQuota, plan?.monthlyEmailQuota]);

  const featureMap = useMemo(
    () => new Map(featureCatalog.map((f) => [f.key, f])),
    [featureCatalog],
  );
  const { modules: moduleCatalog, communicationChannels: communicationCatalog } = useMemo(
    () => splitCatalogByCategory(featureCatalog),
    [featureCatalog],
  );
  const { moduleKeys, communicationKeys } = useMemo(
    () => (plan ? splitPlanFeatures(plan.features, featureCatalog) : { moduleKeys: [], communicationKeys: [] }),
    [plan, featureCatalog],
  );
  const activeModuleSet = useMemo(() => new Set(moduleKeys), [moduleKeys]);
  const activeCommSet = useMemo(() => new Set(communicationKeys), [communicationKeys]);

  const freePlan = isFreePlan(plan);
  const fixedMonthly = isFixedMonthlyPlan(plan);

  const estimate = useMemo(() => {
    if (!plan || fixedMonthly || freePlan) return null;
    return calculateMonthlyEstimate(
      plan.baseAmount,
      plan.billingCycle,
      plan.patientTiers,
      patientVolume,
    );
  }, [plan, fixedMonthly, freePlan, patientVolume]);

  const fixedEstimate = useMemo(() => {
    if (!plan || !fixedMonthly) return null;
    return calculateFixedMonthlyEstimate({
      fixedMonthlyPrice: plan.baseAmount,
      monthlySmsQuota: plan.monthlySmsQuota ?? 0,
      monthlyEmailQuota: plan.monthlyEmailQuota ?? 0,
      projectedSms,
      projectedEmail,
      smsTopupPerUnitPrice: plan.smsTopupPerUnitPrice,
      emailTopupPerUnitPrice: plan.emailTopupPerUnitPrice,
      topupPacks: plan.topupPacks ?? [],
      selectedPackCounts,
    });
  }, [plan, fixedMonthly, projectedSms, projectedEmail, selectedPackCounts]);

  if (!plan) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(90vh,calc(100dvh-2rem))] max-w-3xl flex-col gap-0 overflow-hidden rounded-2xl border-[#DCE6F7] p-0 sm:rounded-2xl sm:p-0">
        <DialogHeader className="shrink-0 border-b border-[#E6ECF7] bg-gradient-to-r from-[#F4F8FF] via-white to-[#F2FBFC] py-5 pl-6 pr-12 text-left">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="mb-1.5 flex flex-wrap items-center gap-2">
                {plan.isRecommended && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-800">
                    <Sparkles className="h-3 w-3" />
                    Recommended
                  </span>
                )}
                <StatusPill tone={plan.status === 'active' ? 'active' : 'expired'}>
                  {plan.status}
                </StatusPill>
                <StatusPill tone={plan.targetType === 'group' ? 'navy' : plan.targetType === 'both' ? 'info' : 'teal'} dot={false}>
                  {targetTypeLabel(plan.targetType)}
                </StatusPill>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    freePlan
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-300/70'
                      : fixedMonthly
                        ? 'bg-[#E8FAFC] text-[#0A7D8C] ring-1 ring-[#0B8E9B]/25'
                        : 'bg-[#EEF4FC] text-[#172C83] ring-1 ring-[#315CEB]/20'
                  }`}
                >
                  {freePlan && <Gift className="h-3 w-3" />}
                  {pricingModelLabel(plan.pricingModel)}
                </span>
                {plan.planCode && (
                  <span className="rounded-md bg-[#EEF4FC] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#172C83]">
                    {plan.planCode}
                  </span>
                )}
              </div>
              <DialogTitle className="text-xl font-extrabold text-[#172B4D]">
                {plan.name}
              </DialogTitle>
              {plan.description && (
                <DialogDescription className="mt-1 text-xs text-[#5A6B89]">
                  {plan.description}
                </DialogDescription>
              )}
            </div>

            <div
              className={`rounded-2xl border bg-white px-4 py-3 text-right shadow-sm ${
                freePlan ? 'border-emerald-200' : 'border-[#DCE6F7]'
              }`}
            >
              <div
                className={`font-mono text-2xl font-extrabold ${
                  freePlan ? 'text-emerald-700' : 'text-[#172C83]'
                }`}
              >
                {formatInr(plan.baseAmount)}
                <span className="text-xs font-semibold text-[#718096]">
                  {freePlan
                    ? ` / ${plan.trialDays ?? 30} days`
                    : billingCycleShort(plan.billingCycle)}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[#718096]">
                {freePlan
                  ? 'Built-in Free Trial · Auto-assigned on signup'
                  : `${billingCycleLabel(plan.billingCycle)} billing${plan.trialDays ? ` · ${plan.trialDays}-day trial` : ''}`}
              </div>
              {!freePlan && plan.setupFee !== null && plan.setupFee > 0 && (
                <div className="mt-0.5 text-[11px] font-medium text-[#455E87]">
                  + {formatInr(plan.setupFee)} setup fee
                </div>
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Capacity strip */}
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#718096]">
                <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
                Clinics / Branches
              </div>
              <div className="mt-1 font-mono text-base font-bold text-[#172B4D]">
                {plan.maxClinics === null ? 'Unlimited' : `${plan.maxClinics} clinic${plan.maxClinics > 1 ? 's' : ''}`}
              </div>
            </div>
            <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#718096]">
                <Stethoscope className="h-3.5 w-3.5 text-[#0B8E9B]" />
                Doctor Capacity
              </div>
              <div className="mt-1 font-mono text-base font-bold text-[#172B4D]">
                {plan.maxDoctors === null ? 'Unlimited' : `Up to ${plan.maxDoctors}`}
              </div>
            </div>
            <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#718096]">
                <CalendarClock className="h-3.5 w-3.5 text-[#172C83]" />
                Last Updated
              </div>
              <div className="mt-1 text-xs font-semibold text-[#172B4D]">
                {fmtDateTime(plan.updatedAt)}
              </div>
            </div>
          </div>

          {/* Free Trial Rules OR Interactive Monthly Cost Estimator */}
          {freePlan ? (
            <div
              className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/70 to-white p-4"
              data-testid="plan-detail-free-trial-rules"
            >
              <div className="mb-2.5 flex items-center gap-2 text-sm font-bold text-emerald-900">
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
                Built-in 30-Day Free Trial Rules
              </div>
              <ul className="space-y-1.5 text-xs text-[#2E4268]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span>
                    Automatically granted at <strong className="font-mono">₹0</strong> to every newly registered clinic upon signup.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  <span>
                    Limited to{' '}
                    <strong>
                      {plan.maxClinics ?? 1} clinic/branch
                    </strong>{' '}
                    and{' '}
                    <strong>
                      {plan.maxDoctors ?? 1} doctor
                    </strong>{' '}
                    during the {plan.trialDays ?? 30}-day trial window.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>
                    Patient slot booking automatically locks after{' '}
                    <strong>{plan.trialDays ?? 30} days</strong> until the clinic is upgraded to a paid subscription plan.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <span>
                    Cannot be manually assigned as a paid subscription — use <strong>Enable Plan for Clinic</strong> to enroll a clinic in a paid plan.
                  </span>
                </li>
              </ul>
            </div>
          ) : fixedMonthly && fixedEstimate ? (
            <div
              className="rounded-2xl border border-[#BFEAEF] bg-gradient-to-br from-[#F0FBFD] to-white p-4"
              data-testid="plan-detail-fixed-estimator"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#172C83]">
                  <Calculator className="h-4 w-4 text-[#0B8E9B]" />
                  Interactive Monthly Cost &amp; Top-Up Estimator
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setProjectedSms(plan.monthlySmsQuota ?? 0);
                      setProjectedEmail(plan.monthlyEmailQuota ?? 0);
                      setSelectedPackCounts({});
                    }}
                    className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#455E87] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]"
                  >
                    Within Quota
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProjectedSms((plan.monthlySmsQuota ?? 0) + 500);
                      setProjectedEmail((plan.monthlyEmailQuota ?? 0) + 2000);
                    }}
                    className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#455E87] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]"
                  >
                    +500 SMS / +2K Email
                  </button>
                </div>
              </div>

              <div className="mb-3 grid gap-3 sm:grid-cols-2">
                <label className="flex items-center justify-between gap-2 rounded-xl border border-[#DCE6F7] bg-white px-3 py-2 text-xs">
                  <span className="font-semibold text-[#455E87]">Projected SMS / month</span>
                  <Input
                    type="number"
                    min="0"
                    value={projectedSms}
                    onChange={(e) =>
                      setProjectedSms(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                    }
                    className="h-7 w-24 rounded-lg bg-[#F8FAFE] px-2 font-mono text-xs"
                    aria-label="Projected monthly SMS"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 rounded-xl border border-[#DCE6F7] bg-white px-3 py-2 text-xs">
                  <span className="font-semibold text-[#455E87]">Projected Emails / month</span>
                  <Input
                    type="number"
                    min="0"
                    value={projectedEmail}
                    onChange={(e) =>
                      setProjectedEmail(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                    }
                    className="h-7 w-24 rounded-lg bg-[#F8FAFE] px-2 font-mono text-xs"
                    aria-label="Projected monthly Emails"
                  />
                </label>
              </div>

              {(plan.topupPacks ?? []).length > 0 && (
                <div className="mb-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-[#5A6B89]">Add Top-Up Packs:</span>
                  {plan.topupPacks.map((pack, idx) => {
                    const count = selectedPackCounts[idx] ?? 0;
                    return (
                      <div
                        key={pack.id ?? idx}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCE6F7] bg-white px-2 py-1 text-[11px]"
                      >
                        <span className="font-semibold text-[#172B4D]">
                          {formatTopupPackSummary(pack)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPackCounts((prev) => ({
                              ...prev,
                              [idx]: Math.max(0, (prev[idx] ?? 0) - 1),
                            }))
                          }
                          className="ml-1 rounded px-1 font-bold text-[#455E87] hover:bg-[#EAF0FE]"
                        >
                          −
                        </button>
                        <span className="min-w-[14px] text-center font-mono font-bold text-[#172C83]">
                          {count}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedPackCounts((prev) => ({
                              ...prev,
                              [idx]: (prev[idx] ?? 0) + 1,
                            }))
                          }
                          className="rounded px-1 font-bold text-[#455E87] hover:bg-[#EAF0FE]"
                        >
                          +
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-[#E6ECF7] bg-white">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                      <th className="px-3 py-2">Channel</th>
                      <th className="px-3 py-2 text-right">Included</th>
                      <th className="px-3 py-2 text-right">Projected</th>
                      <th className="px-3 py-2 text-right">Overage / Packs</th>
                      <th className="px-3 py-2 text-right">Extra Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[#172B4D]">SMS</td>
                      <td className="px-3 py-2 text-right font-mono">
                        {fixedEstimate.sms.includedQuota.toLocaleString('en-IN')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {fixedEstimate.sms.projectedUsage.toLocaleString('en-IN')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[11px] text-[#5A6B89]">
                        {fixedEstimate.sms.packUnitsAdded > 0 && (
                          <span>+{fixedEstimate.sms.packUnitsAdded.toLocaleString('en-IN')} pack </span>
                        )}
                        {fixedEstimate.sms.remainingOverage > 0 ? (
                          fixedEstimate.sms.perUnitRate !== null ? (
                            <span>
                              {fixedEstimate.sms.remainingOverage.toLocaleString('en-IN')} @{' '}
                              {formatUnitRateInr(fixedEstimate.sms.perUnitRate)}
                            </span>
                          ) : (
                            <span className="text-amber-700">
                              {fixedEstimate.sms.remainingOverage.toLocaleString('en-IN')} uncovered
                            </span>
                          )
                        ) : fixedEstimate.sms.packUnitsAdded === 0 ? (
                          <span>Within quota</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#172B4D]">
                        {formatInr(fixedEstimate.sms.channelExtraCost, 2)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-semibold text-[#172B4D]">Email</td>
                      <td className="px-3 py-2 text-right font-mono">
                        {fixedEstimate.email.includedQuota.toLocaleString('en-IN')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">
                        {fixedEstimate.email.projectedUsage.toLocaleString('en-IN')}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-[11px] text-[#5A6B89]">
                        {fixedEstimate.email.packUnitsAdded > 0 && (
                          <span>+{fixedEstimate.email.packUnitsAdded.toLocaleString('en-IN')} pack </span>
                        )}
                        {fixedEstimate.email.remainingOverage > 0 ? (
                          fixedEstimate.email.perUnitRate !== null ? (
                            <span>
                              {fixedEstimate.email.remainingOverage.toLocaleString('en-IN')} @{' '}
                              {formatUnitRateInr(fixedEstimate.email.perUnitRate)}
                            </span>
                          ) : (
                            <span className="text-amber-700">
                              {fixedEstimate.email.remainingOverage.toLocaleString('en-IN')} uncovered
                            </span>
                          )
                        ) : fixedEstimate.email.packUnitsAdded === 0 ? (
                          <span>Within quota</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#172B4D]">
                        {formatInr(fixedEstimate.email.channelExtraCost, 2)}
                      </td>
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-[#E6ECF7] bg-[#F8FAFE] text-xs">
                      <td colSpan={4} className="px-3 py-2 font-medium text-[#455E87]">
                        Fixed Monthly Subscription
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#172B4D]">
                        {formatInr(fixedEstimate.fixedMonthlyPrice, 2)}
                      </td>
                    </tr>
                    <tr className="bg-[#172C83] text-white">
                      <td colSpan={4} className="px-3 py-2.5 font-bold">
                        Estimated Total Monthly Cost
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-sm font-extrabold">
                        {formatInr(fixedEstimate.totalMonthlyEstimate, 2)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : estimate ? (
            <div className="rounded-2xl border border-[#C9DCFA] bg-gradient-to-br from-[#F4F8FF] to-white p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-[#172C83]">
                  <Calculator className="h-4 w-4 text-[#315CEB]" />
                  Interactive Monthly Cost Estimator
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {VOLUME_PRESETS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setPatientVolume(v)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        patientVolume === v
                          ? 'bg-[#172C83] text-white'
                          : 'bg-white text-[#455E87] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]'
                      }`}
                    >
                      {v.toLocaleString('en-IN')}
                    </button>
                  ))}
                  <Input
                    type="number"
                    min="0"
                    value={patientVolume}
                    onChange={(e) =>
                      setPatientVolume(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                    }
                    className="h-7 w-24 rounded-lg bg-white px-2 font-mono text-xs"
                    aria-label="Estimated monthly patients"
                  />
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-[#E6ECF7] bg-white">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[10px] font-bold uppercase tracking-wider text-[#5A6B89]">
                      <th className="px-3 py-2">Monthly Patient Tier</th>
                      <th className="px-3 py-2 text-right">Rate / Patient</th>
                      <th className="px-3 py-2 text-right">Patients in Slab</th>
                      <th className="px-3 py-2 text-right">Subtotal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {estimate.breakdown.map((line, i) => (
                      <tr key={i} className={line.patientsInSlab > 0 ? 'bg-white' : 'bg-slate-50/50 text-[#94A3B8]'}>
                        <td className="px-3 py-2 font-mono font-semibold">{line.rangeLabel} patients</td>
                        <td className="px-3 py-2 text-right font-mono">{formatInr(line.pricePerPatient, 2)}</td>
                        <td className="px-3 py-2 text-right font-mono">{line.patientsInSlab.toLocaleString('en-IN')}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">{formatInr(line.subtotal, 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-[#E6ECF7] bg-[#F8FAFE] text-xs">
                      <td colSpan={3} className="px-3 py-2 font-medium text-[#455E87]">
                        Base Subscription ({billingCycleLabel(plan.billingCycle)} ÷ {plan.billingCycle === 'yearly' ? 12 : plan.billingCycle === 'quarterly' ? 3 : 1})
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#172B4D]">
                        {formatInr(estimate.monthlyBaseEquivalent, 2)}
                      </td>
                    </tr>
                    <tr className="bg-[#172C83] text-white">
                      <td colSpan={3} className="px-3 py-2.5 font-bold">
                        Estimated Total Monthly Cost ({patientVolume.toLocaleString('en-IN')} patients)
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-sm font-extrabold">
                        {formatInr(estimate.totalMonthlyEstimate, 2)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : null}

          {/* Communication Channels */}
          <div data-testid="plan-detail-communication-channels">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#5A6B89]">
              <Radio className="h-3.5 w-3.5 text-[#0B8E9B]" />
              Communication Channels ({communicationKeys.length}/{communicationCatalog.length})
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {communicationCatalog.map((channel) => {
                const active = activeCommSet.has(channel.key);
                const ChannelIcon =
                  channel.key === 'sms_notifications'
                    ? MessageSquare
                    : channel.key === 'waba_notifications'
                      ? MessageCircle
                      : Mail;
                return (
                  <div
                    key={channel.key}
                    className={`rounded-xl border px-3 py-2.5 ${
                      active
                        ? 'border-emerald-200 bg-emerald-50/40'
                        : 'border-[#E6ECF7] bg-slate-50/70 opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-[#172B4D]">
                        <ChannelIcon
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? 'text-[#315CEB]' : 'text-[#94A3B8]'
                          }`}
                        />
                        <span>{channel.label}</span>
                      </div>
                      {active ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                          <XCircle className="h-2.5 w-2.5" />
                          Off
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[11px] leading-snug text-[#64748B]">
                      {channel.description}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Included DigiQ Modules */}
          <div data-testid="plan-detail-modules">
            <div className="mb-2 flex items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider text-[#5A6B89]">
              <span className="flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-[#315CEB]" />
                {freePlan
                  ? `DigiQ Modules (${moduleKeys.length}/${moduleCatalog.length} accessible)`
                  : `Included DigiQ Modules (${moduleKeys.length})`}
              </span>
              {freePlan && (
                <span className="text-[11px] font-semibold normal-case text-[#64748B]">
                  {moduleCatalog.length - moduleKeys.length} unavailable on Free Plan
                </span>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {freePlan
                ? moduleCatalog.map((meta) => {
                    const accessible = activeModuleSet.has(meta.key);
                    return (
                      <div
                        key={meta.key}
                        className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2 ${
                          accessible
                            ? 'border-emerald-200 bg-emerald-50/35'
                            : 'border-[#E6ECF7] bg-slate-50/75 opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          {accessible ? (
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                          ) : (
                            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                          )}
                          <div>
                            <div
                              className={`text-xs font-semibold ${
                                accessible ? 'text-[#172B4D]' : 'text-[#64748B] line-through'
                              }`}
                            >
                              {meta.label}
                            </div>
                            {meta.description && (
                              <div className="text-[11px] text-[#718096]">{meta.description}</div>
                            )}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            accessible
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-slate-200/80 text-slate-600'
                          }`}
                        >
                          {accessible ? 'Included' : 'Unavailable'}
                        </span>
                      </div>
                    );
                  })
                : moduleKeys.map((key) => {
                    const meta = featureMap.get(key);
                    return (
                      <div
                        key={key}
                        className="flex items-start gap-2 rounded-xl border border-[#E6ECF7] bg-white px-3 py-2"
                      >
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        <div>
                          <div className="text-xs font-semibold text-[#172B4D]">{meta?.label ?? key}</div>
                          {meta?.description && (
                            <div className="text-[11px] text-[#718096]">{meta.description}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}
            </div>

            {plan.customHighlights.length > 0 && (
              <div className="mt-3 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3">
                <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                  {freePlan ? 'Trial Highlights' : 'Additional Highlights'}
                </div>
                <ul className="space-y-1 text-xs text-[#172B4D]">
                  {plan.customHighlights.map((h, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#12BFD0]" />
                      {h}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Quick reference: Free Trial Summary OR Quotas & Top-Ups OR Tiered Slabs */}
          {freePlan ? (
            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 px-3.5 py-2.5 text-xs text-[#2E4268]">
              <span className="font-semibold text-emerald-900">Trial Summary: </span>
              ₹0 for {plan.trialDays ?? 30} days · {plan.maxClinics ?? 1} clinic ·{' '}
              {plan.maxDoctors ?? 1} doctor · Auto-assigned on registration
            </div>
          ) : fixedMonthly ? (
            <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#5A6B89] space-y-1">
              <div>
                <span className="font-semibold text-[#172B4D]">Included Monthly Quotas: </span>
                {(plan.monthlySmsQuota ?? 0).toLocaleString('en-IN')} SMS ·{' '}
                {(plan.monthlyEmailQuota ?? 0).toLocaleString('en-IN')} Emails
                {plan.smsTopupPerUnitPrice !== null &&
                  ` · Extra SMS @ ${formatUnitRateInr(plan.smsTopupPerUnitPrice)}`}
                {plan.emailTopupPerUnitPrice !== null &&
                  ` · Extra Email @ ${formatUnitRateInr(plan.emailTopupPerUnitPrice)}`}
              </div>
              {(plan.topupPacks ?? []).length > 0 && (
                <div>
                  <span className="font-semibold text-[#172B4D]">Top-Up Packs: </span>
                  {plan.topupPacks
                    .map((p) =>
                      p.label ? `${p.label} (${formatTopupPackSummary(p)})` : formatTopupPackSummary(p),
                    )
                    .join('  ·  ')}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#5A6B89]">
              <span className="font-semibold text-[#172B4D]">Configured Slabs: </span>
              {plan.patientTiers
                .map((t) => `${formatTierRange(t)} pts @ ${formatInr(t.pricePerPatient, 2)}`)
                .join('  ·  ')}
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 gap-2 border-t border-[#E6ECF7] bg-[#F8FAFE]/70 px-6 py-3.5 sm:justify-end sm:space-x-0">
          {!freePlan && (
            <Button variant="outline" className="rounded-xl" onClick={() => onDuplicate(plan)}>
              <Copy className="mr-1.5 h-3.5 w-3.5" />
              Duplicate
            </Button>
          )}
          <Button
            className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
            onClick={() => {
              onOpenChange(false);
              onEdit(plan);
            }}
          >
            <Pencil className="mr-1.5 h-3.5 w-3.5" />
            Edit Plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
