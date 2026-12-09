import { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Sparkles,
  Building2,
  Stethoscope,
  Calculator,
  AlertCircle,
  Check,
  Layers,
  X,
  Infinity as InfinityIcon,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  calculateMonthlyEstimate,
  formatInr,
  type FeatureCatalogItem,
  type PlanBillingCycle,
  type PlanMutationPayload,
  type PlanStatus,
  type PlanTargetType,
  type SubscriptionPlan,
} from '@/lib/plans-api';

interface TierDraft {
  minPatients: string;
  maxPatients: string;
  openEnded: boolean;
  pricePerPatient: string;
}

const STANDARD_PRESET_TIERS: TierDraft[] = [
  { minPatients: '1', maxPatients: '100', openEnded: false, pricePerPatient: '3.00' },
  { minPatients: '101', maxPatients: '500', openEnded: false, pricePerPatient: '2.25' },
  { minPatients: '501', maxPatients: '', openEnded: true, pricePerPatient: '1.50' },
];

const HIGH_VOLUME_PRESET_TIERS: TierDraft[] = [
  { minPatients: '1', maxPatients: '500', openEnded: false, pricePerPatient: '1.75' },
  { minPatients: '501', maxPatients: '2000', openEnded: false, pricePerPatient: '1.25' },
  { minPatients: '2001', maxPatients: '', openEnded: true, pricePerPatient: '0.90' },
];

const SAMPLE_VOLUMES = [50, 250, 800, 2000];

export function PlanFormDialog({
  open,
  onOpenChange,
  editingPlan,
  featureCatalog,
  isSaving,
  serverError,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingPlan: SubscriptionPlan | null;
  featureCatalog: FeatureCatalogItem[];
  isSaving: boolean;
  serverError: string | null;
  onSubmit: (payload: PlanMutationPayload) => void;
}) {
  const [name, setName] = useState('');
  const [planCode, setPlanCode] = useState('');
  const [description, setDescription] = useState('');
  const [targetType, setTargetType] = useState<PlanTargetType>('individual');
  const [billingCycle, setBillingCycle] = useState<PlanBillingCycle>('monthly');
  const [baseAmount, setBaseAmount] = useState('999');
  const [trialDays, setTrialDays] = useState('14');
  const [setupFee, setSetupFee] = useState('0');
  const [isRecommended, setIsRecommended] = useState(false);
  const [status, setStatus] = useState<PlanStatus>('active');

  const [unlimitedClinics, setUnlimitedClinics] = useState(false);
  const [maxClinics, setMaxClinics] = useState('1');
  const [unlimitedDoctors, setUnlimitedDoctors] = useState(false);
  const [maxDoctors, setMaxDoctors] = useState('5');

  const [selectedFeatures, setSelectedFeatures] = useState<string[]>([
    'queue_token_management',
    'online_qr_booking',
    'doctor_portal_scheduling',
    'patient_portal',
  ]);
  const [customHighlights, setCustomHighlights] = useState<string[]>([]);
  const [highlightDraft, setHighlightDraft] = useState('');

  const [tiers, setTiers] = useState<TierDraft[]>(STANDARD_PRESET_TIERS);
  const [samplePatients, setSamplePatients] = useState<number>(250);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (editingPlan) {
      setName(editingPlan.name);
      setPlanCode(editingPlan.planCode ?? '');
      setDescription(editingPlan.description ?? '');
      setTargetType(editingPlan.targetType);
      setBillingCycle(editingPlan.billingCycle);
      setBaseAmount(String(editingPlan.baseAmount));
      setTrialDays(editingPlan.trialDays !== null ? String(editingPlan.trialDays) : '');
      setSetupFee(editingPlan.setupFee !== null ? String(editingPlan.setupFee) : '');
      setIsRecommended(editingPlan.isRecommended);
      setStatus(editingPlan.status);

      if (editingPlan.targetType === 'individual') {
        setUnlimitedClinics(false);
        setMaxClinics('1');
      } else {
        setUnlimitedClinics(editingPlan.maxClinics === null);
        setMaxClinics(editingPlan.maxClinics !== null ? String(editingPlan.maxClinics) : '5');
      }
      setUnlimitedDoctors(editingPlan.maxDoctors === null);
      setMaxDoctors(editingPlan.maxDoctors !== null ? String(editingPlan.maxDoctors) : '10');

      setSelectedFeatures([...editingPlan.features]);
      setCustomHighlights([...editingPlan.customHighlights]);
      setHighlightDraft('');
      setTiers(
        editingPlan.patientTiers.length > 0
          ? editingPlan.patientTiers.map((t) => ({
              minPatients: String(t.minPatients),
              maxPatients: t.maxPatients !== null ? String(t.maxPatients) : '',
              openEnded: t.maxPatients === null,
              pricePerPatient: String(t.pricePerPatient),
            }))
          : STANDARD_PRESET_TIERS,
      );
    } else {
      setName('');
      setPlanCode('');
      setDescription('');
      setTargetType('individual');
      setBillingCycle('monthly');
      setBaseAmount('1499');
      setTrialDays('14');
      setSetupFee('0');
      setIsRecommended(false);
      setStatus('active');
      setUnlimitedClinics(false);
      setMaxClinics('1');
      setUnlimitedDoctors(false);
      setMaxDoctors('5');
      setSelectedFeatures([
        'queue_token_management',
        'online_qr_booking',
        'doctor_portal_scheduling',
        'patient_portal',
        'email_notifications',
      ]);
      setCustomHighlights([]);
      setHighlightDraft('');
      setTiers(STANDARD_PRESET_TIERS);
    }
    setSamplePatients(250);
  }, [open, editingPlan]);

  const handleTargetTypeChange = (next: PlanTargetType) => {
    setTargetType(next);
    if (next === 'individual') {
      setUnlimitedClinics(false);
      setMaxClinics('1');
    } else if (!unlimitedClinics && Number(maxClinics) <= 1) {
      setMaxClinics('5');
    }
  };

  const toggleFeature = (key: string) => {
    setSelectedFeatures((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const addCustomHighlight = () => {
    const trimmed = highlightDraft.trim();
    if (!trimmed) return;
    if (customHighlights.length >= 12) {
      setValidationError('You can add up to 12 custom highlights.');
      return;
    }
    setCustomHighlights((prev) => [...prev, trimmed]);
    setHighlightDraft('');
  };

  const removeCustomHighlight = (idx: number) => {
    setCustomHighlights((prev) => prev.filter((_, i) => i !== idx));
  };

  const updateTier = (idx: number, patch: Partial<TierDraft>) => {
    setTiers((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        if (patch.openEnded === true) {
          next.maxPatients = '';
        }
        return next;
      }),
    );
  };

  const addTierRow = () => {
    setTiers((prev) => {
      const updated = prev.map((row, i) => {
        if (i === prev.length - 1 && row.openEnded) {
          const minVal = Math.max(1, Number.parseInt(row.minPatients || '1', 10) || 1);
          const suggestedMax = minVal <= 100 ? 100 : minVal + 399;
          return { ...row, openEnded: false, maxPatients: String(suggestedMax) };
        }
        return row;
      });
      const last = updated[updated.length - 1];
      const lastMax = Number.parseInt(last?.maxPatients || '0', 10);
      const nextMin = Number.isFinite(lastMax) && lastMax > 0 ? lastMax + 1 : 1;
      const lastRate = Number.parseFloat(last?.pricePerPatient || '2');
      const nextRate = Number.isFinite(lastRate) ? Math.max(0.5, Math.round((lastRate - 0.5) * 100) / 100) : 1.5;
      return [
        ...updated,
        {
          minPatients: String(nextMin),
          maxPatients: '',
          openEnded: true,
          pricePerPatient: nextRate.toFixed(2),
        },
      ];
    });
  };

  const removeTierRow = (idx: number) => {
    setTiers((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  const parsedTiersForPreview = useMemo(() => {
    return tiers
      .map((t) => {
        const minP = Number.parseInt(t.minPatients, 10);
        const maxP = t.openEnded || t.maxPatients.trim() === '' ? null : Number.parseInt(t.maxPatients, 10);
        const rate = Number.parseFloat(t.pricePerPatient);
        return {
          minPatients: Number.isFinite(minP) && minP >= 1 ? minP : 1,
          maxPatients: maxP !== null && Number.isFinite(maxP) ? maxP : null,
          pricePerPatient: Number.isFinite(rate) && rate >= 0 ? rate : 0,
        };
      })
      .filter((t) => t.maxPatients === null || t.maxPatients >= t.minPatients);
  }, [tiers]);

  const liveEstimate = useMemo(() => {
    const parsedBase = Number.parseFloat(baseAmount) || 0;
    return calculateMonthlyEstimate(parsedBase, billingCycle, parsedTiersForPreview, samplePatients);
  }, [baseAmount, billingCycle, parsedTiersForPreview, samplePatients]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const trimmedName = name.trim();
    if (trimmedName.length < 2) {
      setValidationError('Plan name must be at least 2 characters.');
      return;
    }

    const parsedBase = Number.parseFloat(baseAmount);
    if (!Number.isFinite(parsedBase) || parsedBase < 0) {
      setValidationError('Base amount must be a valid non-negative number in INR.');
      return;
    }

    const parsedTrial = trialDays.trim() === '' ? null : Number.parseInt(trialDays, 10);
    if (parsedTrial !== null && (!Number.isFinite(parsedTrial) || parsedTrial < 0)) {
      setValidationError('Trial days must be 0 or greater.');
      return;
    }

    const parsedSetup = setupFee.trim() === '' ? null : Number.parseFloat(setupFee);
    if (parsedSetup !== null && (!Number.isFinite(parsedSetup) || parsedSetup < 0)) {
      setValidationError('Setup fee must be 0 or greater.');
      return;
    }

    let resolvedMaxClinics: number | null = 1;
    if (targetType !== 'individual') {
      if (unlimitedClinics) {
        resolvedMaxClinics = null;
      } else {
        const parsedClinics = Number.parseInt(maxClinics, 10);
        if (!Number.isFinite(parsedClinics) || parsedClinics < 1) {
          setValidationError('Max clinics/branches must be at least 1, or enable Unlimited.');
          return;
        }
        resolvedMaxClinics = parsedClinics;
      }
    }

    let resolvedMaxDoctors: number | null = null;
    if (!unlimitedDoctors) {
      const parsedDoctors = Number.parseInt(maxDoctors, 10);
      if (!Number.isFinite(parsedDoctors) || parsedDoctors < 1) {
        setValidationError('Max doctors must be at least 1, or enable Unlimited.');
        return;
      }
      resolvedMaxDoctors = parsedDoctors;
    }

    if (tiers.length === 0) {
      setValidationError('Add at least one monthly per-patient pricing tier.');
      return;
    }

    const normalizedTiers: Array<{
      minPatients: number;
      maxPatients: number | null;
      pricePerPatient: number;
    }> = [];

    let prevMax: number | null = null;
    for (let i = 0; i < tiers.length; i++) {
      const row = tiers[i];
      const tierNum = i + 1;
      const minP = Number.parseInt(row.minPatients, 10);
      const isOpen = row.openEnded || row.maxPatients.trim() === '';
      const maxP = isOpen ? null : Number.parseInt(row.maxPatients, 10);
      const rate = Number.parseFloat(row.pricePerPatient);

      if (!Number.isFinite(minP) || minP < 1) {
        setValidationError(`Tier ${tierNum}: minimum patients must be at least 1.`);
        return;
      }
      if (maxP !== null && (!Number.isFinite(maxP) || maxP < minP)) {
        setValidationError(
          `Tier ${tierNum}: maximum patients must be greater than or equal to ${minP}.`,
        );
        return;
      }
      if (maxP === null && i < tiers.length - 1) {
        setValidationError(
          `Tier ${tierNum}: only the final tier can be open-ended. Set a max value or remove later tiers.`,
        );
        return;
      }
      if (i > 0 && (prevMax === null || minP <= prevMax)) {
        setValidationError(
          `Tier ${tierNum}: minimum patients (${minP}) must be greater than Tier ${tierNum - 1}'s maximum (${prevMax}).`,
        );
        return;
      }
      if (!Number.isFinite(rate) || rate < 0) {
        setValidationError(`Tier ${tierNum}: price per patient must be ₹0 or greater.`);
        return;
      }
      prevMax = maxP;
      normalizedTiers.push({
        minPatients: minP,
        maxPatients: maxP,
        pricePerPatient: Math.round(rate * 100) / 100,
      });
    }

    onSubmit({
      name: trimmedName,
      planCode: planCode.trim() || null,
      description: description.trim() || null,
      targetType,
      billingCycle,
      baseAmount: Math.round(parsedBase * 100) / 100,
      trialDays: parsedTrial,
      setupFee: parsedSetup !== null ? Math.round(parsedSetup * 100) / 100 : null,
      maxClinics: resolvedMaxClinics,
      maxDoctors: resolvedMaxDoctors,
      features: selectedFeatures,
      customHighlights,
      isRecommended,
      status,
      patientTiers: normalizedTiers,
    });
  };

  const displayError = validationError || serverError;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto rounded-2xl border-[#DCE6F7] p-0">
        <form onSubmit={handleSubmit}>
          <DialogHeader className="sticky top-0 z-10 border-b border-[#E6ECF7] bg-white/95 px-6 py-4 backdrop-blur-md">
            <div className="flex items-center gap-2.5">
              <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white">
                <Layers className="h-4 w-4" />
              </span>
              <div>
                <DialogTitle className="text-lg font-extrabold text-[#172B4D]">
                  {editingPlan ? `Edit Plan — ${editingPlan.name}` : 'Create Subscription Plan'}
                </DialogTitle>
                <DialogDescription className="text-xs text-[#718096]">
                  Configure SaaS base pricing, clinic and doctor limits, DigiQ module access, and tiered monthly per-patient slabs.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="space-y-6 px-6 py-5">
            {displayError && (
              <div
                className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
                data-testid="alert-plan-form-error"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{displayError}</span>
              </div>
            )}

            {/* Section 1: Pricing Basics */}
            <section className="rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE]/70 p-4">
              <div className="mb-3.5 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-[#172B4D]">1. Plan Identity & Pricing Basics</h3>
                  <p className="text-xs text-[#718096]">Core commercial identity, target clinic segment, and base INR pricing</p>
                </div>
                <div className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-white px-3 py-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                  <Label htmlFor="plan-recommended" className="cursor-pointer text-xs font-semibold text-[#172B4D]">
                    Recommended
                  </Label>
                  <Switch
                    id="plan-recommended"
                    checked={isRecommended}
                    onCheckedChange={setIsRecommended}
                    data-testid="switch-plan-recommended"
                  />
                </div>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="plan-name" className="text-xs font-semibold text-[#455E87]">
                    Plan Name *
                  </Label>
                  <Input
                    id="plan-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g., Clinic Growth"
                    className="h-10 rounded-xl bg-white"
                    required
                    data-testid="input-plan-name"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-code" className="text-xs font-semibold text-[#455E87]">
                    Plan Code (Optional)
                  </Label>
                  <Input
                    id="plan-code"
                    value={planCode}
                    onChange={(e) => setPlanCode(e.target.value)}
                    placeholder="e.g., DIGIQ-GROWTH"
                    className="h-10 rounded-xl bg-white font-mono uppercase"
                    data-testid="input-plan-code"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-target" className="text-xs font-semibold text-[#455E87]">
                    Target Clinic Type *
                  </Label>
                  <Select value={targetType} onValueChange={(v) => handleTargetTypeChange(v as PlanTargetType)}>
                    <SelectTrigger id="plan-target" className="h-10 rounded-xl bg-white" data-testid="select-plan-target">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="individual">Individual Clinic</SelectItem>
                      <SelectItem value="group">Clinic Group</SelectItem>
                      <SelectItem value="both">Both (Individual & Group)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-cycle" className="text-xs font-semibold text-[#455E87]">
                    Billing Cycle *
                  </Label>
                  <Select value={billingCycle} onValueChange={(v) => setBillingCycle(v as PlanBillingCycle)}>
                    <SelectTrigger id="plan-cycle" className="h-10 rounded-xl bg-white" data-testid="select-plan-cycle">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">Monthly</SelectItem>
                      <SelectItem value="quarterly">Quarterly</SelectItem>
                      <SelectItem value="yearly">Yearly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-status" className="text-xs font-semibold text-[#455E87]">
                    Status
                  </Label>
                  <Select value={status} onValueChange={(v) => setStatus(v as PlanStatus)}>
                    <SelectTrigger id="plan-status" className="h-10 rounded-xl bg-white" data-testid="select-plan-status">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="inactive">Inactive</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-base-amount" className="text-xs font-semibold text-[#455E87]">
                    Base Subscription Amount (₹ INR) *
                  </Label>
                  <Input
                    id="plan-base-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    value={baseAmount}
                    onChange={(e) => setBaseAmount(e.target.value)}
                    className="h-10 rounded-xl bg-white font-mono"
                    required
                    data-testid="input-plan-base-amount"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-trial-days" className="text-xs font-semibold text-[#455E87]">
                    Free Trial Days (Optional)
                  </Label>
                  <Input
                    id="plan-trial-days"
                    type="number"
                    min="0"
                    max="365"
                    value={trialDays}
                    onChange={(e) => setTrialDays(e.target.value)}
                    placeholder="e.g., 14"
                    className="h-10 rounded-xl bg-white font-mono"
                    data-testid="input-plan-trial-days"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="plan-setup-fee" className="text-xs font-semibold text-[#455E87]">
                    One-Time Setup Fee (₹ Optional)
                  </Label>
                  <Input
                    id="plan-setup-fee"
                    type="number"
                    min="0"
                    step="0.01"
                    value={setupFee}
                    onChange={(e) => setSetupFee(e.target.value)}
                    placeholder="0"
                    className="h-10 rounded-xl bg-white font-mono"
                    data-testid="input-plan-setup-fee"
                  />
                </div>

                <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                  <Label htmlFor="plan-description" className="text-xs font-semibold text-[#455E87]">
                    Description
                  </Label>
                  <Textarea
                    id="plan-description"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Summarize who this plan is best suited for…"
                    rows={2}
                    className="rounded-xl bg-white"
                    data-testid="input-plan-description"
                  />
                </div>
              </div>
            </section>

            {/* Section 2: Capacity Limits & DigiQ Modules */}
            <section className="rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE]/70 p-4">
              <div className="mb-3.5">
                <h3 className="text-sm font-bold text-[#172B4D]">2. Capacity Limits & DigiQ Module Entitlements</h3>
                <p className="text-xs text-[#718096]">Control clinic/branch caps, doctor limits, and included DigiQ platform modules</p>
              </div>

              <div className="mb-4 grid gap-3.5 sm:grid-cols-2">
                {/* Clinics limit */}
                <div className="rounded-xl border border-[#DCE6F7] bg-white p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                      <Building2 className="h-4 w-4 text-[#315CEB]" />
                      Max Clinics / Branches
                    </div>
                    {targetType !== 'individual' ? (
                      <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[#455E87]">
                        <Switch
                          checked={unlimitedClinics}
                          onCheckedChange={setUnlimitedClinics}
                          data-testid="switch-unlimited-clinics"
                        />
                        Unlimited
                      </label>
                    ) : (
                      <span className="rounded-md bg-[#EAF0FE] px-2 py-0.5 text-[10px] font-semibold text-[#172C83]">
                        Fixed at 1
                      </span>
                    )}
                  </div>
                  {targetType === 'individual' ? (
                    <div className="flex h-9 items-center rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFE] px-3 text-xs text-[#5A6B89]">
                      1 clinic (Individual plan limit)
                    </div>
                  ) : unlimitedClinics ? (
                    <div className="flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 text-xs font-semibold text-emerald-700">
                      <InfinityIcon className="h-4 w-4" />
                      Unlimited clinics & branches
                    </div>
                  ) : (
                    <Input
                      type="number"
                      min="1"
                      value={maxClinics}
                      onChange={(e) => setMaxClinics(e.target.value)}
                      className="h-9 rounded-lg font-mono"
                      data-testid="input-max-clinics"
                    />
                  )}
                </div>

                {/* Doctors limit */}
                <div className="rounded-xl border border-[#DCE6F7] bg-white p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                      <Stethoscope className="h-4 w-4 text-[#0B8E9B]" />
                      Max Doctors
                    </div>
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[#455E87]">
                      <Switch
                        checked={unlimitedDoctors}
                        onCheckedChange={setUnlimitedDoctors}
                        data-testid="switch-unlimited-doctors"
                      />
                      Unlimited
                    </label>
                  </div>
                  {unlimitedDoctors ? (
                    <div className="flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 text-xs font-semibold text-emerald-700">
                      <InfinityIcon className="h-4 w-4" />
                      Unlimited doctors
                    </div>
                  ) : (
                    <Input
                      type="number"
                      min="1"
                      value={maxDoctors}
                      onChange={(e) => setMaxDoctors(e.target.value)}
                      className="h-9 rounded-lg font-mono"
                      data-testid="input-max-doctors"
                    />
                  )}
                </div>
              </div>

              {/* Module checkboxes */}
              <div className="mb-2 flex items-center justify-between">
                <Label className="text-xs font-semibold text-[#455E87]">
                  Included DigiQ Modules ({selectedFeatures.length}/{featureCatalog.length})
                </Label>
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 rounded-lg px-2.5 text-[11px] text-[#315CEB]"
                    onClick={() => setSelectedFeatures(featureCatalog.map((f) => f.key))}
                  >
                    Select All
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 rounded-lg px-2.5 text-[11px] text-[#718096]"
                    onClick={() =>
                      setSelectedFeatures([
                        'queue_token_management',
                        'online_qr_booking',
                        'doctor_portal_scheduling',
                        'patient_portal',
                      ])
                    }
                  >
                    Core Only
                  </Button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {featureCatalog.map((feat) => {
                  const active = selectedFeatures.includes(feat.key);
                  return (
                    <button
                      key={feat.key}
                      type="button"
                      onClick={() => toggleFeature(feat.key)}
                      data-testid={`toggle-feature-${feat.key}`}
                      className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-left transition-all ${
                        active
                          ? 'border-[#315CEB] bg-[#EAF0FE]/70 shadow-sm'
                          : 'border-[#E2EAF6] bg-white hover:border-[#BFD2F5]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border ${
                          active
                            ? 'border-[#315CEB] bg-[#315CEB] text-white'
                            : 'border-[#CBD5E1] bg-white'
                        }`}
                      >
                        {active && <Check className="h-3 w-3" />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#172B4D]">{feat.label}</div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[#718096]">
                          {feat.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Custom feature highlights */}
              <div className="mt-4">
                <Label htmlFor="custom-highlight-input" className="text-xs font-semibold text-[#455E87]">
                  Custom Feature Highlights (Optional)
                </Label>
                <div className="mt-1.5 flex gap-2">
                  <Input
                    id="custom-highlight-input"
                    value={highlightDraft}
                    onChange={(e) => setHighlightDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomHighlight();
                      }
                    }}
                    placeholder="e.g., Dedicated WhatsApp onboarding & custom QR standees"
                    className="h-9 rounded-xl bg-white text-xs"
                    data-testid="input-custom-highlight"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={addCustomHighlight}
                    className="h-9 rounded-xl px-3 text-xs"
                    data-testid="button-add-highlight"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    Add
                  </Button>
                </div>
                {customHighlights.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {customHighlights.map((item, idx) => (
                      <span
                        key={`${item}-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#D5E3F8] bg-white px-2.5 py-1 text-[11px] font-medium text-[#172B4D]"
                      >
                        {item}
                        <button
                          type="button"
                          onClick={() => removeCustomHighlight(idx)}
                          className="rounded-full p-0.5 text-[#718096] hover:bg-rose-50 hover:text-rose-600"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* Section 3: Tiered Monthly Per-Patient Pricing + Live Cost Preview */}
            <section className="rounded-2xl border border-[#E6ECF7] bg-[#F8FAFE]/70 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#172B4D]">
                    3. Monthly Per-Patient Pricing Tiers *
                  </h3>
                  <p className="text-xs text-[#718096]">
                    Define ascending, non-overlapping patient volume slabs billed in ₹ per patient each month
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 rounded-lg bg-white text-[11px]"
                    onClick={() => setTiers(STANDARD_PRESET_TIERS)}
                    data-testid="button-preset-standard"
                  >
                    Preset: 1–100 / 101–500 / 501+
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 rounded-lg bg-white text-[11px]"
                    onClick={() => setTiers(HIGH_VOLUME_PRESET_TIERS)}
                    data-testid="button-preset-high-volume"
                  >
                    Preset: 1–500 / 501–2000 / 2001+
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="hidden grid-cols-12 gap-2 px-2 text-[10px] font-bold uppercase tracking-wider text-[#718096] sm:grid">
                  <div className="col-span-3">Min Patients / Mo</div>
                  <div className="col-span-4">Max Patients / Mo</div>
                  <div className="col-span-3">Cost / Patient (₹)</div>
                  <div className="col-span-2 text-right">Action</div>
                </div>

                {tiers.map((row, idx) => {
                  const isLast = idx === tiers.length - 1;
                  return (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-[#DCE6F7] bg-white p-2.5 sm:grid-cols-12 sm:items-center"
                      data-testid={`tier-row-${idx}`}
                    >
                      <div className="sm:col-span-3">
                        <Label className="mb-1 block text-[10px] text-[#718096] sm:hidden">Min Patients</Label>
                        <Input
                          type="number"
                          min="1"
                          value={row.minPatients}
                          onChange={(e) => updateTier(idx, { minPatients: e.target.value })}
                          className="h-9 rounded-lg font-mono text-xs"
                          data-testid={`input-tier-min-${idx}`}
                        />
                      </div>

                      <div className="flex items-center gap-2 sm:col-span-4">
                        <div className="flex-1">
                          <Label className="mb-1 block text-[10px] text-[#718096] sm:hidden">Max Patients</Label>
                          <Input
                            type="number"
                            min="1"
                            disabled={row.openEnded}
                            value={row.openEnded ? '' : row.maxPatients}
                            onChange={(e) => updateTier(idx, { maxPatients: e.target.value })}
                            placeholder={row.openEnded ? 'Unlimited (∞)' : 'Max'}
                            className="h-9 rounded-lg font-mono text-xs"
                            data-testid={`input-tier-max-${idx}`}
                          />
                        </div>
                        {isLast && (
                          <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-[#455E87]">
                            <input
                              type="checkbox"
                              checked={row.openEnded}
                              onChange={(e) => updateTier(idx, { openEnded: e.target.checked })}
                              className="h-3.5 w-3.5 rounded border-[#CBD5E1] accent-[#172C83]"
                              data-testid={`checkbox-tier-open-${idx}`}
                            />
                            Open+
                          </label>
                        )}
                      </div>

                      <div className="sm:col-span-3">
                        <Label className="mb-1 block text-[10px] text-[#718096] sm:hidden">₹ / Patient</Label>
                        <div className="relative">
                          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#718096]">
                            ₹
                          </span>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.pricePerPatient}
                            onChange={(e) => updateTier(idx, { pricePerPatient: e.target.value })}
                            className="h-9 rounded-lg pl-6 font-mono text-xs"
                            data-testid={`input-tier-rate-${idx}`}
                          />
                        </div>
                      </div>

                      <div className="flex justify-end sm:col-span-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={tiers.length <= 1}
                          onClick={() => removeTierRow(idx)}
                          className="h-8 rounded-lg text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                          data-testid={`button-remove-tier-${idx}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="mt-2.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={addTierRow}
                  className="h-8 rounded-xl bg-white text-xs text-[#172C83]"
                  data-testid="button-add-tier"
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add Patient Tier
                </Button>
              </div>

              {/* Live Monthly Cost Estimator */}
              <div
                className="mt-4 rounded-xl border border-[#C9DCFA] bg-gradient-to-br from-[#F2F7FF] to-white p-3.5"
                data-testid="plan-form-live-estimator"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#172C83]">
                    <Calculator className="h-4 w-4 text-[#315CEB]" />
                    Live Monthly Cost Estimator Preview
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SAMPLE_VOLUMES.map((vol) => (
                      <button
                        key={vol}
                        type="button"
                        onClick={() => setSamplePatients(vol)}
                        className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition-colors ${
                          samplePatients === vol
                            ? 'bg-[#172C83] text-white'
                            : 'bg-white text-[#455E87] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]'
                        }`}
                      >
                        {vol.toLocaleString('en-IN')} pts
                      </button>
                    ))}
                    <Input
                      type="number"
                      min="0"
                      value={samplePatients}
                      onChange={(e) => setSamplePatients(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))}
                      className="h-7 w-20 rounded-lg bg-white px-2 font-mono text-[11px]"
                      aria-label="Sample monthly patients"
                    />
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-lg bg-white/90 px-3 py-2 ring-1 ring-[#E6ECF7]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                      Base (Monthly Eq.)
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-[#172B4D]">
                      {formatInr(liveEstimate.monthlyBaseEquivalent)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/90 px-3 py-2 ring-1 ring-[#E6ECF7]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                      Tiered Usage ({samplePatients.toLocaleString('en-IN')} pts)
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-[#0B8E9B]">
                      {formatInr(liveEstimate.variablePatientCost)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#172C83] px-3 py-2 text-white">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-200">
                      Est. Monthly Total
                    </div>
                    <div className="mt-0.5 font-mono text-sm font-bold" data-testid="text-live-estimate-total">
                      {formatInr(liveEstimate.totalMonthlyEstimate)}
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <DialogFooter className="sticky bottom-0 z-10 border-t border-[#E6ECF7] bg-white/95 px-6 py-3.5 backdrop-blur-md">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
              className="rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSaving}
              className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
              data-testid="button-save-plan"
            >
              {isSaving ? 'Saving…' : editingPlan ? 'Save Plan Changes' : 'Create Subscription Plan'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
