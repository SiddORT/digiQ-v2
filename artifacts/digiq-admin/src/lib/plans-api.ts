import { adminApiUrl } from '@/lib/auth';

export type PlanTargetType = 'individual' | 'group' | 'both';
export type PlanPricingModel = 'free_plan' | 'per_patient_tiered' | 'fixed_monthly_quota';
export type TopupChannel = 'sms' | 'email';
export type PlanBillingCycle = 'monthly' | 'quarterly' | 'yearly';
export type PlanStatus = 'active' | 'inactive';

export interface PatientTier {
  id?: string;
  tierOrder?: number;
  minPatients: number;
  maxPatients: number | null;
  pricePerPatient: number;
}

export interface TopupPack {
  id?: string;
  channel: TopupChannel;
  packOrder?: number;
  label: string | null;
  quantity: number;
  price: number;
}

export type FeatureCategory = 'module' | 'communication';

export interface FeatureCatalogItem {
  key: string;
  label: string;
  description: string;
  category?: FeatureCategory;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  planCode: string | null;
  description: string | null;
  targetType: PlanTargetType;
  pricingModel: PlanPricingModel;
  billingCycle: PlanBillingCycle;
  currency: string;
  baseAmount: number;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  smsTopupPerUnitPrice: number | null;
  emailTopupPerUnitPrice: number | null;
  trialDays: number | null;
  setupFee: number | null;
  maxClinics: number | null;
  maxDoctors: number | null;
  features: string[];
  customHighlights: string[];
  isRecommended: boolean;
  displayOrder: number;
  status: PlanStatus;
  patientTiers: PatientTier[];
  topupPacks: TopupPack[];
  createdAt: string;
  updatedAt: string;
}

export interface PlanListResponse {
  items: SubscriptionPlan[];
  total: number;
  summary: {
    total: number;
    active: number;
    inactive: number;
    groupEligible: number;
    fixedMonthly?: number;
    perPatientTiered?: number;
    freePlan?: number;
  };
  featureCatalog: FeatureCatalogItem[];
}

export interface PlanMutationPayload {
  name: string;
  planCode: string | null;
  description: string | null;
  targetType: PlanTargetType;
  pricingModel: PlanPricingModel;
  billingCycle: PlanBillingCycle;
  baseAmount: number;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  smsTopupPerUnitPrice: number | null;
  emailTopupPerUnitPrice: number | null;
  trialDays: number | null;
  setupFee: number | null;
  maxClinics: number | null;
  maxDoctors: number | null;
  features: string[];
  customHighlights: string[];
  isRecommended: boolean;
  displayOrder?: number | null;
  status: PlanStatus;
  patientTiers: Array<{
    minPatients: number;
    maxPatients: number | null;
    pricePerPatient: number;
  }>;
  topupPacks: Array<{
    channel: TopupChannel;
    label: string | null;
    quantity: number;
    price: number;
  }>;
}

export const COMMUNICATION_CHANNEL_KEYS = [
  'sms_notifications',
  'waba_notifications',
  'email_notifications',
] as const;

const COMMUNICATION_CHANNEL_KEY_SET = new Set<string>(COMMUNICATION_CHANNEL_KEYS);

export const DEFAULT_FEATURE_CATALOG: FeatureCatalogItem[] = [
  {
    key: 'queue_token_management',
    label: 'Queue & Token Management',
    description: 'Live OPD queue board, token calling, check-in, and consultation flow.',
    category: 'module',
  },
  {
    key: 'online_qr_booking',
    label: 'Online & QR Slot Booking',
    description: 'Public clinic QR posters and instant patient token booking.',
    category: 'module',
  },
  {
    key: 'doctor_portal_scheduling',
    label: 'Doctor Portal & Scheduling',
    description: 'Doctor login, OPD slot schedules, and unavailability management.',
    category: 'module',
  },
  {
    key: 'multi_branch_management',
    label: 'Multi-Branch Management',
    description: 'Branch logins, doctor-branch mapping, and consolidated group control.',
    category: 'module',
  },
  {
    key: 'patient_portal',
    label: 'Patient Portal',
    description: 'Patient self-service token tracking, history, and profile access.',
    category: 'module',
  },
  {
    key: 'analytics_reports_export',
    label: 'Analytics & Reports Export',
    description: 'OPD utilization charts, wait-time insights, and exportable reports.',
    category: 'module',
  },
  {
    key: 'priority_support',
    label: 'Priority Support',
    description: 'Dedicated onboarding assistance and priority SLA support.',
    category: 'module',
  },
  {
    key: 'sms_notifications',
    label: 'SMS Notifications',
    description: 'Automated SMS booking confirmations, OTPs, and queue arrival alerts.',
    category: 'communication',
  },
  {
    key: 'waba_notifications',
    label: 'WABA (WhatsApp)',
    description: 'WhatsApp Business API booking confirmations, token updates, and arrival alerts.',
    category: 'communication',
  },
  {
    key: 'email_notifications',
    label: 'Email Notifications',
    description: 'Transactional email alerts, summaries, and customizable clinic templates.',
    category: 'communication',
  },
];

export function isCommunicationCatalogItem(item: Pick<FeatureCatalogItem, 'key' | 'category'>): boolean {
  return item.category === 'communication' || COMMUNICATION_CHANNEL_KEY_SET.has(item.key);
}

export function splitCatalogByCategory(catalog: FeatureCatalogItem[]): {
  modules: FeatureCatalogItem[];
  communicationChannels: FeatureCatalogItem[];
} {
  const modules: FeatureCatalogItem[] = [];
  const communicationChannels: FeatureCatalogItem[] = [];
  for (const item of catalog) {
    if (isCommunicationCatalogItem(item)) {
      communicationChannels.push(item);
    } else {
      modules.push(item);
    }
  }
  return { modules, communicationChannels };
}

export function normalizePlanFeatureKeys(features: string[]): string[] {
  const out: string[] = [];
  for (const key of features) {
    if (key === 'sms_whatsapp_notifications') {
      if (!out.includes('sms_notifications')) out.push('sms_notifications');
      if (!out.includes('waba_notifications')) out.push('waba_notifications');
    } else if (!out.includes(key)) {
      out.push(key);
    }
  }
  return out;
}

export function splitPlanFeatures(
  features: string[],
  catalog: FeatureCatalogItem[],
): { moduleKeys: string[]; communicationKeys: string[] } {
  const normalized = normalizePlanFeatureKeys(features);
  const { communicationChannels } = splitCatalogByCategory(catalog);
  const commKeySet = new Set(communicationChannels.map((c) => c.key));
  const moduleKeys: string[] = [];
  const communicationKeys: string[] = [];
  for (const key of normalized) {
    if (commKeySet.has(key) || COMMUNICATION_CHANNEL_KEY_SET.has(key)) {
      communicationKeys.push(key);
    } else {
      moduleKeys.push(key);
    }
  }
  return { moduleKeys, communicationKeys };
}

export function communicationShortLabel(key: string): string {
  if (key === 'sms_notifications') return 'SMS';
  if (key === 'waba_notifications') return 'WABA';
  if (key === 'email_notifications') return 'Email';
  return key;
}

const API_BASE = adminApiUrl('/plans');

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

interface PlanApiError extends Error {
  status?: number;
  data?: { error?: string; code?: string } | null;
}

function buildApiError(
  status: number,
  body: Record<string, unknown> | null,
  fallback: string,
): PlanApiError {
  const detail =
    body && typeof body.detail === 'object' && body.detail !== null
      ? (body.detail as Record<string, unknown>)
      : null;
  const parsedError =
    (typeof body?.error === 'string' && body.error) ||
    (typeof detail?.error === 'string' && detail.error) ||
    (typeof body?.detail === 'string' && body.detail) ||
    fallback;
  const parsedCode =
    (typeof body?.code === 'string' && body.code) ||
    (typeof detail?.code === 'string' && detail.code) ||
    undefined;

  const err = new Error(parsedError) as PlanApiError;
  err.status = status;
  err.data = { error: parsedError, ...(parsedCode ? { code: parsedCode } : {}) };
  return err;
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  fallbackError: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error('Unable to reach the server. Please check your connection and try again.');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    throw buildApiError(res.status, body, fallbackError);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(fallbackError);
  }
}

export async function fetchPlans(params: {
  status: string;
  targetType: string;
  pricingModel?: string;
  billingCycle: string;
  search: string;
}): Promise<PlanListResponse> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('targetType', params.targetType);
  if (params.pricingModel && params.pricingModel !== 'all') {
    qs.set('pricingModel', params.pricingModel);
  }
  qs.set('billingCycle', params.billingCycle);
  if (params.search.trim()) qs.set('search', params.search.trim());

  return requestJson<PlanListResponse>(
    `${API_BASE}?${qs.toString()}`,
    { credentials: 'include' },
    'Failed to load subscription plans.',
  );
}

export async function fetchPlanById(
  id: string,
): Promise<{ plan: SubscriptionPlan }> {
  return requestJson<{ plan: SubscriptionPlan }>(
    `${API_BASE}/${encodeURIComponent(id)}`,
    { credentials: 'include' },
    'Failed to load subscription plan.',
  );
}

export async function savePlan(
  id: string | null,
  payload: PlanMutationPayload,
): Promise<{ plan: SubscriptionPlan; message: string }> {
  const csrf = readCsrfCookie();
  const url = id ? `${API_BASE}/${id}` : API_BASE;
  return requestJson<{ plan: SubscriptionPlan; message: string }>(
    url,
    {
      method: id ? 'PUT' : 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify(payload),
    },
    'Failed to save subscription plan.',
  );
}

export async function duplicatePlan(
  id: string,
): Promise<{ plan: SubscriptionPlan; message: string }> {
  const csrf = readCsrfCookie();
  return requestJson<{ plan: SubscriptionPlan; message: string }>(
    `${API_BASE}/${id}/duplicate`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
    },
    'Failed to duplicate subscription plan.',
  );
}

export async function patchPlanStatus(
  id: string,
  status: PlanStatus,
): Promise<{ plan: SubscriptionPlan; message: string }> {
  const csrf = readCsrfCookie();
  return requestJson<{ plan: SubscriptionPlan; message: string }>(
    `${API_BASE}/${id}/status`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify({ status }),
    },
    'Failed to update subscription plan status.',
  );
}

export function formatInr(amount: number, decimals?: number): string {
  const hasFraction = Math.abs(amount % 1) > 0.001;
  const frac = decimals ?? (hasFraction ? 2 : 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: frac,
    maximumFractionDigits: frac,
  }).format(amount);
}

export function formatUnitRateInr(amount: number): string {
  const rounded4 = Math.round(amount * 10000) / 10000;
  const hasSubPaise = Math.abs((rounded4 * 100) % 1) > 0.0001;
  const maxFrac = hasSubPaise ? 4 : 2;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFrac,
  }).format(rounded4);
}

export function isFreePlan(
  plan: Pick<SubscriptionPlan, 'pricingModel'> | null | undefined,
): boolean {
  return plan?.pricingModel === 'free_plan';
}

export function isFixedMonthlyPlan(
  plan: Pick<SubscriptionPlan, 'pricingModel'> | null | undefined,
): boolean {
  return plan?.pricingModel === 'fixed_monthly_quota';
}

export function pricingModelLabel(model: PlanPricingModel): string {
  if (model === 'free_plan') return 'Free Plan';
  return model === 'fixed_monthly_quota' ? 'Fixed Monthly' : 'Per-Patient Tiered';
}

export function formatTopupPackSummary(pack: Pick<TopupPack, 'channel' | 'label' | 'quantity' | 'price'>): string {
  const unit = pack.channel === 'sms' ? 'SMS' : 'Emails';
  const qtyText = `+${pack.quantity.toLocaleString('en-IN')} ${unit}`;
  return `${qtyText} · ${formatInr(pack.price)}`;
}

export function billingCycleLabel(cycle: PlanBillingCycle): string {
  if (cycle === 'yearly') return 'Yearly';
  if (cycle === 'quarterly') return 'Quarterly';
  return 'Monthly';
}

export function billingCycleShort(cycle: PlanBillingCycle): string {
  if (cycle === 'yearly') return '/yr';
  if (cycle === 'quarterly') return '/qtr';
  return '/mo';
}

export function targetTypeLabel(target: PlanTargetType): string {
  if (target === 'individual') return 'Individual Clinic';
  if (target === 'group') return 'Clinic Group';
  return 'Individual & Group';
}

export function formatTierRange(tier: Pick<PatientTier, 'minPatients' | 'maxPatients'>): string {
  if (tier.maxPatients === null) {
    return `${tier.minPatients.toLocaleString('en-IN')}+`;
  }
  return `${tier.minPatients.toLocaleString('en-IN')}–${tier.maxPatients.toLocaleString('en-IN')}`;
}

export interface TierBreakdownLine {
  rangeLabel: string;
  patientsInSlab: number;
  pricePerPatient: number;
  subtotal: number;
}

export interface MonthlyCostEstimate {
  monthlyBaseEquivalent: number;
  variablePatientCost: number;
  totalMonthlyEstimate: number;
  breakdown: TierBreakdownLine[];
}

export function calculateMonthlyEstimate(
  baseAmount: number,
  billingCycle: PlanBillingCycle,
  tiers: Array<Pick<PatientTier, 'minPatients' | 'maxPatients' | 'pricePerPatient'>>,
  patientVolume: number,
): MonthlyCostEstimate {
  const safeBase = Number.isFinite(baseAmount) && baseAmount > 0 ? baseAmount : 0;
  const divisor = billingCycle === 'yearly' ? 12 : billingCycle === 'quarterly' ? 3 : 1;
  const monthlyBaseEquivalent = Math.round((safeBase / divisor) * 100) / 100;
  const safeVolume = Math.max(0, Math.floor(Number.isFinite(patientVolume) ? patientVolume : 0));

  const sorted = [...tiers].sort((a, b) => a.minPatients - b.minPatients);
  const breakdown: TierBreakdownLine[] = [];
  let variablePatientCost = 0;

  for (const tier of sorted) {
    if (safeVolume < tier.minPatients) {
      breakdown.push({
        rangeLabel: formatTierRange(tier),
        patientsInSlab: 0,
        pricePerPatient: tier.pricePerPatient,
        subtotal: 0,
      });
      continue;
    }
    const upperBound = tier.maxPatients === null ? safeVolume : Math.min(safeVolume, tier.maxPatients);
    const patientsInSlab = Math.max(0, upperBound - tier.minPatients + 1);
    const subtotal = Math.round(patientsInSlab * tier.pricePerPatient * 100) / 100;
    variablePatientCost = Math.round((variablePatientCost + subtotal) * 100) / 100;
    breakdown.push({
      rangeLabel: formatTierRange(tier),
      patientsInSlab,
      pricePerPatient: tier.pricePerPatient,
      subtotal,
    });
  }

  return {
    monthlyBaseEquivalent,
    variablePatientCost,
    totalMonthlyEstimate: Math.round((monthlyBaseEquivalent + variablePatientCost) * 100) / 100,
    breakdown,
  };
}

export interface FixedChannelEstimate {
  includedQuota: number;
  projectedUsage: number;
  rawOverage: number;
  packUnitsAdded: number;
  packCost: number;
  remainingOverage: number;
  perUnitRate: number | null;
  perUnitCost: number;
  channelExtraCost: number;
  uncoveredOverage: number;
}

export interface FixedMonthlyCostEstimate {
  fixedMonthlyPrice: number;
  sms: FixedChannelEstimate;
  email: FixedChannelEstimate;
  totalTopupCost: number;
  totalMonthlyEstimate: number;
}

function calculateChannelTopupEstimate(
  includedQuota: number,
  projectedUsage: number,
  perUnitRate: number | null,
  selectedPackUnits: number,
  selectedPackCost: number,
): FixedChannelEstimate {
  const safeQuota = Math.max(0, Math.floor(Number.isFinite(includedQuota) ? includedQuota : 0));
  const safeUsage = Math.max(0, Math.floor(Number.isFinite(projectedUsage) ? projectedUsage : 0));
  const rawOverage = Math.max(0, safeUsage - safeQuota);
  const packUnitsAdded = Math.max(0, Math.floor(selectedPackUnits));
  const packCost = Math.round(Math.max(0, selectedPackCost) * 100) / 100;
  const remainingOverage = Math.max(0, rawOverage - packUnitsAdded);
  const validRate =
    perUnitRate !== null && Number.isFinite(perUnitRate) && perUnitRate >= 0
      ? perUnitRate
      : null;
  const perUnitCost =
    validRate !== null ? Math.round(remainingOverage * validRate * 100) / 100 : 0;
  const uncoveredOverage = validRate === null ? remainingOverage : 0;
  const channelExtraCost = Math.round((packCost + perUnitCost) * 100) / 100;

  return {
    includedQuota: safeQuota,
    projectedUsage: safeUsage,
    rawOverage,
    packUnitsAdded,
    packCost,
    remainingOverage,
    perUnitRate: validRate,
    perUnitCost,
    channelExtraCost,
    uncoveredOverage,
  };
}

export function calculateFixedMonthlyEstimate(params: {
  fixedMonthlyPrice: number;
  monthlySmsQuota: number;
  monthlyEmailQuota: number;
  projectedSms: number;
  projectedEmail: number;
  smsTopupPerUnitPrice: number | null;
  emailTopupPerUnitPrice: number | null;
  topupPacks?: Array<Pick<TopupPack, 'channel' | 'quantity' | 'price'>>;
  selectedPackCounts?: Record<number, number>;
}): FixedMonthlyCostEstimate {
  const safeFixed =
    Number.isFinite(params.fixedMonthlyPrice) && params.fixedMonthlyPrice > 0
      ? Math.round(params.fixedMonthlyPrice * 100) / 100
      : 0;

  let smsPackUnits = 0;
  let smsPackCost = 0;
  let emailPackUnits = 0;
  let emailPackCost = 0;

  const packs = params.topupPacks ?? [];
  const counts = params.selectedPackCounts ?? {};
  packs.forEach((pack, idx) => {
    const qty = Math.max(0, Math.floor(counts[idx] ?? 0));
    if (qty <= 0) return;
    if (pack.channel === 'sms') {
      smsPackUnits += pack.quantity * qty;
      smsPackCost += pack.price * qty;
    } else {
      emailPackUnits += pack.quantity * qty;
      emailPackCost += pack.price * qty;
    }
  });

  const sms = calculateChannelTopupEstimate(
    params.monthlySmsQuota,
    params.projectedSms,
    params.smsTopupPerUnitPrice,
    smsPackUnits,
    smsPackCost,
  );
  const email = calculateChannelTopupEstimate(
    params.monthlyEmailQuota,
    params.projectedEmail,
    params.emailTopupPerUnitPrice,
    emailPackUnits,
    emailPackCost,
  );

  const totalTopupCost = Math.round((sms.channelExtraCost + email.channelExtraCost) * 100) / 100;
  const totalMonthlyEstimate = Math.round((safeFixed + totalTopupCost) * 100) / 100;

  return {
    fixedMonthlyPrice: safeFixed,
    sms,
    email,
    totalTopupCost,
    totalMonthlyEstimate,
  };
}

import type {
  ClinicQuotaUsageResponse,
  QuotaTopupCreditItem,
} from '@/components/quota-usage-card';

export interface PendingTopupRequestSummary {
  ticketId: string;
  ticketNumber: string;
  channel: 'sms' | 'email';
  quantity: number;
  packLabel: string | null;
  estimatedAmount: number | null;
  usageMonth: string | null;
  createdAt: string | null;
}

export interface EnrolledClinicPlanOverviewItem extends ClinicQuotaUsageResponse {
  clinicPhone: string;
  clinicEmail: string | null;
  clinicCity: string | null;
  clinicType: 'individual' | 'group';
  clinicStatus: string;
  overallAlertStatus: 'ok' | 'approaching' | 'exceeded';
  pendingTopupRequestCount: number;
  pendingTopupRequests: PendingTopupRequestSummary[];
  recentTopupCredits: QuotaTopupCreditItem[];
}

export interface EnrolledClinicsOverviewResponse {
  usageMonth: string;
  usageMonthLabel: string;
  items: EnrolledClinicPlanOverviewItem[];
  total: number;
  summary: {
    enrolledClinics: number;
    fixedMonthlyCount: number;
    tieredCount: number;
    expiredPlanCount: number;
    expiringSoonCount: number;
    lockedCount: number;
    approachingCount: number;
    exceededCount: number;
    healthyCount: number;
    pendingTopupRequestsCount: number;
    totalTopupCreditsMonth: number;
    totalSmsUsed: number;
    totalEmailUsed: number;
    totalSmsOverage: number;
    totalEmailOverage: number;
  };
}

export interface AssignableClinicSummary {
  id: string;
  clinicName: string;
  clinicType: 'individual' | 'group';
  phone: string;
  email: string | null;
  city: string | null;
  status: string;
  subscriptionPlanId: string | null;
  planStartedAt: string | null;
  planExpiresAt: string | null;
}

export async function fetchEnrolledClinicsOverview(params: {
  month?: string;
  alertStatus?: string;
  pricingModel?: string;
  lockStatus?: string;
  search?: string;
}): Promise<EnrolledClinicsOverviewResponse> {
  const qs = new URLSearchParams();
  if (params.month) qs.set('month', params.month);
  if (params.alertStatus && params.alertStatus !== 'all') qs.set('alertStatus', params.alertStatus);
  if (params.pricingModel && params.pricingModel !== 'all') qs.set('pricingModel', params.pricingModel);
  if (params.lockStatus && params.lockStatus !== 'all') qs.set('lockStatus', params.lockStatus);
  if (params.search && params.search.trim()) qs.set('search', params.search.trim());
  const query = qs.toString();
  return requestJson<EnrolledClinicsOverviewResponse>(
    `${API_BASE}/quota-usage${query ? `?${query}` : ''}`,
    { credentials: 'include' },
    'Failed to load enrolled clinics overview.',
  );
}

export async function fetchAssignableClinics(search?: string): Promise<AssignableClinicSummary[]> {
  const qs = new URLSearchParams();
  qs.set('pageSize', '100');
  if (search && search.trim()) qs.set('search', search.trim());
  const res = await requestJson<{ items: AssignableClinicSummary[] }>(
    adminApiUrl(`/clinics?${qs.toString()}`),
    { credentials: 'include' },
    'Failed to load clinics list.',
  );
  return res.items ?? [];
}

export function computeDefaultExpiryDateInput(
  billingCycle: PlanBillingCycle | string | undefined,
  startDateStr?: string,
): string {
  const effectiveStart =
    startDateStr && /^\d{4}-\d{2}-\d{2}$/.test(startDateStr)
      ? startDateStr
      : todayDateInputIst();
  const [yStr, mStr, dStr] = effectiveStart.split('-');
  const year = Number(yStr);
  const monthIdx = Number(mStr) - 1;
  const day = Number(dStr);
  const monthsToAdd = billingCycle === 'yearly' ? 12 : billingCycle === 'quarterly' ? 3 : 1;
  const totalMonth = monthIdx + monthsToAdd;
  const targetYear = year + Math.floor(totalMonth / 12);
  const targetMonth = totalMonth % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDay);
  const inclusiveExpiry = new Date(Date.UTC(targetYear, targetMonth, clampedDay - 1));
  const yyyy = String(inclusiveExpiry.getUTCFullYear()).padStart(4, '0');
  const mm = String(inclusiveExpiry.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(inclusiveExpiry.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function todayDateInputIst(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}
