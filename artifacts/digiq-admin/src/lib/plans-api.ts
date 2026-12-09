export type PlanTargetType = 'individual' | 'group' | 'both';
export type PlanBillingCycle = 'monthly' | 'quarterly' | 'yearly';
export type PlanStatus = 'active' | 'inactive';

export interface PatientTier {
  id?: string;
  tierOrder?: number;
  minPatients: number;
  maxPatients: number | null;
  pricePerPatient: number;
}

export interface FeatureCatalogItem {
  key: string;
  label: string;
  description: string;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  planCode: string | null;
  description: string | null;
  targetType: PlanTargetType;
  billingCycle: PlanBillingCycle;
  currency: string;
  baseAmount: number;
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
  };
  featureCatalog: FeatureCatalogItem[];
}

export interface PlanMutationPayload {
  name: string;
  planCode: string | null;
  description: string | null;
  targetType: PlanTargetType;
  billingCycle: PlanBillingCycle;
  baseAmount: number;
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
}

export const DEFAULT_FEATURE_CATALOG: FeatureCatalogItem[] = [
  {
    key: 'queue_token_management',
    label: 'Queue & Token Management',
    description: 'Live OPD queue board, token calling, check-in, and consultation flow.',
  },
  {
    key: 'online_qr_booking',
    label: 'Online & QR Slot Booking',
    description: 'Public clinic QR posters and instant patient token booking.',
  },
  {
    key: 'doctor_portal_scheduling',
    label: 'Doctor Portal & Scheduling',
    description: 'Doctor login, OPD slot schedules, and unavailability management.',
  },
  {
    key: 'multi_branch_management',
    label: 'Multi-Branch Management',
    description: 'Branch logins, doctor-branch mapping, and consolidated group control.',
  },
  {
    key: 'patient_portal',
    label: 'Patient Portal',
    description: 'Patient self-service token tracking, history, and profile access.',
  },
  {
    key: 'sms_whatsapp_notifications',
    label: 'SMS & WhatsApp Notifications',
    description: 'Automated SMS and WhatsApp booking confirmations and arrival alerts.',
  },
  {
    key: 'email_notifications',
    label: 'Email Notifications & Templates',
    description: 'Transactional email alerts and customizable clinic templates.',
  },
  {
    key: 'analytics_reports_export',
    label: 'Analytics & Reports Export',
    description: 'OPD utilization charts, wait-time insights, and exportable reports.',
  },
  {
    key: 'priority_support',
    label: 'Priority Support',
    description: 'Dedicated onboarding assistance and priority SLA support.',
  },
];

const API_BASE = `${import.meta.env.BASE_URL}api/plans`;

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
  billingCycle: string;
  search: string;
}): Promise<PlanListResponse> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('targetType', params.targetType);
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
