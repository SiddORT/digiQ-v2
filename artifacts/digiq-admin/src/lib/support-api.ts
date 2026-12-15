export type TicketStatus = 'open' | 'replied' | 'resolved';
export type TicketRequesterType = 'patient' | 'clinic';
export type TicketTargetType = 'clinic' | 'system';

export interface SupportCategoryOption {
  key: string;
  label: string;
}

export interface SupportTicketAttachmentItem {
  id: string;
  ticketId: string;
  replyId: string | null;
  fileName: string;
  contentType: string;
  fileSize: number;
  isImage: boolean;
  createdAt: string | null;
}

export interface SupportTicketReplyItem {
  id: string;
  ticketId: string;
  senderType: 'patient' | 'clinic' | 'super_admin';
  senderLabel: string;
  message: string;
  attachments?: SupportTicketAttachmentItem[];
  createdAt: string | null;
}

export interface SupportTicketTopupRequest {
  channel: 'sms' | 'email';
  usageMonth: string;
  usageMonthLabel: string;
  topupPackId: string | null;
  packLabel: string;
  isCustomQuantity: boolean;
  quantity: number;
  estimatedAmount: number | null;
  currency: string;
  planId: string | null;
  planName: string | null;
  note: string | null;
  status: 'pending' | 'credited';
  creditedCreditId: string | null;
  creditedAt: string | null;
  creditedByAdminId: string | null;
  creditedByLabel: string | null;
  creditedQuantity: number | null;
  creditedAmount: number | null;
}

export interface CreditTicketTopupPayload {
  quantity?: number;
  amount?: number | null;
  note?: string;
  replyMessage?: string;
  resolveTicket?: boolean;
}

export interface CreditTicketTopupResponse {
  ticket: SupportTicketItem;
  credit: {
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
  };
  message: string;
}

export interface SupportTicketPlanRequest {
  requestType: 'plan_switch' | 'plan_enquiry';
  requestedPlanId: string;
  requestedPlanName: string;
  requestedPlanCode: string | null;
  billingCycle: 'monthly' | 'quarterly' | 'yearly';
  pricingModel: 'per_patient_tiered' | 'fixed_monthly_quota';
  currency: string;
  baseAmount: number | null;
  monthlySmsQuota: number | null;
  monthlyEmailQuota: number | null;
  currentPlanId: string | null;
  currentPlanName: string | null;
  currentPlanCode: string | null;
  clinicCurrentPlanId: string | null;
  status: 'pending' | 'assigned';
  assignedPlanId: string | null;
  assignedPlanName: string | null;
  assignedPlanCode: string | null;
  assignedAt: string | null;
  assignedByAdminId: string | null;
  assignedByLabel: string | null;
  assignedPlanStartedAt: string | null;
  assignedPlanExpiresAt: string | null;
  assignedPlanExpiryDisplay: string | null;
}

export interface AssignTicketPlanPayload {
  planId?: string;
  planStartedAt?: string;
  planExpiresAt?: string;
  replyMessage?: string;
  resolveTicket?: boolean;
}

export interface AssignTicketPlanResponse {
  ticket: SupportTicketItem;
  plan: {
    id: string;
    name: string;
    planCode: string | null;
    billingCycle: 'monthly' | 'quarterly' | 'yearly';
    pricingModel: 'per_patient_tiered' | 'fixed_monthly_quota';
    planStartedAt: string | null;
    planExpiresAt: string | null;
    planExpiryDateDisplay: string | null;
  };
  message: string;
}

export interface SupportTicketItem {
  id: string;
  ticketNumber: string;
  requesterType: TicketRequesterType;
  targetType: TicketTargetType;
  categoryKey: string;
  categoryLabel: string;
  subject: string;
  description: string;
  status: TicketStatus;
  requester: {
    type: TicketRequesterType;
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    branchId: string | null;
    branchName: string | null;
  };
  target: {
    type: TicketTargetType;
    clinicId: string | null;
    clinicName: string | null;
    branchId: string | null;
    branchName: string | null;
  };
  booking: {
    id: string;
    tokenCode: string;
    bookingDate: string | null;
    doctorName: string | null;
  } | null;
  topupRequest?: SupportTicketTopupRequest | null;
  attachmentCount?: number;
  attachments?: SupportTicketAttachmentItem[];
  planRequest?: SupportTicketPlanRequest | null;
  replyCount: number;
  unreadAdminReplyCount?: number;
  lastReplyAt: string | null;
  resolvedAt: string | null;
  resolvedByType: 'patient' | 'clinic' | 'super_admin' | null;
  resolvedByLabel: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  replies?: SupportTicketReplyItem[];
}

export interface TicketSummaryCounts {
  total: number;
  open: number;
  replied: number;
  resolved: number;
  unreadAdminReplies?: number;
}

export interface AdminTicketSummaryCounts extends TicketSummaryCounts {
  fromPatients: number;
  fromClinics: number;
  pendingTopups: number;
  creditedTopups: number;
}

export interface PatientTargetClinic {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: 'individual' | 'group';
  city: string | null;
  hasVisited: boolean;
  branches: Array<{
    id: string;
    branchName: string;
    city: string;
    isPrimary: boolean;
  }>;
}

export interface PatientSupportMetaResponse {
  categories: {
    clinic: SupportCategoryOption[];
    system: SupportCategoryOption[];
  };
  clinics: PatientTargetClinic[];
}

export interface ClinicSupportMetaResponse {
  categories: {
    patientToClinic: SupportCategoryOption[];
    clinicToSystem: SupportCategoryOption[];
  };
}

export interface AdminSupportMetaResponse {
  categories: {
    patientToClinic: SupportCategoryOption[];
    patientToSystem: SupportCategoryOption[];
    clinicToSystem: SupportCategoryOption[];
  };
}

export interface AdminSupportTicketListResponse {
  items: SupportTicketItem[];
  summary: AdminTicketSummaryCounts;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type SupportScope = 'patient' | 'clinic' | 'admin';

export const SUPPORT_ATTACHMENT_MAX_FILES = 5;
export const SUPPORT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
export const SUPPORT_ATTACHMENT_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,application/pdf,.png,.jpg,.jpeg,.webp,.gif,.pdf';

const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
]);
const ALLOWED_ATTACHMENT_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf']);

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateAttachmentSelection(
  existing: File[],
  incoming: File[],
): { files: File[]; error: string | null } {
  const next = [...existing];
  for (const file of incoming) {
    if (next.length >= SUPPORT_ATTACHMENT_MAX_FILES) {
      return {
        files: next,
        error: `You can attach up to ${SUPPORT_ATTACHMENT_MAX_FILES} files at a time.`,
      };
    }
    const extIdx = file.name.lastIndexOf('.');
    const ext = extIdx >= 0 ? file.name.slice(extIdx).toLowerCase() : '';
    const mime = (file.type || '').toLowerCase();
    const mimeOk = mime ? ALLOWED_ATTACHMENT_MIMES.has(mime) : ALLOWED_ATTACHMENT_EXTS.has(ext);
    const extOk = ext ? ALLOWED_ATTACHMENT_EXTS.has(ext) : mimeOk;
    if (!mimeOk && !extOk) {
      return {
        files: next,
        error: `'${file.name}' is not a supported file type. Allowed formats: PNG, JPG, WebP, GIF, and PDF.`,
      };
    }
    if (file.size === 0) {
      return {
        files: next,
        error: `'${file.name}' is empty and cannot be attached.`,
      };
    }
    if (file.size > SUPPORT_ATTACHMENT_MAX_BYTES) {
      return {
        files: next,
        error: `'${file.name}' exceeds the 5 MB file size limit.`,
      };
    }
    next.push(file);
  }
  return { files: next, error: null };
}

export function getSupportAttachmentUrl(
  scope: SupportScope,
  ticketId: string,
  attachmentId: string,
  download = false,
): string {
  const base = getBasePath(scope);
  const qs = download ? '?download=true' : '';
  return `${base}/tickets/${encodeURIComponent(ticketId)}/attachments/${encodeURIComponent(attachmentId)}${qs}`;
}

const CSRF_COOKIES: Record<SupportScope, string> = {
  patient: 'digiq_patient_csrf_token',
  clinic: 'digiq_clinic_csrf_token',
  admin: 'digiq_csrf_token',
};

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function getBasePath(scope: SupportScope): string {
  if (scope === 'patient') return `${import.meta.env.BASE_URL}api/patient/support`;
  if (scope === 'clinic') return `${import.meta.env.BASE_URL}api/clinic-portal/support`;
  return `${import.meta.env.BASE_URL}api/admin/support`;
}

async function supportFetch<T>(
  scope: SupportScope,
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = readCookie(CSRF_COOKIES[scope]);
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }
  const res = await fetch(`${getBasePath(scope)}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body?.error || body?.detail?.error || 'Support request failed.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    err.code = body?.code || body?.detail?.code;
    throw err;
  }
  return body as T;
}

export const patientSupportApi = {
  getMeta: () => supportFetch<PatientSupportMetaResponse>('patient', '/meta'),

  listTickets: (params: { targetType?: 'all' | 'clinic' | 'system'; status?: 'all' | TicketStatus } = {}) => {
    const qs = new URLSearchParams();
    if (params.targetType && params.targetType !== 'all') qs.set('targetType', params.targetType);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    const query = qs.toString();
    return supportFetch<{ tickets: SupportTicketItem[]; summary: TicketSummaryCounts }>(
      'patient',
      `/tickets${query ? `?${query}` : ''}`,
    );
  },

  createTicket: (
    payload: {
      targetType: TicketTargetType;
      categoryKey: string;
      subject: string;
      description: string;
      clinicId?: string | null;
      branchId?: string | null;
      bookingId?: string | null;
    },
    files?: File[],
  ) => {
    if (files && files.length > 0) {
      const fd = new FormData();
      fd.append('targetType', payload.targetType);
      fd.append('categoryKey', payload.categoryKey);
      fd.append('subject', payload.subject);
      fd.append('description', payload.description);
      if (payload.clinicId) fd.append('clinicId', payload.clinicId);
      if (payload.branchId) fd.append('branchId', payload.branchId);
      if (payload.bookingId) fd.append('bookingId', payload.bookingId);
      for (const f of files) fd.append('files', f);
      return supportFetch<{ ticket: SupportTicketItem; message: string }>('patient', '/tickets', {
        method: 'POST',
        body: fd,
      });
    }
    return supportFetch<{ ticket: SupportTicketItem; message: string }>('patient', '/tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem }>('patient', `/tickets/${encodeURIComponent(ticketId)}`),

  replyTicket: (ticketId: string, message: string, files?: File[]) => {
    const path = `/tickets/${encodeURIComponent(ticketId)}/replies`;
    if (files && files.length > 0) {
      const fd = new FormData();
      fd.append('message', message);
      for (const f of files) fd.append('files', f);
      return supportFetch<{ ticket: SupportTicketItem; message: string }>('patient', path, {
        method: 'POST',
        body: fd,
      });
    }
    return supportFetch<{ ticket: SupportTicketItem; message: string }>('patient', path, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  },

  resolveTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'patient',
      `/tickets/${encodeURIComponent(ticketId)}/resolve`,
      { method: 'POST' },
    ),

  reopenTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'patient',
      `/tickets/${encodeURIComponent(ticketId)}/reopen`,
      { method: 'POST' },
    ),
};

export const clinicSupportApi = {
  getUnreadCount: () => supportFetch<{ unreadCount: number }>('clinic', '/unread-count'),

  getMeta: () => supportFetch<ClinicSupportMetaResponse>('clinic', '/meta'),

  listPatientTickets: (params: { status?: 'all' | TicketStatus; category?: string; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    const query = qs.toString();
    return supportFetch<{ tickets: SupportTicketItem[]; summary: TicketSummaryCounts }>(
      'clinic',
      `/patient-tickets${query ? `?${query}` : ''}`,
    );
  },

  listSystemTickets: (params: { status?: 'all' | TicketStatus; category?: string; search?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    const query = qs.toString();
    return supportFetch<{ tickets: SupportTicketItem[]; summary: TicketSummaryCounts }>(
      'clinic',
      `/system-tickets${query ? `?${query}` : ''}`,
    );
  },

  createSystemTicket: (
    payload: {
      categoryKey: string;
      subject: string;
      description: string;
      requestedPlanId?: string | null;
      planRequestType?: 'plan_switch' | 'plan_enquiry';
    },
    files?: File[],
  ) => {
    if (files && files.length > 0) {
      const fd = new FormData();
      fd.append('categoryKey', payload.categoryKey);
      fd.append('subject', payload.subject);
      fd.append('description', payload.description);
      if (payload.requestedPlanId) fd.append('requestedPlanId', payload.requestedPlanId);
      if (payload.planRequestType) fd.append('planRequestType', payload.planRequestType);
      for (const f of files) fd.append('files', f);
      return supportFetch<{ ticket: SupportTicketItem; message: string }>(
        'clinic',
        '/system-tickets',
        {
          method: 'POST',
          body: fd,
        },
      );
    }
    return supportFetch<{ ticket: SupportTicketItem; message: string }>('clinic', '/system-tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem }>('clinic', `/tickets/${encodeURIComponent(ticketId)}`),

  replyTicket: (ticketId: string, message: string, files?: File[]) => {
    const path = `/tickets/${encodeURIComponent(ticketId)}/replies`;
    if (files && files.length > 0) {
      const fd = new FormData();
      fd.append('message', message);
      for (const f of files) fd.append('files', f);
      return supportFetch<{ ticket: SupportTicketItem; message: string }>('clinic', path, {
        method: 'POST',
        body: fd,
      });
    }
    return supportFetch<{ ticket: SupportTicketItem; message: string }>('clinic', path, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  },

  resolveTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'clinic',
      `/tickets/${encodeURIComponent(ticketId)}/resolve`,
      { method: 'POST' },
    ),

  reopenTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'clinic',
      `/tickets/${encodeURIComponent(ticketId)}/reopen`,
      { method: 'POST' },
    ),
};

export const adminSupportApi = {
  getMeta: () => supportFetch<AdminSupportMetaResponse>('admin', '/meta'),

  listTickets: (params: {
    source?: 'all' | 'patient' | 'clinic';
    status?: 'all' | TicketStatus;
    topup?: 'all' | 'pending' | 'credited';
    category?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.source && params.source !== 'all') qs.set('source', params.source);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.topup && params.topup !== 'all') qs.set('topup', params.topup);
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.search?.trim()) qs.set('search', params.search.trim());
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const query = qs.toString();
    return supportFetch<AdminSupportTicketListResponse>(
      'admin',
      `/tickets${query ? `?${query}` : ''}`,
    );
  },

  getTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem }>('admin', `/tickets/${encodeURIComponent(ticketId)}`),

  replyTicket: (ticketId: string, message: string, files?: File[]) => {
    const path = `/tickets/${encodeURIComponent(ticketId)}/replies`;
    if (files && files.length > 0) {
      const fd = new FormData();
      fd.append('message', message);
      for (const f of files) fd.append('files', f);
      return supportFetch<{ ticket: SupportTicketItem; message: string }>('admin', path, {
        method: 'POST',
        body: fd,
      });
    }
    return supportFetch<{ ticket: SupportTicketItem; message: string }>('admin', path, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  },

  resolveTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'admin',
      `/tickets/${encodeURIComponent(ticketId)}/resolve`,
      { method: 'POST' },
    ),

  reopenTicket: (ticketId: string) =>
    supportFetch<{ ticket: SupportTicketItem; message: string }>(
      'admin',
      `/tickets/${encodeURIComponent(ticketId)}/reopen`,
      { method: 'POST' },
    ),

  creditTicketTopup: (ticketId: string, payload: CreditTicketTopupPayload) =>
    supportFetch<CreditTicketTopupResponse>(
      'admin',
      `/tickets/${encodeURIComponent(ticketId)}/credit-topup`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  assignTicketPlan: (ticketId: string, payload: AssignTicketPlanPayload) =>
    supportFetch<AssignTicketPlanResponse>(
      'admin',
      `/tickets/${encodeURIComponent(ticketId)}/assign-plan`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
};
