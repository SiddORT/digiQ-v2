import type { FeatureCatalogItem, SubscriptionPlan } from '@/lib/plans-api';

export type EnquiryStatus = 'new' | 'in_review' | 'replied' | 'converted' | 'closed';
export type EnquiryInquiryType =
  | 'demo'
  | 'pricing'
  | 'onboarding'
  | 'enterprise'
  | 'support'
  | 'other';
export type EnquiryClinicType = 'individual' | 'group' | 'hospital' | 'other';

export interface WebsiteEnquiryReply {
  id: string;
  enquiryId: string;
  senderAdminId: string | null;
  senderName: string;
  senderEmail: string | null;
  toEmail: string;
  subject: string;
  body: string;
  deliveryStatus: 'sent' | 'failed';
  errorMessage: string | null;
  createdAt: string;
}

export interface WebsiteEnquiry {
  id: string;
  enquiryNumber: string;
  fullName: string;
  email: string;
  phone: string | null;
  clinicName: string | null;
  clinicType: EnquiryClinicType | null;
  state: string | null;
  city: string | null;
  inquiryType: EnquiryInquiryType;
  inquiryTypeLabel: string;
  planId: string | null;
  planName: string | null;
  message: string;
  source: string;
  status: EnquiryStatus;
  statusLabel: string;
  adminNotes: string | null;
  ackEmailStatus: 'sent' | 'failed' | 'skipped' | null;
  ackEmailError: string | null;
  lastRepliedAt: string | null;
  lastRepliedByName: string | null;
  replyCount: number;
  createdAt: string;
  updatedAt: string;
  replies?: WebsiteEnquiryReply[];
}

export interface EnquiryListResponse {
  items: WebsiteEnquiry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  submittedCities?: string[];
  summary: {
    total: number;
    new: number;
    inReview: number;
    replied: number;
    converted: number;
    closed: number;
  };
}

export interface PublicPlansResponse {
  items: SubscriptionPlan[];
  total: number;
  featureCatalog: FeatureCatalogItem[];
}

export interface PublicEnquiryPayload {
  fullName: string;
  email: string;
  phone?: string | null;
  clinicName?: string | null;
  clinicType?: EnquiryClinicType | null;
  state?: string | null;
  city?: string | null;
  inquiryType: EnquiryInquiryType;
  planId?: string | null;
  message: string;
}

export interface PublicEnquirySubmitResponse {
  enquiry: {
    id: string;
    enquiryNumber: string;
    fullName: string;
    email: string;
    state: string | null;
    city: string | null;
    inquiryType: EnquiryInquiryType;
    planName: string | null;
    createdAt: string;
  };
  acknowledgementEmailSent: boolean;
  message: string;
}

const PUBLIC_PLANS_URL = `${import.meta.env.BASE_URL}api/plans/public`;
const PUBLIC_ENQUIRIES_URL = `${import.meta.env.BASE_URL}api/public/enquiries`;
const ADMIN_ENQUIRIES_URL = `${import.meta.env.BASE_URL}api/enquiries`;

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

interface ApiError extends Error {
  status?: number;
  data?: { error?: string; code?: string } | null;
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
    const detail =
      body && typeof body.detail === 'object' && body.detail !== null
        ? (body.detail as Record<string, unknown>)
        : null;
    const msg =
      (typeof body?.error === 'string' && body.error) ||
      (typeof detail?.error === 'string' && detail.error) ||
      (typeof body?.detail === 'string' && body.detail) ||
      fallbackError;
    const err = new Error(msg) as ApiError;
    err.status = res.status;
    err.data = { error: msg };
    throw err;
  }
  return (await res.json()) as T;
}

export async function fetchPublicPlans(params?: {
  targetType?: string;
  pricingModel?: string;
  billingCycle?: string;
}): Promise<PublicPlansResponse> {
  const qs = new URLSearchParams();
  if (params?.targetType && params.targetType !== 'all') qs.set('targetType', params.targetType);
  if (params?.pricingModel && params.pricingModel !== 'all') qs.set('pricingModel', params.pricingModel);
  if (params?.billingCycle && params.billingCycle !== 'all') qs.set('billingCycle', params.billingCycle);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson<PublicPlansResponse>(
    `${PUBLIC_PLANS_URL}${suffix}`,
    { method: 'GET' },
    'Failed to load subscription plans.',
  );
}

export async function submitPublicEnquiry(
  payload: PublicEnquiryPayload,
): Promise<PublicEnquirySubmitResponse> {
  return requestJson<PublicEnquirySubmitResponse>(
    PUBLIC_ENQUIRIES_URL,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    'Failed to submit your enquiry. Please try again.',
  );
}

export async function fetchAdminEnquiries(params: {
  status: string;
  inquiryType: string;
  state?: string;
  city?: string;
  search: string;
  startDate?: string;
  endDate?: string;
  page: number;
  pageSize?: number;
}): Promise<EnquiryListResponse> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('inquiryType', params.inquiryType);
  if (params.state && params.state !== 'all') qs.set('state', params.state);
  if (params.city && params.city !== 'all') qs.set('city', params.city);
  if (params.search.trim()) qs.set('search', params.search.trim());
  if (params.startDate?.trim()) qs.set('startDate', params.startDate.trim());
  if (params.endDate?.trim()) qs.set('endDate', params.endDate.trim());
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize ?? 20));
  return requestJson<EnquiryListResponse>(
    `${ADMIN_ENQUIRIES_URL}?${qs.toString()}`,
    { credentials: 'include' },
    'Failed to load website enquiries.',
  );
}

export async function exportAdminEnquiriesCsv(params: {
  status: string;
  inquiryType: string;
  state?: string;
  city?: string;
  search: string;
  startDate?: string;
  endDate?: string;
}): Promise<string> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('inquiryType', params.inquiryType);
  if (params.state && params.state !== 'all') qs.set('state', params.state);
  if (params.city && params.city !== 'all') qs.set('city', params.city);
  if (params.search.trim()) qs.set('search', params.search.trim());
  if (params.startDate?.trim()) qs.set('startDate', params.startDate.trim());
  if (params.endDate?.trim()) qs.set('endDate', params.endDate.trim());

  let res: Response;
  try {
    res = await fetch(`${ADMIN_ENQUIRIES_URL}/export?${qs.toString()}`, {
      credentials: 'include',
      headers: { Accept: 'text/csv' },
    });
  } catch {
    throw new Error('Unable to reach the server. Please check your connection and try again.');
  }

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const detail =
      body && typeof body.detail === 'object' && body.detail !== null
        ? (body.detail as Record<string, unknown>)
        : null;
    const msg =
      (typeof body?.error === 'string' && body.error) ||
      (typeof detail?.error === 'string' && detail.error) ||
      (typeof body?.detail === 'string' && body.detail) ||
      'Failed to export website enquiries.';
    const err = new Error(msg) as ApiError;
    err.status = res.status;
    err.data = { error: msg };
    throw err;
  }

  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || 'digiq-enquiries.csv';

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return filename;
}

export async function fetchAdminEnquiryDetail(id: string): Promise<{ enquiry: WebsiteEnquiry }> {
  return requestJson<{ enquiry: WebsiteEnquiry }>(
    `${ADMIN_ENQUIRIES_URL}/${id}`,
    { credentials: 'include' },
    'Failed to load enquiry details.',
  );
}

export async function updateAdminEnquiry(
  id: string,
  payload: { status?: EnquiryStatus; adminNotes?: string },
): Promise<{ enquiry: WebsiteEnquiry; message: string }> {
  const csrf = readCsrfCookie();
  return requestJson<{ enquiry: WebsiteEnquiry; message: string }>(
    `${ADMIN_ENQUIRIES_URL}/${id}`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify(payload),
    },
    'Failed to update enquiry.',
  );
}

export async function sendAdminEnquiryReply(
  id: string,
  payload: { subject: string; body: string },
): Promise<{
  enquiry: WebsiteEnquiry;
  reply: WebsiteEnquiryReply;
  delivered: boolean;
  error: string | null;
  message: string;
}> {
  const csrf = readCsrfCookie();
  return requestJson(
    `${ADMIN_ENQUIRIES_URL}/${id}/reply`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify(payload),
    },
    'Failed to send email reply.',
  );
}
