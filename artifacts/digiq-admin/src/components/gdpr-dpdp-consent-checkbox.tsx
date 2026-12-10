import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';

interface GdprDpdpConsentCheckboxProps {
  id: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  accountLabel?: 'clinic' | 'patient';
  tone?: 'navy' | 'teal';
  hasError?: boolean;
  testId?: string;
  className?: string;
}

const PRIVACY_URL = `${import.meta.env.BASE_URL}privacy-policy`;
const TERMS_URL = `${import.meta.env.BASE_URL}terms-and-conditions`;

export function GdprDpdpConsentCheckbox({
  id,
  checked,
  onCheckedChange,
  accountLabel = 'patient',
  tone = 'teal',
  hasError = false,
  testId,
  className,
}: GdprDpdpConsentCheckboxProps) {
  const linkClass =
    tone === 'navy'
      ? 'font-semibold text-[#172C83] underline decoration-[#315CEB]/50 underline-offset-2 hover:text-[#315CEB]'
      : 'font-semibold text-[#0A7D8C] underline decoration-[#12BFD0]/60 underline-offset-2 hover:text-[#172C83]';

  return (
    <div
      className={cn(
        'rounded-xl border px-3.5 py-3 transition-colors',
        hasError
          ? 'border-rose-300 bg-rose-50/70'
          : tone === 'navy'
            ? 'border-[#DCE6F7] bg-[#F7FAFF]/90'
            : 'border-[#CBE4EA] bg-[#F5FCFD]',
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(Boolean(value))}
          aria-required="true"
          data-testid={testId}
          className={cn(
            'mt-0.5 shrink-0',
            tone === 'navy'
              ? 'border-[#9AB2DD] data-[state=checked]:border-[#172C83] data-[state=checked]:bg-[#172C83]'
              : 'border-[#7EC5D1] data-[state=checked]:border-[#0A7D8C] data-[state=checked]:bg-[#0A7D8C]',
          )}
        />
        <label
          htmlFor={id}
          className="cursor-pointer text-[12px] leading-relaxed text-[#334155]"
        >
          I have read and agree to DigiQ&apos;s{' '}
          <a
            href={PRIVACY_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={linkClass}
            data-testid={testId ? `${testId}-privacy-link` : undefined}
          >
            Privacy Policy
          </a>{' '}
          and{' '}
          <a
            href={TERMS_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={linkClass}
            data-testid={testId ? `${testId}-terms-link` : undefined}
          >
            Terms &amp; Conditions
          </a>
          , and explicitly consent to the collection and processing of{' '}
          {accountLabel === 'clinic' ? 'my clinic and account' : 'my personal'} data in
          accordance with <strong>GDPR</strong> and India&apos;s{' '}
          <strong>Digital Personal Data Protection (DPDP) Act, 2023</strong>.
        </label>
      </div>
    </div>
  );
}
