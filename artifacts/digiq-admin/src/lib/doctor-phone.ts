/**
 * Strip a leading country code from a stored or pasted phone number when it
 * matches the selected `countryCode` (e.g. `+919372536005` with `+91` -> `9372536005`).
 *
 * Preserves local numbers that happen to start with the same digits as the
 * country code (e.g. a 10-digit Indian number `9123456789` with `+91`).
 */
export function stripMatchingCountryCode(
  rawPhone: string | null | undefined,
  countryCode: string | null | undefined,
): string {
  const trimmed = (rawPhone ?? '').trim();
  if (!trimmed) return '';

  const ccDigits = (countryCode ?? '').replace(/\D/g, '');
  if (!ccDigits) return trimmed;

  // Explicit international prefix (`+` or `00`) matching the selected country code.
  const explicitPrefixRe = new RegExp(
    `^(?:\\+|00)\\s*${ccDigits}(?=[\\s\\-()]*\\d)[\\s\\-]*`,
  );
  if (explicitPrefixRe.test(trimmed)) {
    const remainder = trimmed.replace(explicitPrefixRe, '').trim();
    if (remainder.replace(/\D/g, '').length >= 6) {
      return remainder;
    }
    return trimmed;
  }

  // Bare country-code digits without `+` / `00` (e.g. "919372536005" or "14155550199").
  // Only strip when total digits exceed 10 so valid 10-digit local numbers starting
  // with the same digits (such as Indian numbers starting with 91) stay intact.
  const allDigits = trimmed.replace(/\D/g, '');
  if (
    allDigits.startsWith(ccDigits) &&
    allDigits.length > 10 &&
    allDigits.length - ccDigits.length >= 6
  ) {
    const barePrefixRe = new RegExp(`^${ccDigits}[\\s\\-]*`);
    const remainder = trimmed.replace(barePrefixRe, '').trim();
    if (remainder.replace(/\D/g, '').length >= 6) {
      return remainder;
    }
  }

  return trimmed;
}

/**
 * Normalize a doctor phone input to digits-only local format after stripping
 * any leading country code that matches `countryCode`.
 */
export function normalizeLocalDoctorPhone(
  rawPhone: string | null | undefined,
  countryCode: string | null | undefined,
): string | null {
  const stripped = stripMatchingCountryCode(rawPhone, countryCode);
  if (!stripped) return null;
  const digits = stripped.replace(/\D/g, '');
  return digits || null;
}
