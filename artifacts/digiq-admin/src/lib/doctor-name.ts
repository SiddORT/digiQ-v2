export const DOCTOR_SALUTATIONS = [
  'Dr.',
  'Prof.',
  'Prof. Dr.',
  'Mr.',
  'Mrs.',
  'Ms.',
] as const;

export type DoctorSalutation = (typeof DOCTOR_SALUTATIONS)[number];

export const DEFAULT_DOCTOR_SALUTATION: DoctorSalutation = 'Dr.';
export const NO_SALUTATION_VALUE = '__none__';

export interface DoctorNameLike {
  salutation?: string | null;
  fullName?: string | null;
  displayName?: string | null;
}

const LEADING_SALUTATION_RE =
  /^(prof\.?\s+dr\.?|dr\.?|prof\.?|mrs\.?|ms\.?|mr\.?)(?:\s+|$)(.*)$/i;

export function stripLeadingSalutation(fullName: string | null | undefined): string {
  let remaining = (fullName || '').trim().replace(/\s+/g, ' ');
  while (remaining) {
    const match = LEADING_SALUTATION_RE.exec(remaining);
    if (!match) break;
    const tail = match[2].trim();
    if (!tail) break;
    remaining = tail;
  }
  return remaining;
}

export function formatDoctorName(
  doctor: DoctorNameLike | null | undefined,
  fallback = 'Doctor',
): string {
  if (!doctor) return fallback;
  const preformatted = (doctor.displayName || '').trim();
  if (preformatted) return preformatted;

  const cleanName = (doctor.fullName || '').trim().replace(/\s+/g, ' ');
  if (!cleanName) return fallback;

  const salutation = (doctor.salutation || '').trim();
  if (!salutation) return cleanName;

  const baseName = stripLeadingSalutation(cleanName) || cleanName;
  return `${salutation} ${baseName}`.trim();
}

export function salutationToSelectValue(salutation: string | null | undefined): string {
  const trimmed = (salutation || '').trim();
  return trimmed ? trimmed : NO_SALUTATION_VALUE;
}

export function selectValueToSalutation(value: string): string | null {
  if (!value || value === NO_SALUTATION_VALUE) return null;
  return value;
}
