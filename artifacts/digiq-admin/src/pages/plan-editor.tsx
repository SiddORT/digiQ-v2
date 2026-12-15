import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useRoute } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Calculator,
  Check,
  CreditCard,
  Gift,
  Infinity as InfinityIcon,
  Mail,
  MessageCircle,
  MessageSquare,
  Plus,
  Radio,
  Sparkles,
  Stethoscope,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState, PageHeader, Panel } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { errorMessage, isUnauthorized, triggerUnauthorized } from '@/lib/auth';
import {
  calculateFixedMonthlyEstimate,
  calculateMonthlyEstimate,
  DEFAULT_FEATURE_CATALOG,
  fetchPlanById,
  fetchPlans,
  formatInr,
  formatUnitRateInr,
  normalizePlanFeatureKeys,
  savePlan,
  splitCatalogByCategory,
  type PlanBillingCycle,
  type PlanMutationPayload,
  type PlanPricingModel,
  type PlanStatus,
  type PlanTargetType,
  type TopupChannel,
} from '@/lib/plans-api';

interface TierDraft {
  minPatients: string;
  maxPatients: string;
  openEnded: boolean;
  pricePerPatient: string;
}

interface TopupPackDraft {
  channel: TopupChannel;
  label: string;
  quantity: string;
  price: string;
}

const DEFAULT_TOPUP_PACKS: TopupPackDraft[] = [
  { channel: 'sms', label: 'Starter SMS Pack', quantity: '500', price: '125' },
  { channel: 'sms', label: 'Growth SMS Pack', quantity: '2000', price: '440' },
  { channel: 'email', label: 'Starter Email Pack', quantity: '5000', price: '199' },
];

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

const DEFAULT_SELECTED_FEATURES = [
  'queue_token_management',
  'online_qr_booking',
  'doctor_portal_scheduling',
  'patient_portal',
  'email_notifications',
];

export default function PlanEditorPage() {
  const [, setLocation] = useLocation();
  const [isEditRoute, editParams] = useRoute('/plans/:planId/edit');
  const qc = useQueryClient();
  const { toast } = useToast();

  const isEditMode = Boolean(isEditRoute);
  const planId = isEditMode ? editParams?.planId ?? null : null;

  const planQuery = useQuery({
    queryKey: ['superadmin-plan', planId],
    queryFn: () => fetchPlanById(planId!),
    enabled: isEditMode && Boolean(planId),
    retry: false,
  });

  // Load feature catalog from API if available, falling back to DEFAULT_FEATURE_CATALOG
  const catalogQuery = useQuery({
    queryKey: ['superadmin-plans', { status: 'all', targetType: 'all', billingCycle: 'all', search: '' }],
    queryFn: () =>
      fetchPlans({ status: 'all', targetType: 'all', billingCycle: 'all', search: '' }),
    staleTime: 60_000,
  });

  const featureCatalog = catalogQuery.data?.featureCatalog ?? DEFAULT_FEATURE_CATALOG;
  const { modules: moduleCatalog, communicationChannels: communicationCatalog } = useMemo(
    () => splitCatalogByCategory(featureCatalog),
    [featureCatalog],
  );
  const communicationKeySet = useMemo(
    () => new Set(communicationCatalog.map((c) => c.key)),
    [communicationCatalog],
  );
  const existingPlan = planQuery.data?.plan ?? null;

  const [name, setName] = useState('');
  const [planCode, setPlanCode] = useState('');
  const [description, setDescription] = useState('');
  const [targetType, setTargetType] = useState<PlanTargetType>('individual');
  const [pricingModel, setPricingModel] = useState<PlanPricingModel>('per_patient_tiered');
  const [billingCycle, setBillingCycle] = useState<PlanBillingCycle>('monthly');
  const [baseAmount, setBaseAmount] = useState('1499');
  const [monthlySmsQuota, setMonthlySmsQuota] = useState('500');
  const [monthlyEmailQuota, setMonthlyEmailQuota] = useState('2000');
  const [smsTopupPerUnitPrice, setSmsTopupPerUnitPrice] = useState('0.25');
  const [emailTopupPerUnitPrice, setEmailTopupPerUnitPrice] = useState('0.05');
  const [trialDays, setTrialDays] = useState('14');
  const [setupFee, setSetupFee] = useState('0');
  const [isRecommended, setIsRecommended] = useState(false);
  const [status, setStatus] = useState<PlanStatus>('active');

  const [unlimitedClinics, setUnlimitedClinics] = useState(false);
  const [maxClinics, setMaxClinics] = useState('1');
  const [unlimitedDoctors, setUnlimitedDoctors] = useState(false);
  const [maxDoctors, setMaxDoctors] = useState('5');

  const [selectedFeatures, setSelectedFeatures] = useState<string[]>(DEFAULT_SELECTED_FEATURES);
  const selectedModuleCount = useMemo(
    () => moduleCatalog.filter((m) => selectedFeatures.includes(m.key)).length,
    [moduleCatalog, selectedFeatures],
  );
  const selectedCommCount = useMemo(
    () => communicationCatalog.filter((c) => selectedFeatures.includes(c.key)).length,
    [communicationCatalog, selectedFeatures],
  );
  const [customHighlights, setCustomHighlights] = useState<string[]>([]);
  const [highlightDraft, setHighlightDraft] = useState('');

  const [tiers, setTiers] = useState<TierDraft[]>(STANDARD_PRESET_TIERS);
  const [topupPacks, setTopupPacks] = useState<TopupPackDraft[]>(DEFAULT_TOPUP_PACKS);
  const [samplePatients, setSamplePatients] = useState<number>(250);
  const [sampleSmsUsage, setSampleSmsUsage] = useState<number>(800);
  const [sampleEmailUsage, setSampleEmailUsage] = useState<number>(3000);
  const [samplePackCounts, setSamplePackCounts] = useState<Record<number, number>>({});
  const [validationError, setValidationError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (isEditMode && !existingPlan) return;

    const urlModel =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('model')
        : null;
    const initialCreateModel: PlanPricingModel =
      urlModel === 'fixed_monthly_quota' ? 'fixed_monthly_quota' : 'per_patient_tiered';

    const targetKey = isEditMode ? `edit-${existingPlan!.id}` : `create-${initialCreateModel}`;
    if (initializedKeyRef.current === targetKey) return;
    initializedKeyRef.current = targetKey;

    setValidationError(null);
    setServerError(null);

    if (isEditMode && existingPlan) {
      const model: PlanPricingModel =
        existingPlan.pricingModel === 'free_plan'
          ? 'free_plan'
          : existingPlan.pricingModel === 'fixed_monthly_quota'
            ? 'fixed_monthly_quota'
            : 'per_patient_tiered';
      setName(existingPlan.name);
      setPlanCode(existingPlan.planCode ?? '');
      setDescription(existingPlan.description ?? '');
      setTargetType(existingPlan.targetType);
      setPricingModel(model);
      setBillingCycle(
        model === 'fixed_monthly_quota' || model === 'free_plan'
          ? 'monthly'
          : existingPlan.billingCycle,
      );
      setBaseAmount(model === 'free_plan' ? '0' : String(existingPlan.baseAmount));
      setMonthlySmsQuota(
        existingPlan.monthlySmsQuota !== null && existingPlan.monthlySmsQuota !== undefined
          ? String(existingPlan.monthlySmsQuota)
          : '500',
      );
      setMonthlyEmailQuota(
        existingPlan.monthlyEmailQuota !== null && existingPlan.monthlyEmailQuota !== undefined
          ? String(existingPlan.monthlyEmailQuota)
          : '2000',
      );
      setSmsTopupPerUnitPrice(
        existingPlan.smsTopupPerUnitPrice !== null && existingPlan.smsTopupPerUnitPrice !== undefined
          ? String(existingPlan.smsTopupPerUnitPrice)
          : '',
      );
      setEmailTopupPerUnitPrice(
        existingPlan.emailTopupPerUnitPrice !== null &&
          existingPlan.emailTopupPerUnitPrice !== undefined
          ? String(existingPlan.emailTopupPerUnitPrice)
          : '',
      );
      setTrialDays(existingPlan.trialDays !== null ? String(existingPlan.trialDays) : '');
      setSetupFee(existingPlan.setupFee !== null ? String(existingPlan.setupFee) : '');
      setIsRecommended(existingPlan.isRecommended);
      setStatus(existingPlan.status);

      if (existingPlan.targetType === 'individual') {
        setUnlimitedClinics(false);
        setMaxClinics('1');
      } else {
        setUnlimitedClinics(existingPlan.maxClinics === null);
        setMaxClinics(existingPlan.maxClinics !== null ? String(existingPlan.maxClinics) : '5');
      }
      setUnlimitedDoctors(existingPlan.maxDoctors === null);
      setMaxDoctors(existingPlan.maxDoctors !== null ? String(existingPlan.maxDoctors) : '10');

      setSelectedFeatures(normalizePlanFeatureKeys(existingPlan.features));
      setCustomHighlights([...existingPlan.customHighlights]);
      setHighlightDraft('');
      setTiers(
        existingPlan.patientTiers.length > 0
          ? existingPlan.patientTiers.map((t) => ({
              minPatients: String(t.minPatients),
              maxPatients: t.maxPatients !== null ? String(t.maxPatients) : '',
              openEnded: t.maxPatients === null,
              pricePerPatient: String(t.pricePerPatient),
            }))
          : STANDARD_PRESET_TIERS,
      );
      setTopupPacks(
        (existingPlan.topupPacks ?? []).map((p) => ({
          channel: p.channel,
          label: p.label ?? '',
          quantity: String(p.quantity),
          price: String(p.price),
        })),
      );
      const initSms = existingPlan.monthlySmsQuota ?? 500;
      const initEmail = existingPlan.monthlyEmailQuota ?? 2000;
      setSampleSmsUsage(initSms + 250);
      setSampleEmailUsage(initEmail + 1000);
      setSamplePackCounts({});
    } else {
      setName('');
      setPlanCode('');
      setDescription('');
      setTargetType('individual');
      setPricingModel(initialCreateModel);
      setBillingCycle('monthly');
      setBaseAmount(initialCreateModel === 'fixed_monthly_quota' ? '2499' : '1499');
      setMonthlySmsQuota('500');
      setMonthlyEmailQuota('2000');
      setSmsTopupPerUnitPrice('0.25');
      setEmailTopupPerUnitPrice('0.05');
      setTrialDays('14');
      setSetupFee('0');
      setIsRecommended(false);
      setStatus('active');
      setUnlimitedClinics(false);
      setMaxClinics('1');
      setUnlimitedDoctors(false);
      setMaxDoctors('5');
      setSelectedFeatures(
        initialCreateModel === 'fixed_monthly_quota'
          ? [...DEFAULT_SELECTED_FEATURES, 'sms_notifications']
          : DEFAULT_SELECTED_FEATURES,
      );
      setCustomHighlights([]);
      setHighlightDraft('');
      setTiers(STANDARD_PRESET_TIERS);
      setTopupPacks(DEFAULT_TOPUP_PACKS);
      setSampleSmsUsage(750);
      setSampleEmailUsage(3000);
      setSamplePackCounts({});
    }
    setSamplePatients(250);
  }, [isEditMode, existingPlan]);

  const saveMutation = useMutation({
    mutationFn: (payload: PlanMutationPayload) =>
      savePlan(isEditMode && existingPlan ? existingPlan.id : null, payload),
    onSuccess: async (res) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['superadmin-plans'] }),
        ...(planId ? [qc.invalidateQueries({ queryKey: ['superadmin-plan', planId] })] : []),
      ]);
      toast({
        title: isEditMode ? 'Plan updated' : 'Plan created',
        description: res.message,
      });
      setLocation('/plans');
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      setServerError(errorMessage(e, 'Failed to save subscription plan.'));
    },
  });

  const handlePricingModelChange = (next: PlanPricingModel) => {
    setPricingModel(next);
    if (next === 'fixed_monthly_quota') {
      setBillingCycle('monthly');
      if (!selectedFeatures.includes('sms_notifications') && !isEditMode) {
        setSelectedFeatures((prev) =>
          prev.includes('sms_notifications') ? prev : [...prev, 'sms_notifications'],
        );
      }
      if (!selectedFeatures.includes('email_notifications') && !isEditMode) {
        setSelectedFeatures((prev) =>
          prev.includes('email_notifications') ? prev : [...prev, 'email_notifications'],
        );
      }
    }
  };

  const updateTopupPack = (idx: number, patch: Partial<TopupPackDraft>) => {
    setTopupPacks((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  };

  const addTopupPack = (channel: TopupChannel) => {
    setTopupPacks((prev) => [
      ...prev,
      channel === 'sms'
        ? { channel: 'sms', label: '', quantity: '1000', price: '220' }
        : { channel: 'email', label: '', quantity: '5000', price: '199' },
    ]);
  };

  const removeTopupPack = (idx: number) => {
    setTopupPacks((prev) => prev.filter((_, i) => i !== idx));
    setSamplePackCounts({});
  };

  const parsedPacksForPreview = useMemo(() => {
    return topupPacks.map((p) => {
      const qty = Number.parseInt(p.quantity, 10);
      const price = Number.parseFloat(p.price);
      return {
        channel: p.channel,
        label: p.label.trim() || null,
        quantity: Number.isFinite(qty) && qty >= 1 ? qty : 0,
        price: Number.isFinite(price) && price >= 0 ? price : 0,
      };
    });
  }, [topupPacks]);

  const liveFixedEstimate = useMemo(() => {
    const parsedBase = Number.parseFloat(baseAmount) || 0;
    const smsQuota = Number.parseInt(monthlySmsQuota, 10) || 0;
    const emailQuota = Number.parseInt(monthlyEmailQuota, 10) || 0;
    const smsRate =
      smsTopupPerUnitPrice.trim() === '' ? null : Number.parseFloat(smsTopupPerUnitPrice);
    const emailRate =
      emailTopupPerUnitPrice.trim() === '' ? null : Number.parseFloat(emailTopupPerUnitPrice);
    return calculateFixedMonthlyEstimate({
      fixedMonthlyPrice: parsedBase,
      monthlySmsQuota: smsQuota,
      monthlyEmailQuota: emailQuota,
      projectedSms: sampleSmsUsage,
      projectedEmail: sampleEmailUsage,
      smsTopupPerUnitPrice: smsRate !== null && Number.isFinite(smsRate) ? smsRate : null,
      emailTopupPerUnitPrice: emailRate !== null && Number.isFinite(emailRate) ? emailRate : null,
      topupPacks: parsedPacksForPreview,
      selectedPackCounts: samplePackCounts,
    });
  }, [
    baseAmount,
    monthlySmsQuota,
    monthlyEmailQuota,
    sampleSmsUsage,
    sampleEmailUsage,
    smsTopupPerUnitPrice,
    emailTopupPerUnitPrice,
    parsedPacksForPreview,
    samplePackCounts,
  ]);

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
      const nextRate = Number.isFinite(lastRate)
        ? Math.max(0.5, Math.round((lastRate - 0.5) * 100) / 100)
        : 1.5;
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
        const maxP =
          t.openEnded || t.maxPatients.trim() === '' ? null : Number.parseInt(t.maxPatients, 10);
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

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setServerError(null);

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

    if (pricingModel === 'free_plan') {
      saveMutation.mutate({
        name: trimmedName,
        planCode: planCode.trim() || null,
        description: description.trim() || null,
        targetType,
        pricingModel: 'free_plan',
        billingCycle: 'monthly',
        baseAmount: 0,
        monthlySmsQuota: null,
        monthlyEmailQuota: null,
        smsTopupPerUnitPrice: null,
        emailTopupPerUnitPrice: null,
        trialDays: parsedTrial ?? 30,
        setupFee: 0,
        maxClinics: resolvedMaxClinics,
        maxDoctors: resolvedMaxDoctors,
        features: selectedFeatures,
        customHighlights,
        isRecommended: false,
        status,
        patientTiers: [],
        topupPacks: [],
      });
      return;
    }

    if (pricingModel === 'fixed_monthly_quota') {
      const parsedSmsQuota = Number.parseInt(monthlySmsQuota, 10);
      if (monthlySmsQuota.trim() === '' || !Number.isFinite(parsedSmsQuota) || parsedSmsQuota < 0) {
        setValidationError('Included monthly SMS quota must be 0 or greater.');
        return;
      }

      const parsedEmailQuota = Number.parseInt(monthlyEmailQuota, 10);
      if (
        monthlyEmailQuota.trim() === '' ||
        !Number.isFinite(parsedEmailQuota) ||
        parsedEmailQuota < 0
      ) {
        setValidationError('Included monthly Email quota must be 0 or greater.');
        return;
      }

      const parsedSmsRate =
        smsTopupPerUnitPrice.trim() === '' ? null : Number.parseFloat(smsTopupPerUnitPrice);
      if (parsedSmsRate !== null && (!Number.isFinite(parsedSmsRate) || parsedSmsRate < 0)) {
        setValidationError('Per-SMS top-up rate must be ₹0 or greater.');
        return;
      }

      const parsedEmailRate =
        emailTopupPerUnitPrice.trim() === '' ? null : Number.parseFloat(emailTopupPerUnitPrice);
      if (parsedEmailRate !== null && (!Number.isFinite(parsedEmailRate) || parsedEmailRate < 0)) {
        setValidationError('Per-Email top-up rate must be ₹0 or greater.');
        return;
      }

      const normalizedPacks: Array<{
        channel: TopupChannel;
        label: string | null;
        quantity: number;
        price: number;
      }> = [];

      for (let i = 0; i < topupPacks.length; i++) {
        const pack = topupPacks[i];
        const packNum = i + 1;
        const qty = Number.parseInt(pack.quantity, 10);
        const price = Number.parseFloat(pack.price);
        if (!Number.isFinite(qty) || qty < 1) {
          setValidationError(
            `${pack.channel.toUpperCase()} top-up pack #${packNum}: quantity must be at least 1.`,
          );
          return;
        }
        if (!Number.isFinite(price) || price < 0) {
          setValidationError(
            `${pack.channel.toUpperCase()} top-up pack #${packNum}: price must be ₹0 or greater.`,
          );
          return;
        }
        normalizedPacks.push({
          channel: pack.channel,
          label: pack.label.trim() || null,
          quantity: qty,
          price: Math.round(price * 100) / 100,
        });
      }

      saveMutation.mutate({
        name: trimmedName,
        planCode: planCode.trim() || null,
        description: description.trim() || null,
        targetType,
        pricingModel: 'fixed_monthly_quota',
        billingCycle: 'monthly',
        baseAmount: Math.round(parsedBase * 100) / 100,
        monthlySmsQuota: parsedSmsQuota,
        monthlyEmailQuota: parsedEmailQuota,
        smsTopupPerUnitPrice:
          parsedSmsRate !== null ? Math.round(parsedSmsRate * 10000) / 10000 : null,
        emailTopupPerUnitPrice:
          parsedEmailRate !== null ? Math.round(parsedEmailRate * 10000) / 10000 : null,
        trialDays: parsedTrial,
        setupFee: parsedSetup !== null ? Math.round(parsedSetup * 100) / 100 : null,
        maxClinics: resolvedMaxClinics,
        maxDoctors: resolvedMaxDoctors,
        features: selectedFeatures,
        customHighlights,
        isRecommended,
        status,
        patientTiers: [],
        topupPacks: normalizedPacks,
      });
      return;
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

    saveMutation.mutate({
      name: trimmedName,
      planCode: planCode.trim() || null,
      description: description.trim() || null,
      targetType,
      pricingModel: 'per_patient_tiered',
      billingCycle,
      baseAmount: Math.round(parsedBase * 100) / 100,
      monthlySmsQuota: null,
      monthlyEmailQuota: null,
      smsTopupPerUnitPrice: null,
      emailTopupPerUnitPrice: null,
      trialDays: parsedTrial,
      setupFee: parsedSetup !== null ? Math.round(parsedSetup * 100) / 100 : null,
      maxClinics: resolvedMaxClinics,
      maxDoctors: resolvedMaxDoctors,
      features: selectedFeatures,
      customHighlights,
      isRecommended,
      status,
      patientTiers: normalizedTiers,
      topupPacks: [],
    });
  };

  const backButton = (
    <div className="mb-4">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setLocation('/plans')}
        className="h-8 rounded-lg text-xs"
        data-testid="button-back-plans"
      >
        <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
        Back to Plans
      </Button>
    </div>
  );

  // Edit mode loading state
  if (isEditMode && planQuery.isLoading) {
    return (
      <div>
        {backButton}
        <div className="space-y-4" data-testid="plan-editor-loading">
          <Skeleton className="h-10 w-72 rounded-xl" />
          <Panel>
            <div className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-3">
                <Skeleton className="h-10 sm:col-span-2 rounded-xl" />
                <Skeleton className="h-10 rounded-xl" />
              </div>
              <Skeleton className="h-32 w-full rounded-2xl" />
              <Skeleton className="h-52 w-full rounded-2xl" />
              <Skeleton className="h-60 w-full rounded-2xl" />
            </div>
          </Panel>
        </div>
      </div>
    );
  }

  // Edit mode error / 404 state
  if (isEditMode && (planQuery.isError || !existingPlan)) {
    const errStatus = (planQuery.error as { status?: number } | null)?.status;
    if (errStatus === 404 || (!planQuery.isError && !existingPlan)) {
      return (
        <div>
          {backButton}
          <Panel>
            <EmptyState
              icon={<CreditCard className="h-5 w-5" />}
              title="Subscription plan not found"
              description="The subscription plan you are trying to edit does not exist or may have been removed."
            />
          </Panel>
        </div>
      );
    }
    return (
      <div>
        {backButton}
        <Panel>
          <ErrorState
            message={errorMessage(planQuery.error, 'Failed to load subscription plan.')}
            onRetry={() => planQuery.refetch()}
          />
        </Panel>
      </div>
    );
  }

  const displayError = validationError || serverError;
  const isSaving = saveMutation.isPending;

  return (
    <div>
      {backButton}

      <PageHeader
        eyebrow="Commercial SaaS Pricing · Plans"
        title={
          isEditMode
            ? `Edit Plan — ${existingPlan?.name}`
            : pricingModel === 'fixed_monthly_quota'
              ? 'Create Fixed Monthly Plan'
              : 'Create Subscription Plan'
        }
        description={
          pricingModel === 'free_plan'
            ? 'Review or update the built-in Free Plan description, displayed accessible DigiQ modules, communication channels, and trial highlights.'
            : pricingModel === 'fixed_monthly_quota'
              ? 'Configure a predictable monthly INR subscription with included monthly SMS & Email quotas and configurable top-up packs and per-unit rates.'
              : 'Configure SaaS base pricing, clinic and doctor limits, DigiQ module access, and tiered monthly per-patient slabs.'
        }
      />

      <form onSubmit={handleSubmit} className="space-y-6">
        {displayError && (
          <div
            className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
            role="alert"
            data-testid="alert-plan-form-error"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{displayError}</span>
          </div>
        )}

        {/* Section 1: Plan Identity & Pricing Basics */}
        <Panel
          title="1. Plan Identity & Pricing Basics"
          subtitle="Core commercial identity, target clinic segment, and base INR pricing"
          bodyClass="p-5"
          actions={
            <div className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-1.5">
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
          }
        >
          {/* Pricing Model Selector */}
          <div className="mb-5">
            <Label className="mb-2 block text-xs font-semibold text-[#455E87]">
              Pricing Model *
            </Label>
            {pricingModel === 'free_plan' ? (
              <div
                className="flex items-start gap-3 rounded-xl border border-emerald-300 bg-emerald-50/70 p-3.5"
                data-testid="locked-pricing-model-free-plan"
              >
                <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-emerald-600 text-white">
                  <Gift className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
                    <span>Built-in Free Plan (₹0 · 30-Day Free Trial)</span>
                    <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                      System Tier
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-emerald-800/90">
                    Automatically assigned to every newly registered clinic. Pricing is locked at ₹0 with no paid patient tiers or monthly quota charges. You can update the displayed description, accessible modules, communication channels, and highlights below.
                  </p>
                </div>
              </div>
            ) : (
            <div className="grid gap-3 sm:grid-cols-2" data-testid="pricing-model-selector">
              <button
                type="button"
                onClick={() => handlePricingModelChange('per_patient_tiered')}
                data-testid="button-model-per-patient-tiered"
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                  pricingModel === 'per_patient_tiered'
                    ? 'border-[#315CEB] bg-[#EAF0FE]/60 shadow-sm ring-1 ring-[#315CEB]/20'
                    : 'border-[#DCE6F7] bg-white hover:border-[#BFD2F5]'
                }`}
              >
                <span
                  className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
                    pricingModel === 'per_patient_tiered'
                      ? 'bg-[#172C83] text-white'
                      : 'bg-[#F1F5FB] text-[#5A6B89]'
                  }`}
                >
                  <Calculator className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                    <span>Per-Patient Tiered</span>
                    {pricingModel === 'per_patient_tiered' && (
                      <span className="rounded-full bg-[#172C83] px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                        Selected
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#5A6B89]">
                    Base subscription fee (monthly, quarterly, or yearly) plus monthly per-patient volume slabs.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handlePricingModelChange('fixed_monthly_quota')}
                data-testid="button-model-fixed-monthly-quota"
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                  pricingModel === 'fixed_monthly_quota'
                    ? 'border-[#0B8E9B] bg-[#E8FAFC]/70 shadow-sm ring-1 ring-[#0B8E9B]/20'
                    : 'border-[#DCE6F7] bg-white hover:border-[#BFD2F5]'
                }`}
              >
                <span
                  className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
                    pricingModel === 'fixed_monthly_quota'
                      ? 'bg-[#0B8E9B] text-white'
                      : 'bg-[#F1F5FB] text-[#5A6B89]'
                  }`}
                >
                  <MessageSquare className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                    <span>Fixed Monthly (SMS &amp; Email Quotas)</span>
                    {pricingModel === 'fixed_monthly_quota' && (
                      <span className="rounded-full bg-[#0B8E9B] px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                        Selected
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#5A6B89]">
                    Fixed per-month INR price with included monthly SMS &amp; Email quotas plus top-up packs and per-unit rates.
                  </p>
                </div>
              </button>
            </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="plan-name" className="text-xs font-semibold text-[#455E87]">
                Plan Name *
              </Label>
              <Input
                id="plan-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  pricingModel === 'fixed_monthly_quota'
                    ? 'e.g., Fixed Monthly Clinic Essentials'
                    : 'e.g., Clinic Growth'
                }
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
                placeholder={
                  pricingModel === 'fixed_monthly_quota'
                    ? 'e.g., DIGIQ-FIXED-MO'
                    : 'e.g., DIGIQ-GROWTH'
                }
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
                  <SelectItem value="both">Both (Individual &amp; Group)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="plan-cycle" className="text-xs font-semibold text-[#455E87]">
                Billing Cycle *
              </Label>
              {pricingModel === 'free_plan' ? (
                <div
                  className="flex h-10 items-center justify-between rounded-xl border border-dashed border-emerald-400/60 bg-emerald-50/50 px-3 text-xs font-semibold text-emerald-800"
                  data-testid="locked-billing-cycle-free"
                >
                  <span>30-Day Trial</span>
                  <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-300/60">
                    Free Plan
                  </span>
                </div>
              ) : pricingModel === 'fixed_monthly_quota' ? (
                <div
                  className="flex h-10 items-center justify-between rounded-xl border border-dashed border-[#0B8E9B]/50 bg-[#E8FAFC]/50 px-3 text-xs font-semibold text-[#0A7D8C]"
                  data-testid="locked-billing-cycle-monthly"
                >
                  <span>Monthly</span>
                  <span className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold text-[#0B8E9B] ring-1 ring-[#0B8E9B]/20">
                    Fixed Monthly
                  </span>
                </div>
              ) : (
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
              )}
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
                {pricingModel === 'free_plan'
                  ? 'Free Plan Price (₹ INR)'
                  : pricingModel === 'fixed_monthly_quota'
                    ? 'Fixed Monthly Price (₹ INR) *'
                    : 'Base Subscription Amount (₹ INR) *'}
              </Label>
              <Input
                id="plan-base-amount"
                type="number"
                min="0"
                step="0.01"
                value={pricingModel === 'free_plan' ? '0' : baseAmount}
                onChange={(e) => setBaseAmount(e.target.value)}
                disabled={pricingModel === 'free_plan'}
                className="h-10 rounded-xl bg-white font-mono disabled:bg-emerald-50/50 disabled:text-emerald-800"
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
                value={pricingModel === 'free_plan' ? '0' : setupFee}
                onChange={(e) => setSetupFee(e.target.value)}
                disabled={pricingModel === 'free_plan'}
                placeholder="0"
                className="h-10 rounded-xl bg-white font-mono disabled:bg-emerald-50/50 disabled:text-emerald-800"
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
        </Panel>

        {/* Section 2: Capacity Limits & DigiQ Modules */}
        <Panel
          title="2. Capacity Limits & DigiQ Module Entitlements"
          subtitle="Control clinic/branch caps, doctor limits, and included DigiQ platform modules"
          bodyClass="p-5"
        >
          <div className="mb-5 grid gap-4 sm:grid-cols-2">
            {/* Clinics limit */}
            <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-4">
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
                <div className="flex h-9 items-center rounded-lg border border-dashed border-[#CBD5E1] bg-white px-3 text-xs text-[#5A6B89]">
                  1 clinic (Individual plan limit)
                </div>
              ) : unlimitedClinics ? (
                <div className="flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 text-xs font-semibold text-emerald-700">
                  <InfinityIcon className="h-4 w-4" />
                  Unlimited clinics &amp; branches
                </div>
              ) : (
                <Input
                  type="number"
                  min="1"
                  value={maxClinics}
                  onChange={(e) => setMaxClinics(e.target.value)}
                  className="h-9 rounded-lg bg-white font-mono"
                  data-testid="input-max-clinics"
                />
              )}
            </div>

            {/* Doctors limit */}
            <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-4">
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
                  className="h-9 rounded-lg bg-white font-mono"
                  data-testid="input-max-doctors"
                />
              )}
            </div>
          </div>

          {/* Communication Channels (SMS, WABA, Email) */}
          <div className="mb-6 rounded-xl border border-[#D5E3F8] bg-[#F8FAFE]/80 p-4" data-testid="plan-communication-channels-section">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <Label className="flex items-center gap-1.5 text-xs font-bold text-[#172B4D]">
                  <Radio className="h-3.5 w-3.5 text-[#0B8E9B]" />
                  Communication Channels ({selectedCommCount}/{communicationCatalog.length})
                </Label>
                <p className="mt-0.5 text-[11px] text-[#5A6B89]">
                  Independently activate or deactivate SMS, WABA (WhatsApp), and Email for this plan.
                </p>
              </div>
              <div className="flex gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 rounded-lg px-2.5 text-[11px] text-[#315CEB]"
                  onClick={() =>
                    setSelectedFeatures((prev) => {
                      const nonComm = prev.filter((k) => !communicationKeySet.has(k));
                      return [...nonComm, ...communicationCatalog.map((c) => c.key)];
                    })
                  }
                  data-testid="button-comm-enable-all"
                >
                  Enable All
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 rounded-lg px-2.5 text-[11px] text-[#718096]"
                  onClick={() =>
                    setSelectedFeatures((prev) => prev.filter((k) => !communicationKeySet.has(k)))
                  }
                  data-testid="button-comm-disable-all"
                >
                  Disable All
                </Button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              {communicationCatalog.map((channel) => {
                const active = selectedFeatures.includes(channel.key);
                const ChannelIcon =
                  channel.key === 'sms_notifications'
                    ? MessageSquare
                    : channel.key === 'waba_notifications'
                      ? MessageCircle
                      : Mail;
                return (
                  <div
                    key={channel.key}
                    data-testid={`channel-card-${channel.key}`}
                    className={`flex flex-col justify-between rounded-xl border p-3.5 transition-all ${
                      active
                        ? 'border-[#315CEB] bg-white shadow-sm ring-1 ring-[#315CEB]/15'
                        : 'border-[#E2EAF6] bg-white/80'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
                            active
                              ? 'bg-[#EAF0FE] text-[#315CEB]'
                              : 'bg-[#F1F5F9] text-[#64748B]'
                          }`}
                        >
                          <ChannelIcon className="h-4 w-4" />
                        </span>
                        <div>
                          <div className="text-xs font-bold text-[#172B4D]">{channel.label}</div>
                          <span
                            className={`mt-0.5 inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                              active
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {active ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                      </div>
                      <Switch
                        checked={active}
                        onCheckedChange={() => toggleFeature(channel.key)}
                        aria-label={`Toggle ${channel.label}`}
                        data-testid={`toggle-feature-${channel.key}`}
                      />
                    </div>
                    <p className="mt-2.5 text-[11px] leading-snug text-[#64748B]">
                      {channel.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Module checkboxes */}
          <div className="mb-2.5 flex items-center justify-between">
            <Label className="text-xs font-semibold text-[#455E87]">
              Included DigiQ Modules ({selectedModuleCount}/{moduleCatalog.length})
            </Label>
            <div className="flex gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 rounded-lg px-2.5 text-[11px] text-[#315CEB]"
                onClick={() =>
                  setSelectedFeatures((prev) => {
                    const commSelected = prev.filter((k) => communicationKeySet.has(k));
                    return [...moduleCatalog.map((f) => f.key), ...commSelected];
                  })
                }
                data-testid="button-modules-select-all"
              >
                Select All
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 rounded-lg px-2.5 text-[11px] text-[#718096]"
                onClick={() =>
                  setSelectedFeatures((prev) => {
                    const commSelected = prev.filter((k) => communicationKeySet.has(k));
                    return [
                      'queue_token_management',
                      'online_qr_booking',
                      'doctor_portal_scheduling',
                      'patient_portal',
                      ...commSelected,
                    ];
                  })
                }
                data-testid="button-modules-core-only"
              >
                Core Only
              </Button>
            </div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {moduleCatalog.map((feat) => {
              const active = selectedFeatures.includes(feat.key);
              return (
                <button
                  key={feat.key}
                  type="button"
                  onClick={() => toggleFeature(feat.key)}
                  data-testid={`toggle-feature-${feat.key}`}
                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-all ${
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
          <div className="mt-5">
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
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {customHighlights.map((item, idx) => (
                  <span
                    key={`${item}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#D5E3F8] bg-[#F8FAFE] px-2.5 py-1 text-[11px] font-medium text-[#172B4D]"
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
        </Panel>

        {/* Section 3: Pricing Model-Specific Configuration */}
        {pricingModel === 'free_plan' ? null : pricingModel === 'fixed_monthly_quota' ? (
          <Panel
            title="3. Monthly SMS & Email Quotas and Top-Up Pricing *"
            subtitle="Define included monthly SMS and Email allowances, optional per-unit overage rates, and fixed top-up packs"
            bodyClass="p-5"
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 rounded-lg bg-white text-[11px]"
                onClick={() => setTopupPacks(DEFAULT_TOPUP_PACKS)}
                data-testid="button-preset-topup-packs"
              >
                Load Starter Top-Up Packs
              </Button>
            }
          >
            {/* Monthly Included Quotas & Per-Unit Rates */}
            <div className="grid gap-4 sm:grid-cols-2">
              {/* SMS Quota + Rate */}
              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/75 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#EAF0FE] text-[#315CEB]">
                    <MessageSquare className="h-3.5 w-3.5" />
                  </span>
                  SMS Monthly Allowance &amp; Rate
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="plan-monthly-sms-quota" className="text-[11px] font-semibold text-[#455E87]">
                      Included SMS / Month *
                    </Label>
                    <Input
                      id="plan-monthly-sms-quota"
                      type="number"
                      min="0"
                      step="1"
                      value={monthlySmsQuota}
                      onChange={(e) => setMonthlySmsQuota(e.target.value)}
                      className="h-9 rounded-lg bg-white font-mono text-xs"
                      required
                      data-testid="input-monthly-sms-quota"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-sms-topup-rate" className="text-[11px] font-semibold text-[#455E87]">
                      Extra Rate (₹ / SMS, Optional)
                    </Label>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#718096]">
                        ₹
                      </span>
                      <Input
                        id="plan-sms-topup-rate"
                        type="number"
                        min="0"
                        step="0.01"
                        value={smsTopupPerUnitPrice}
                        onChange={(e) => setSmsTopupPerUnitPrice(e.target.value)}
                        placeholder="e.g., 0.25"
                        className="h-9 rounded-lg bg-white pl-6 font-mono text-xs"
                        data-testid="input-sms-topup-rate"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Email Quota + Rate */}
              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/75 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-[#172B4D]">
                  <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#E3F8FA] text-[#0B8E9B]">
                    <Mail className="h-3.5 w-3.5" />
                  </span>
                  Email Monthly Allowance &amp; Rate
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="plan-monthly-email-quota" className="text-[11px] font-semibold text-[#455E87]">
                      Included Emails / Month *
                    </Label>
                    <Input
                      id="plan-monthly-email-quota"
                      type="number"
                      min="0"
                      step="1"
                      value={monthlyEmailQuota}
                      onChange={(e) => setMonthlyEmailQuota(e.target.value)}
                      className="h-9 rounded-lg bg-white font-mono text-xs"
                      required
                      data-testid="input-monthly-email-quota"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-email-topup-rate" className="text-[11px] font-semibold text-[#455E87]">
                      Extra Rate (₹ / Email, Optional)
                    </Label>
                    <div className="relative">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#718096]">
                        ₹
                      </span>
                      <Input
                        id="plan-email-topup-rate"
                        type="number"
                        min="0"
                        step="0.01"
                        value={emailTopupPerUnitPrice}
                        onChange={(e) => setEmailTopupPerUnitPrice(e.target.value)}
                        placeholder="e.g., 0.05"
                        className="h-9 rounded-lg bg-white pl-6 font-mono text-xs"
                        data-testid="input-email-topup-rate"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Dynamic Fixed Top-Up Packs */}
            <div className="mt-5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Label className="text-xs font-bold text-[#172B4D]">
                    Fixed SMS &amp; Email Top-Up Packs (Optional)
                  </Label>
                  <p className="text-[11px] text-[#5A6B89]">
                    Offer prepaid top-up bundles clinics can add when usage exceeds their monthly allowance.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => addTopupPack('sms')}
                    className="h-8 rounded-xl bg-white text-xs text-[#172C83]"
                    data-testid="button-add-sms-pack"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    Add SMS Pack
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => addTopupPack('email')}
                    className="h-8 rounded-xl bg-white text-xs text-[#0B8E9B]"
                    data-testid="button-add-email-pack"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    Add Email Pack
                  </Button>
                </div>
              </div>

              {topupPacks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFE]/50 px-4 py-5 text-center text-xs text-[#5A6B89]">
                  No fixed top-up packs configured. Use the buttons above to add SMS or Email top-up packs, or rely on per-unit overage rates.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="hidden grid-cols-12 gap-2 px-2 text-[10px] font-bold uppercase tracking-wider text-[#718096] sm:grid">
                    <div className="col-span-2">Channel</div>
                    <div className="col-span-3">Pack Label (Optional)</div>
                    <div className="col-span-2">Quantity</div>
                    <div className="col-span-2">Pack Price (₹)</div>
                    <div className="col-span-2">Effective Rate</div>
                    <div className="col-span-1 text-right">Action</div>
                  </div>
                  {topupPacks.map((pack, idx) => {
                    const qtyNum = Number.parseInt(pack.quantity, 10);
                    const priceNum = Number.parseFloat(pack.price);
                    const effectiveRate =
                      Number.isFinite(qtyNum) && qtyNum > 0 && Number.isFinite(priceNum) && priceNum >= 0
                        ? priceNum / qtyNum
                        : null;
                    return (
                      <div
                        key={idx}
                        data-testid={`topup-pack-row-${idx}`}
                        className="grid grid-cols-1 gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-2.5 sm:grid-cols-12 sm:items-center"
                      >
                        <div className="sm:col-span-2">
                          <Select
                            value={pack.channel}
                            onValueChange={(v) => updateTopupPack(idx, { channel: v as TopupChannel })}
                          >
                            <SelectTrigger
                              className="h-9 rounded-lg bg-white text-xs font-semibold"
                              data-testid={`select-pack-channel-${idx}`}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="sms">SMS</SelectItem>
                              <SelectItem value="email">Email</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="sm:col-span-3">
                          <Input
                            value={pack.label}
                            onChange={(e) => updateTopupPack(idx, { label: e.target.value })}
                            placeholder={pack.channel === 'sms' ? 'e.g., 500 SMS Pack' : 'e.g., 5K Email Pack'}
                            className="h-9 rounded-lg bg-white text-xs"
                            data-testid={`input-pack-label-${idx}`}
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <Input
                            type="number"
                            min="1"
                            step="1"
                            value={pack.quantity}
                            onChange={(e) => updateTopupPack(idx, { quantity: e.target.value })}
                            placeholder="Qty"
                            className="h-9 rounded-lg bg-white font-mono text-xs"
                            data-testid={`input-pack-quantity-${idx}`}
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <div className="relative">
                            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#718096]">
                              ₹
                            </span>
                            <Input
                              type="number"
                              min="0"
                              step="0.01"
                              value={pack.price}
                              onChange={(e) => updateTopupPack(idx, { price: e.target.value })}
                              placeholder="Price"
                              className="h-9 rounded-lg bg-white pl-6 font-mono text-xs"
                              data-testid={`input-pack-price-${idx}`}
                            />
                          </div>
                        </div>

                        <div className="sm:col-span-2">
                          <span className="inline-flex rounded-md bg-white px-2 py-1 font-mono text-[11px] font-semibold text-[#455E87] ring-1 ring-[#E2EAF6]">
                            {effectiveRate !== null
                              ? `${formatUnitRateInr(effectiveRate)}/${pack.channel === 'sms' ? 'SMS' : 'email'}`
                              : '—'}
                          </span>
                        </div>

                        <div className="flex justify-end sm:col-span-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeTopupPack(idx)}
                            className="h-8 rounded-lg text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                            data-testid={`button-remove-pack-${idx}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Live Fixed Monthly Cost & Top-Up Preview */}
            <div
              className="mt-5 rounded-xl border border-[#BFEAEF] bg-gradient-to-br from-[#F0FBFD] to-white p-4"
              data-testid="plan-form-fixed-live-estimator"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-[#172C83]">
                  <Calculator className="h-4 w-4 text-[#0B8E9B]" />
                  Live Monthly Cost &amp; Top-Up Preview
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <label className="flex items-center gap-1.5 font-semibold text-[#455E87]">
                    <span>SMS / mo:</span>
                    <Input
                      type="number"
                      min="0"
                      value={sampleSmsUsage}
                      onChange={(e) =>
                        setSampleSmsUsage(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                      }
                      className="h-7 w-20 rounded-lg bg-white px-2 font-mono text-[11px]"
                      aria-label="Sample monthly SMS usage"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 font-semibold text-[#455E87]">
                    <span>Emails / mo:</span>
                    <Input
                      type="number"
                      min="0"
                      value={sampleEmailUsage}
                      onChange={(e) =>
                        setSampleEmailUsage(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                      }
                      className="h-7 w-24 rounded-lg bg-white px-2 font-mono text-[11px]"
                      aria-label="Sample monthly Email usage"
                    />
                  </label>
                </div>
              </div>

              {parsedPacksForPreview.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-[#5A6B89]">Add Top-Up Packs:</span>
                  {parsedPacksForPreview.map((pack, idx) => {
                    const count = samplePackCounts[idx] ?? 0;
                    return (
                      <div
                        key={idx}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#DCE6F7] bg-white px-2 py-1 text-[11px]"
                      >
                        <span className="font-semibold text-[#172B4D]">
                          +{pack.quantity.toLocaleString('en-IN')} {pack.channel === 'sms' ? 'SMS' : 'Email'}
                        </span>
                        <span className="font-mono text-[#5A6B89]">({formatInr(pack.price)})</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSamplePackCounts((prev) => ({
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
                            setSamplePackCounts((prev) => ({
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

              <div className="mt-3 grid gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-white/90 px-3 py-2.5 ring-1 ring-[#E6ECF7]">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                    Fixed Monthly
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-[#172B4D]">
                    {formatInr(liveFixedEstimate.fixedMonthlyPrice)}
                  </div>
                </div>
                <div className="rounded-lg bg-white/90 px-3 py-2.5 ring-1 ring-[#E6ECF7]">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                    SMS Top-Up ({liveFixedEstimate.sms.rawOverage.toLocaleString('en-IN')} extra)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-[#315CEB]">
                    {formatInr(liveFixedEstimate.sms.channelExtraCost, 2)}
                  </div>
                </div>
                <div className="rounded-lg bg-white/90 px-3 py-2.5 ring-1 ring-[#E6ECF7]">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                    Email Top-Up ({liveFixedEstimate.email.rawOverage.toLocaleString('en-IN')} extra)
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-[#0B8E9B]">
                    {formatInr(liveFixedEstimate.email.channelExtraCost, 2)}
                  </div>
                </div>
                <div className="rounded-lg bg-[#172C83] px-3 py-2.5 text-white">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-200">
                    Est. Monthly Total
                  </div>
                  <div
                    className="mt-0.5 font-mono text-sm font-bold"
                    data-testid="text-fixed-live-estimate-total"
                  >
                    {formatInr(liveFixedEstimate.totalMonthlyEstimate, 2)}
                  </div>
                </div>
              </div>
            </div>
          </Panel>
        ) : (
        <Panel
          title="3. Monthly Per-Patient Pricing Tiers *"
          subtitle="Define ascending, non-overlapping patient volume slabs billed in ₹ per patient each month"
          bodyClass="p-5"
          actions={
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
          }
        >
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
                  className="grid grid-cols-1 gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-2.5 sm:grid-cols-12 sm:items-center"
                  data-testid={`tier-row-${idx}`}
                >
                  <div className="sm:col-span-3">
                    <Label className="mb-1 block text-[10px] text-[#718096] sm:hidden">Min Patients</Label>
                    <Input
                      type="number"
                      min="1"
                      value={row.minPatients}
                      onChange={(e) => updateTier(idx, { minPatients: e.target.value })}
                      className="h-9 rounded-lg bg-white font-mono text-xs"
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
                        className="h-9 rounded-lg bg-white font-mono text-xs"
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
                        className="h-9 rounded-lg bg-white pl-6 font-mono text-xs"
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

          <div className="mt-3">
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
            className="mt-5 rounded-xl border border-[#C9DCFA] bg-gradient-to-br from-[#F2F7FF] to-white p-4"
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
                  onChange={(e) =>
                    setSamplePatients(Math.max(0, Number.parseInt(e.target.value || '0', 10) || 0))
                  }
                  className="h-7 w-20 rounded-lg bg-white px-2 font-mono text-[11px]"
                  aria-label="Sample monthly patients"
                />
              </div>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg bg-white/90 px-3 py-2.5 ring-1 ring-[#E6ECF7]">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                  Base (Monthly Eq.)
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold text-[#172B4D]">
                  {formatInr(liveEstimate.monthlyBaseEquivalent)}
                </div>
              </div>
              <div className="rounded-lg bg-white/90 px-3 py-2.5 ring-1 ring-[#E6ECF7]">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">
                  Tiered Usage ({samplePatients.toLocaleString('en-IN')} pts)
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold text-[#0B8E9B]">
                  {formatInr(liveEstimate.variablePatientCost)}
                </div>
              </div>
              <div className="rounded-lg bg-[#172C83] px-3 py-2.5 text-white">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-200">
                  Est. Monthly Total
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold" data-testid="text-live-estimate-total">
                  {formatInr(liveEstimate.totalMonthlyEstimate)}
                </div>
              </div>
            </div>
          </div>
        </Panel>
        )}

        {/* Bottom Action Bar */}
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2.5 rounded-2xl border border-[#DCE6F7] bg-white/95 px-5 py-3.5 shadow-sm backdrop-blur-md">
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/plans')}
            disabled={isSaving}
            className="rounded-xl"
            data-testid="button-cancel-plan"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isSaving}
            className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
            data-testid="button-save-plan"
          >
            {isSaving ? 'Saving…' : isEditMode ? 'Save Plan Changes' : 'Create Subscription Plan'}
          </Button>
        </div>
      </form>
    </div>
  );
}
