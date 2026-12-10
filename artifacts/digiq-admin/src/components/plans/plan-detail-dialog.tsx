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
  calculateMonthlyEstimate,
  formatInr,
  formatTierRange,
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

  useEffect(() => {
    if (open) setPatientVolume(300);
  }, [open, plan?.id]);

  const featureMap = useMemo(
    () => new Map(featureCatalog.map((f) => [f.key, f])),
    [featureCatalog],
  );
  const { communicationChannels: communicationCatalog } = useMemo(
    () => splitCatalogByCategory(featureCatalog),
    [featureCatalog],
  );
  const { moduleKeys, communicationKeys } = useMemo(
    () => (plan ? splitPlanFeatures(plan.features, featureCatalog) : { moduleKeys: [], communicationKeys: [] }),
    [plan, featureCatalog],
  );
  const activeCommSet = useMemo(() => new Set(communicationKeys), [communicationKeys]);

  const estimate = useMemo(() => {
    if (!plan) return null;
    return calculateMonthlyEstimate(
      plan.baseAmount,
      plan.billingCycle,
      plan.patientTiers,
      patientVolume,
    );
  }, [plan, patientVolume]);

  if (!plan) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto rounded-2xl border-[#DCE6F7] p-0">
        <DialogHeader className="border-b border-[#E6ECF7] bg-gradient-to-r from-[#F4F8FF] via-white to-[#F2FBFC] px-6 py-5">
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

            <div className="rounded-2xl border border-[#DCE6F7] bg-white px-4 py-3 text-right shadow-sm">
              <div className="font-mono text-2xl font-extrabold text-[#172C83]">
                {formatInr(plan.baseAmount)}
                <span className="text-xs font-semibold text-[#718096]">
                  {billingCycleShort(plan.billingCycle)}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[#718096]">
                {billingCycleLabel(plan.billingCycle)} billing
                {plan.trialDays ? ` · ${plan.trialDays}-day trial` : ''}
              </div>
              {plan.setupFee !== null && plan.setupFee > 0 && (
                <div className="mt-0.5 text-[11px] font-medium text-[#455E87]">
                  + {formatInr(plan.setupFee)} setup fee
                </div>
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-5 px-6 py-5">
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

          {/* Interactive Monthly Cost Estimator */}
          {estimate && (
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
          )}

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
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#5A6B89]">
              <Layers className="h-3.5 w-3.5 text-[#315CEB]" />
              Included DigiQ Modules ({moduleKeys.length})
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {moduleKeys.map((key) => {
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
                  Additional Highlights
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

          {/* Tier quick reference */}
          <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#5A6B89]">
            <span className="font-semibold text-[#172B4D]">Configured Slabs: </span>
            {plan.patientTiers
              .map((t) => `${formatTierRange(t)} pts @ ${formatInr(t.pricePerPatient, 2)}`)
              .join('  ·  ')}
          </div>
        </div>

        <DialogFooter className="border-t border-[#E6ECF7] bg-[#F8FAFE]/70 px-6 py-3.5">
          <Button variant="outline" className="rounded-xl" onClick={() => onDuplicate(plan)}>
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            Duplicate
          </Button>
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
