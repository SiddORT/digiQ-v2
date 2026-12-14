import { adminFetchJson } from '@/lib/auth';
export {
  extractTemplatePlaceholders,
  findUnrecognizedPlaceholders,
} from '@/lib/template-placeholders';

export type AudienceRole = 'clinic' | 'doctor' | 'patient' | 'admin';
export type AudienceFilter = 'all' | AudienceRole;
export type StatusFilter = 'all' | 'active' | 'inactive';

export interface CommunicationTemplateItem {
  id: string;
  channel: 'email' | 'sms';
  templateKey: string;
  name: string;
  description: string;
  subject: string;
  body: string;
  dltTemplateId: string;
  variables: string[];
  isActive: boolean;
  eventAvailable: boolean;
  eventUnavailableReason: string | null;
  updatedAt: string | null;
}

export const COMMUNICATION_TEMPLATES_API = `${import.meta.env.BASE_URL}api/communication-templates`;

export const SAMPLE_TEMPLATE_VALUES: Record<string, string> = {
  clinic_name: 'Apex Care Clinic',
  clinic_slug: 'apex-care-clinic',
  clinic_type: 'Individual Clinic',
  clinic_phone: '+919820011223',
  clinic_email: 'care@apexcareclinic.in',
  clinic_code: 'DIGIQ-0042',
  plan_name: 'DigiQ Pro Fixed Monthly',
  channel_label: 'SMS',
  usage_month_label: 'December 2026',
  used_count: '800',
  total_allowance: '1,000',
  remaining_count: '200',
  overage_count: '45',
  utilization_percent: '80',
  admin_clinic_url: 'https://app.digi-q.in/clinics',
  group_name: 'Apex Care Group',
  branch_name: 'Indiranagar Flagship Clinic',
  clinic_login_id: 'APEX-IND-01',
  password: 'Clinic@2026!',
  owner_name: 'Dr. Ananya Sharma',
  login_url: 'https://app.digi-q.in/clinic-login',
  reset_url: 'https://app.digi-q.in/clinic-reset-password?token=sample-reset-token',
  setup_url: 'https://app.digi-q.in/doctor-activate?token=sample-invite-token',
  support_url: 'https://app.digi-q.in/clinic-portal/support',
  portal_url: 'https://app.digi-q.in/my-tokens',
  admin_name: 'Priya Nair',
  role_name: 'Clinic Manager',
  invited_by_name: 'DigiQ Super Admin',
  expiry_hours: '48',
  otp: '482916',
  expiry_minutes: '10',
  changed_at: '09 Dec 2026, 11:30 AM IST',
  doctor_name: 'Ananya Sharma',
  patient_name: 'Aarav Mehta',
  patient_phone: '+919876543210',
  token_code: 'T-04',
  booking_date: '2026-12-10',
  slot_time: '10:00 AM – 12:00 PM',
  tentative_time: '10:45 AM',
  arrival_time: '10:35 AM',
  booking_source: 'QR Patient Booking',
  room_name: 'OPD Room 2 (Cabin B)',
  previous_room_name: 'OPD Room 1 (Cabin A)',
  queue_position: '5',
  patients_ahead: '2',
  miss_count: '1',
  session_status: 'Paused',
  status_label: 'Suspended',
  reason: 'Doctor called for an urgent hospital round',
  recipient_name: 'Aarav Mehta',
  responder_name: 'DigiQ Support',
  ticket_number: 'TKT-8X4P2M',
  ticket_subject: 'Appointment slot confirmation issue',
  category_label: 'Booking / Token Issue',
  reply_preview: 'We have reviewed your slot booking and updated your queue token.',
  summary_date: '10 Dec 2026',
  opds_run: '4',
  doctors_on_duty: '3',
  active_doctors: '6',
  active_branches: '3',
  clinics_count: '2',
  total_tokens: '48',
  completed_tokens: '41',
  active_tokens: '2',
  missed_tokens: '3',
  cancelled_tokens: '2',
  doctor_breakdown_rows:
    '<tr><td style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Dr. Ananya Sharma</td><td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td><td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">28</td><td align="right" style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">25</td></tr>' +
    '<tr><td style="padding:9px 12px;color:#172B4D;font-weight:600;">Dr. Vikram Rao</td><td align="right" style="padding:9px 10px;color:#4A5975;">2</td><td align="right" style="padding:9px 10px;color:#172B4D;font-weight:600;">20</td><td align="right" style="padding:9px 12px;color:#0F766E;font-weight:600;">16</td></tr>',
  branch_breakdown_rows:
    '<tr><td style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Indiranagar Flagship</td><td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td><td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#4A5975;">3</td><td align="right" style="padding:9px 8px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">30</td><td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">26</td></tr>' +
    '<tr><td style="padding:9px 10px;color:#172B4D;font-weight:600;">Koramangala Annex</td><td align="right" style="padding:9px 8px;color:#4A5975;">2</td><td align="right" style="padding:9px 8px;color:#4A5975;">3</td><td align="right" style="padding:9px 8px;color:#172B4D;font-weight:600;">18</td><td align="right" style="padding:9px 10px;color:#0F766E;font-weight:600;">15</td></tr>',
  clinic_breakdown_rows:
    '<tr><td style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">Apex Care Clinic — Indiranagar</td><td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#4A5975;">2</td><td align="right" style="padding:9px 10px;border-bottom:1px solid #EDF2FA;color:#172B4D;font-weight:600;">28</td><td align="right" style="padding:9px 12px;border-bottom:1px solid #EDF2FA;color:#0F766E;font-weight:600;">25</td></tr>' +
    '<tr><td style="padding:9px 12px;color:#172B4D;font-weight:600;">City Heart Centre</td><td align="right" style="padding:9px 10px;color:#4A5975;">1</td><td align="right" style="padding:9px 10px;color:#172B4D;font-weight:600;">14</td><td align="right" style="padding:9px 12px;color:#0F766E;font-weight:600;">12</td></tr>',
};

const SMS_GSM7_CHAR_MAP: Record<string, string> = {
  '\u2010': '-',
  '\u2011': '-',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u2032': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2033': '"',
  '\u2026': '...',
  '\u00b7': '-',
  '\u2022': '-',
  '\u00a0': ' ',
  '\u2002': ' ',
  '\u2003': ' ',
  '\u2004': ' ',
  '\u2005': ' ',
  '\u2006': ' ',
  '\u2007': ' ',
  '\u2008': ' ',
  '\u2009': ' ',
  '\u200a': ' ',
  '\u202f': ' ',
  '\u205f': ' ',
  '\u3000': ' ',
  '\u200b': '',
  '\ufeff': '',
};

const SMS_GSM7_REGEX =
  /[\u2010-\u2015\u2212\u2018-\u201b\u2032\u201c-\u201f\u2033\u2026\u00b7\u2022\u00a0\u2002-\u200a\u202f\u205f\u3000\u200b\ufeff]/g;

export function normalizeSmsText(text: string): string {
  if (!text) return '';
  return text.replace(SMS_GSM7_REGEX, (ch) => SMS_GSM7_CHAR_MAP[ch] ?? ch);
}

export function renderTemplateWithSample(text: string): string {
  return text.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    (_, key: string) => SAMPLE_TEMPLATE_VALUES[key] ?? `{{${key}}}`,
  );
}

export function renderSmsTemplateWithSample(text: string): string {
  return normalizeSmsText(renderTemplateWithSample(text));
}

export interface TextareaSelection {
  start: number;
  end: number;
}

export function insertTokenAtSelection(
  currentValue: string,
  token: string,
  selection: TextareaSelection | null,
): { nextValue: string; nextCursor: number } {
  const len = currentValue.length;
  const rawStart = selection ? selection.start : len;
  const rawEnd = selection ? selection.end : len;
  const start = Math.max(0, Math.min(len, rawStart));
  const end = Math.max(start, Math.min(len, rawEnd));
  const nextValue = currentValue.slice(0, start) + token + currentValue.slice(end);
  return {
    nextValue,
    nextCursor: start + token.length,
  };
}

export function inferTemplateAudience(
  t: Pick<CommunicationTemplateItem, 'templateKey' | 'name' | 'description'>,
): AudienceRole {
  const key = (t.templateKey || '').toLowerCase();
  if (key.startsWith('admin_')) return 'admin';
  if (key.startsWith('doctor_')) return 'doctor';
  if (
    key.startsWith('clinic_') ||
    key === 'appointment_booked_clinic' ||
    key === 'appointment_cancelled_by_patient'
  ) {
    return 'clinic';
  }
  if (
    key.startsWith('patient_') ||
    key.startsWith('appointment_') ||
    key.startsWith('token_') ||
    key.startsWith('queue_') ||
    key.startsWith('opd_') ||
    key === 'consultation_completed'
  ) {
    return 'patient';
  }
  const hay = `${key} ${t.name} ${t.description}`.toLowerCase();
  if (hay.includes('doctor')) return 'doctor';
  if (hay.includes('admin') || hay.includes('superadmin')) return 'admin';
  if (hay.includes('patient') || hay.includes('token') || hay.includes('queue')) return 'patient';
  return 'clinic';
}

export function audiencePillTone(role: AudienceRole): 'info' | 'teal' | 'navy' | 'warning' {
  if (role === 'clinic') return 'info';
  if (role === 'doctor') return 'warning';
  if (role === 'patient') return 'teal';
  return 'navy';
}

export async function toggleTemplateStatusRequest(
  id: string,
  isActive: boolean,
): Promise<{ message?: string; template?: CommunicationTemplateItem }> {
  return adminFetchJson<{ message?: string; template?: CommunicationTemplateItem }>(
    `${COMMUNICATION_TEMPLATES_API}/${id}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    },
    'Failed to update template status.',
  );
}
