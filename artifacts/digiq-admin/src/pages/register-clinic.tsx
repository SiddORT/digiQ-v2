import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Network,
  Phone,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { IndiaLocationFields } from '@/components/india-location-fields';
import { GdprDpdpConsentCheckbox } from '@/components/gdpr-dpdp-consent-checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_INDIA_CITY,
  DEFAULT_INDIA_STATE,
  getDefaultCityForIndiaState,
  resolveIndiaCity,
  resolveIndiaState,
} from '@/lib/india-locations';
import { cn } from '@/lib/utils';

import type { ClinicTrialInfo } from '@/lib/clinic-api';

const REGISTER_BG_SRC = `${import.meta.env.BASE_URL}register-clinic-bg.jpg`;
const API_BASE = `${import.meta.env.BASE_URL}api/clinic-registration`;

type ClinicType = 'individual' | 'group';

interface OtpChannelInfo {
  attempted: boolean;
  sent: boolean;
  reason?: string | null;
}

interface SendOtpResponse {
  challengeId: string;
  phone: string;
  email: string | null;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  channels: {
    sms: OtpChannelInfo;
    email: OtpChannelInfo;
  };
  message: string;
  devOtp?: string;
}

interface VerifyOtpResponse {
  verified: boolean;
  verificationToken: string;
  phone: string;
  email: string | null;
  expiresInSeconds: number;
}

interface PincodeLookupResponse {
  pincode: string;
  country: string;
  state: string;
  city: string;
  countries: string[];
  states: string[];
  cities: string[];
}

interface CompletedClinic {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: ClinicType;
  phone: string;
  email: string | null;
  pincode: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
}

interface CompleteRegistrationResponse {
  clinic: CompletedClinic & { trial?: ClinicTrialInfo };
  trial?: ClinicTrialInfo;
  welcomeEmailSent: boolean;
  welcomeEmailNote: string | null;
  loginPath: string;
}

function localSlugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function evaluatePasswordRules(password: string) {
  return [
    { key: 'length', label: 'At least 8 characters', met: password.length >= 8 },
    { key: 'upper', label: 'One uppercase letter', met: /[A-Z]/.test(password) },
    { key: 'lower', label: 'One lowercase letter', met: /[a-z]/.test(password) },
    { key: 'digit', label: 'One number', met: /\d/.test(password) },
    { key: 'special', label: 'One special character', met: /[^A-Za-z0-9]/.test(password) },
  ];
}

export function RegisterClinicPage() {
  // Step state: 1 = Contact + OTP, 2 = Clinic Details, 3 = Completed
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Contact & OTP
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [challengeId, setChallengeId] = useState('');
  const [normalizedPhone, setNormalizedPhone] = useState('');
  const [normalizedEmail, setNormalizedEmail] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [otpInfo, setOtpInfo] = useState<SendOtpResponse | null>(null);
  const [otpStatus, setOtpStatus] = useState<'idle' | 'error' | 'success'>('idle');
  const [otpFeedbackNonce, setOtpFeedbackNonce] = useState(0);
  const [otpFocused, setOtpFocused] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [otpWaitKind, setOtpWaitKind] = useState<'cooldown' | 'rate_limit' | null>(null);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Verified session
  const [verificationToken, setVerificationToken] = useState('');

  // Step 2: Clinic details
  const [clinicName, setClinicName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugChecking, setSlugChecking] = useState(false);
  const [slugAdjusted, setSlugAdjusted] = useState(false);
  const [clinicType, setClinicType] = useState<ClinicType>('individual');

  // Individual address fields
  const [pincode, setPincode] = useState('');
  const [pincodeLoading, setPincodeLoading] = useState(false);
  const [pincodeError, setPincodeError] = useState<string | null>(null);
  const [countryOptions, setCountryOptions] = useState<string[]>(['India']);
  const [country, setCountry] = useState('India');
  const [stateVal, setStateVal] = useState(DEFAULT_INDIA_STATE);
  const [city, setCity] = useState(DEFAULT_INDIA_CITY);
  const [addressLine1, setAddressLine1] = useState('');
  const [addressLine2, setAddressLine2] = useState('');

  // Credentials
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);

  // Step 3: Completion
  const [completed, setCompleted] = useState<CompleteRegistrationResponse | null>(null);

  const lastLookedUpPincodeRef = useRef<string>('');

  const isCooldownActive = resendCooldown > 0;
  const isOtpWaitActive = otpWaitKind !== null && resendCooldown > 0;
  const otpWaitMessage = isOtpWaitActive
    ? otpWaitKind === 'rate_limit'
      ? `Too many OTP requests. Please try again in ${resendCooldown} ${resendCooldown === 1 ? 'second' : 'seconds'}.`
      : `Please wait ${resendCooldown} ${resendCooldown === 1 ? 'second' : 'seconds'} before requesting another OTP.`
    : null;
  const step1AlertMessage = step1Error ?? otpWaitMessage;
  const otpStatusHeading = '6-digit verification OTP generated & sent on this number';

  // Resend cooldown countdown
  useEffect(() => {
    if (!isCooldownActive) {
      setOtpWaitKind(null);
      return;
    }
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isCooldownActive]);

  // Debounced slug lookup when clinicName changes
  useEffect(() => {
    const trimmed = clinicName.trim();
    if (!trimmed) {
      setSlug('');
      setSlugAdjusted(false);
      setSlugChecking(false);
      return;
    }

    const immediate = localSlugify(trimmed);
    setSlug(immediate);
    setSlugChecking(true);

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `${API_BASE}/slug-preview?name=${encodeURIComponent(trimmed)}`,
          { signal: controller.signal },
        );
        if (!res.ok) return;
        const data = await res.json();
        if (data.slug) {
          setSlug(data.slug);
          setSlugAdjusted(data.available === false);
        }
      } catch {
        // Ignore aborts or transient errors; local preview remains visible
      } finally {
        setSlugChecking(false);
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [clinicName]);

  // Automatic Indian pincode lookup when 6 digits entered for Individual clinic
  useEffect(() => {
    if (clinicType !== 'individual') return;
    const cleanPin = pincode.trim();

    if (cleanPin.length < 6) {
      setPincodeError(null);
      if (lastLookedUpPincodeRef.current) {
        lastLookedUpPincodeRef.current = '';
      }
      return;
    }

    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
      setPincodeError('Please enter a valid 6-digit Indian pincode.');
      return;
    }

    if (lastLookedUpPincodeRef.current === cleanPin) return;

    const controller = new AbortController();
    setPincodeLoading(true);
    setPincodeError(null);

    (async () => {
      try {
        const res = await fetch(`${API_BASE}/pincode/${encodeURIComponent(cleanPin)}`, {
          signal: controller.signal,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          setPincodeError(body.error || 'Could not find address details for this pincode.');
          lastLookedUpPincodeRef.current = '';
          return;
        }
        const data = body as PincodeLookupResponse;
        lastLookedUpPincodeRef.current = cleanPin;
        const nextCountry = data.country?.trim() || 'India';
        setCountryOptions(data.countries?.length ? data.countries : [nextCountry]);
        setCountry(nextCountry);
        const matchedState = resolveIndiaState(data.state) ?? data.state?.trim() ?? '';
        if (matchedState) {
          setStateVal(matchedState);
          const matchedCity =
            resolveIndiaCity(matchedState, data.city, data.cities) ??
            data.city?.trim() ??
            getDefaultCityForIndiaState(matchedState);
          if (matchedCity) {
            setCity(matchedCity);
          }
        }
        setPincodeError(null);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setPincodeError('Unable to look up pincode right now. Please try again.');
        }
      } finally {
        setPincodeLoading(false);
      }
    })();

    return () => controller.abort();
  }, [pincode, clinicType]);

  const passwordRules = useMemo(() => evaluatePasswordRules(password), [password]);
  const allPasswordRulesMet = passwordRules.every((r) => r.met);
  const passwordsMatch = password.length > 0 && password === confirmPassword;

  async function handleSendOtp(e?: FormEvent) {
    if (e) e.preventDefault();
    if (isOtpWaitActive) return;
    setStep1Error(null);
    setOtpWaitKind(null);

    const trimmedPhone = phone.trim();
    if (!trimmedPhone) {
      setStep1Error('Mobile number is required.');
      return;
    }

    setSendingOtp(true);
    try {
      const res = await fetch(`${API_BASE}/otp/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone: trimmedPhone,
          email: email.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const retrySeconds = Number(body.retryAfterSeconds);
        if (res.status === 429 && Number.isFinite(retrySeconds) && retrySeconds > 0) {
          setResendCooldown(Math.ceil(retrySeconds));
          setOtpWaitKind(body.code === 'RATE_LIMITED' ? 'rate_limit' : 'cooldown');
          setStep1Error(null);
        } else {
          setOtpWaitKind(null);
          setStep1Error(body.error || 'Could not send OTP. Please check your details and try again.');
        }
        return;
      }

      const data = body as SendOtpResponse;
      setOtpInfo(data);
      setChallengeId(data.challengeId);
      setNormalizedPhone(data.phone);
      setNormalizedEmail(data.email);
      setOtpSent(true);
      setOtp('');
      setOtpStatus('idle');
      setOtpWaitKind(null);
      setResendCooldown(data.resendAfterSeconds || 30);
    } catch {
      setStep1Error('Network error while requesting OTP. Please try again.');
    } finally {
      setSendingOtp(false);
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    setStep1Error(null);

    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setOtpStatus('error');
      setOtpFeedbackNonce((n) => n + 1);
      setStep1Error('Please enter the 6-digit verification OTP.');
      return;
    }

    setVerifyingOtp(true);
    try {
      const res = await fetch(`${API_BASE}/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId,
          otp: cleanOtp,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOtpStatus('error');
        setOtpFeedbackNonce((n) => n + 1);
        setStep1Error(body.error || 'Invalid or expired OTP.');
        return;
      }
      const data = body as VerifyOtpResponse;
      setOtpStatus('success');
      setOtpFeedbackNonce((n) => n + 1);
      setVerificationToken(data.verificationToken);
      setNormalizedPhone(data.phone);
      setNormalizedEmail(data.email);
      window.setTimeout(() => {
        setStep(2);
      }, 750);
    } catch {
      setOtpStatus('error');
      setOtpFeedbackNonce((n) => n + 1);
      setStep1Error('Network error while verifying OTP. Please try again.');
    } finally {
      setVerifyingOtp(false);
    }
  }

  async function handleCompleteRegistration(e: FormEvent) {
    e.preventDefault();
    setStep2Error(null);

    if (clinicName.trim().length < 2) {
      setStep2Error('Please enter your clinic name (at least 2 characters).');
      return;
    }

    if (clinicType === 'individual') {
      if (!/^[1-9][0-9]{5}$/.test(pincode.trim())) {
        setStep2Error('Please enter a valid 6-digit Indian pincode.');
        return;
      }
      if (!country || !stateVal || !city) {
        setStep2Error('Please select Country, State, and City.');
        return;
      }
      if (!addressLine1.trim()) {
        setStep2Error('Address Line 1 is required for an Individual clinic.');
        return;
      }
    }

    if (!allPasswordRulesMet) {
      setStep2Error('Please ensure your password satisfies all security requirements.');
      return;
    }

    if (!passwordsMatch) {
      setStep2Error('Password and Confirm Password must match.');
      return;
    }

    if (!consentAccepted) {
      setStep2Error(
        'Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to complete clinic registration.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verificationToken,
          clinicName: clinicName.trim(),
          slug: slug || undefined,
          clinicType,
          password,
          confirmPassword,
          consentAccepted,
          ...(clinicType === 'individual'
            ? {
                pincode: pincode.trim(),
                country,
                state: stateVal,
                city,
                addressLine1: addressLine1.trim(),
                addressLine2: addressLine2.trim() || null,
              }
            : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStep2Error(body.error || 'Could not complete registration. Please check your details.');
        return;
      }

      setCompleted(body as CompleteRegistrationResponse);
      setStep(3);
    } catch {
      setStep2Error('Network error while submitting registration. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleChangeContact() {
    setOtpSent(false);
    setChallengeId('');
    setOtp('');
    setOtpInfo(null);
    setStep1Error(null);
    setOtpWaitKind(null);
  }

  const metPasswordCount =
    passwordRules.filter((r) => r.met).length + (passwordsMatch ? 1 : 0);

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={REGISTER_BG_SRC}
      imageAlt="Modern sunlit clinic reception desk during DigiQ onboarding"
      imageClassName="object-[55%_22%] lg:object-[50%_26%]"
      backHref="/"
      backLabel="Back to home"
      backTestId="link-back-home"
      cardClassName="max-w-[540px]"
      badge="Clinic Onboarding"
      badgeIcon={<Building2 className="h-3 w-3" />}
      title={step === 3 ? 'Welcome to DigiQ' : 'Register Your Clinic'}
      subtitle={
        step === 1
          ? 'Verify your mobile number (and optional email) with a 6-digit OTP to start your clinic setup.'
          : step === 2
            ? 'Configure your clinic identity, practice type, location details, and account password.'
            : 'Your clinic account is active and ready for doctor setup and QR check-ins.'
      }
      mobileHeroBadge={
        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#0B1B4D]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]" />
          <span>2-Step Setup · Live in 5 mins</span>
        </div>
      }
      photoHighlight={
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[#93C5FD]">
              <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
              Fast-Track Clinic Onboarding
            </div>
            <p className="max-w-md text-[22px] font-bold leading-snug tracking-tight text-white">
              Launch your digital OPD queue in under 5 minutes.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5 rounded-2xl border border-white/15 bg-[#0A1847]/72 p-2.5 shadow-[0_16px_40px_-12px_rgba(7,18,56,0.65)] backdrop-blur-md">
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <QrCode className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Instant QR</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Print-ready desk &amp; doctor posters
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <CalendarCheck2 className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>30-Day Slots</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Live OPD &amp; token scheduling
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Zero Hardware</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Runs on any desk or phone
              </p>
            </div>
          </div>
        </div>
      }
      footer={
        step !== 3 ? (
          <div className="text-center lg:text-left">
            Already registered?{' '}
            <Link href="/clinic-login" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
              Sign in to Clinic Portal
            </Link>
          </div>
        ) : undefined
      }
    >
      {/* Stepper Indicator */}
      {step !== 3 && (
        <>
          <div
            className="mb-4 flex items-start gap-2.5 rounded-2xl border border-emerald-200/90 bg-gradient-to-r from-emerald-50/95 via-teal-50/75 to-sky-50/70 px-3.5 py-2.5 text-emerald-950 shadow-2xs"
            data-testid="banner-register-free-trial"
          >
            <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-emerald-600 text-white shadow-2xs">
              <CalendarCheck2 className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1 text-xs leading-relaxed">
              <span className="font-bold text-emerald-900">Includes an automatic 30-day Free Trial</span>{' '}
              <span className="text-emerald-800">
                — start immediately with up to <strong>1 branch</strong> and <strong>1 doctor</strong>{' '}
                during the trial period. No card required.
              </span>
            </div>
          </div>

          <div
            className="mb-6 grid grid-cols-2 gap-2 rounded-2xl border border-[#DCE6F7] bg-[#F5F8FF]/90 p-1.5"
            data-testid="registration-stepper"
          >
          <div
            className={cn(
              'flex items-center gap-2.5 rounded-xl px-3 py-2 transition-all',
              step === 1
                ? 'bg-white shadow-xs ring-1 ring-[#D4E2FA]'
                : 'bg-emerald-50/80 ring-1 ring-emerald-200/80',
            )}
          >
            <span
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                step > 1
                  ? 'bg-emerald-600 text-white'
                  : 'bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white',
              )}
            >
              {step > 1 ? <Check className="h-3.5 w-3.5" /> : '1'}
            </span>
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#7A8BA6]">
                Step 1
              </div>
              <div
                className={cn(
                  'truncate text-xs font-bold',
                  step === 1 ? 'text-[#172B4D]' : 'text-emerald-800',
                )}
              >
                Verify Contact
              </div>
            </div>
          </div>

          <div
            className={cn(
              'flex items-center gap-2.5 rounded-xl px-3 py-2 transition-all',
              step === 2 ? 'bg-white shadow-xs ring-1 ring-[#D4E2FA]' : 'opacity-75',
            )}
          >
            <span
              className={cn(
                'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                step === 2
                  ? 'bg-gradient-to-br from-[#172C83] to-[#315CEB] text-white'
                  : 'bg-[#E5EDF9] text-[#64748B]',
              )}
            >
              2
            </span>
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#7A8BA6]">
                Step 2
              </div>
              <div
                className={cn(
                  'truncate text-xs font-bold',
                  step === 2 ? 'text-[#172B4D]' : 'text-[#64748B]',
                )}
              >
                Clinic Details
              </div>
            </div>
          </div>
        </div>
        </>
      )}

      {/* STEP 1: Contact & OTP Verification */}
      {step === 1 && (
        <div className="space-y-4">
          {step1AlertMessage && (
            <div
              role="alert"
              aria-live="polite"
              className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/95 px-3.5 py-3 text-[13px] text-red-800"
              data-testid="error-step-1"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{step1AlertMessage}</span>
            </div>
          )}

          {!otpSent ? (
            <form onSubmit={handleSendOtp} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="reg-phone" className="text-[13px] font-semibold text-[#172B4D]">
                  Mobile number <span className="text-red-500">*</span>
                </Label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7E96]" />
                  <Input
                    id="reg-phone"
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      if (otpWaitKind === 'cooldown') {
                        setOtpWaitKind(null);
                        setResendCooldown(0);
                      }
                      if (step1Error) setStep1Error(null);
                    }}
                    placeholder="+91 98765 43210"
                    className="h-11 rounded-xl border-[#D5E1F3] bg-white/95 pl-10 shadow-2xs focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                    data-testid="input-reg-phone"
                  />
                </div>
                <p className="text-[11.5px] text-[#64748B]">
                  Required. We will send a 6-digit verification OTP via SMS.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reg-email" className="text-[13px] font-semibold text-[#172B4D]">
                  Email address <span className="font-normal text-[#718096]">(optional)</span>
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7E96]" />
                  <Input
                    id="reg-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@clinic.in"
                    className="h-11 rounded-xl border-[#D5E1F3] bg-white/95 pl-10 shadow-2xs focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                    data-testid="input-reg-email"
                  />
                </div>
                <p className="text-[11.5px] text-[#64748B]">
                  If provided, the same OTP and your DigiQ welcome email will be sent here.
                </p>
              </div>

              <Button
                type="submit"
                disabled={sendingOtp || isOtpWaitActive}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(23,44,131,0.6)] hover:opacity-95"
                data-testid="button-send-otp"
              >
                {sendingOtp ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Sending OTP...
                  </>
                ) : isOtpWaitActive ? (
                  <>
                    <RefreshCw className="mr-2 h-4 w-4" />
                    Send OTP in {resendCooldown}s
                  </>
                ) : (
                  <>
                    Send Verification OTP
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div className="rounded-2xl border border-[#D4E3FC] bg-gradient-to-br from-[#F3F8FF] to-[#FAFCFF] p-4 text-[13px] text-[#172B4D]">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[#172C83]" data-testid="otp-status-heading">
                      {otpStatusHeading}
                    </p>
                    <p className="mt-1 text-xs text-[#4A5975]">
                      Mobile: <span className="font-semibold text-[#172B4D]">{normalizedPhone}</span>
                      {normalizedEmail && (
                        <>
                          {' · '}Email: <span className="font-semibold text-[#172B4D]">{normalizedEmail}</span>
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleChangeContact}
                    className="shrink-0 rounded-lg border border-[#D4E3FC] bg-white px-2.5 py-1 text-xs font-semibold text-[#315CEB] transition-colors hover:bg-[#EDF4FF] hover:text-[#172C83]"
                    data-testid="button-change-contact"
                  >
                    Edit
                  </button>
                </div>

                {otpInfo?.devOtp && (
                  <div
                    className="mt-3 rounded-xl border border-amber-200 bg-amber-50/95 px-3 py-2 text-xs text-amber-900"
                    data-testid="dev-otp-banner"
                  >
                    <span className="font-semibold">Development Preview OTP:</span>{' '}
                    <span className="font-mono text-sm font-bold tracking-widest">{otpInfo.devOtp}</span>{' '}
                    <span className="text-amber-700">(SMS/SMTP gateway not active in dev)</span>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="reg-otp" className="text-[13px] font-semibold text-[#172B4D]">
                    Enter 6-digit OTP
                  </Label>
                  {otpStatus === 'success' && (
                    <span
                      className="otp-digit-pop inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700"
                      data-testid="otp-status-success"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      OTP Verified
                    </span>
                  )}
                  {otpStatus === 'error' && (
                    <span
                      key={`err-badge-${otpFeedbackNonce}`}
                      className="otp-digit-pop inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-rose-600"
                      data-testid="otp-status-error"
                    >
                      <AlertCircle className="h-3.5 w-3.5" />
                      Wrong OTP
                    </span>
                  )}
                </div>

                <div
                  key={otpStatus === 'error' ? `otp-shake-${otpFeedbackNonce}` : 'otp-box'}
                  className={cn(
                    'relative',
                    otpStatus === 'error' && 'otp-shake',
                  )}
                >
                  <input
                    id="reg-otp"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    disabled={otpStatus === 'success'}
                    value={otp}
                    onFocus={() => setOtpFocused(true)}
                    onBlur={() => setOtpFocused(false)}
                    onChange={(e) => {
                      const next = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setOtp(next);
                      if (otpStatus !== 'idle') setOtpStatus('idle');
                      if (step1Error) setStep1Error(null);
                    }}
                    aria-label="Enter 6-digit OTP"
                    className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0"
                    data-testid="input-reg-otp"
                  />
                  <div className="grid grid-cols-6 gap-2 sm:gap-2.5" aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, idx) => {
                      const digit = otp[idx] || '';
                      const isActiveSlot =
                        otpFocused &&
                        otpStatus !== 'success' &&
                        (idx === otp.length || (otp.length === 6 && idx === 5));
                      return (
                        <div
                          key={`${idx}-${otpStatus === 'success' ? `ok-${otpFeedbackNonce}` : digit ? `d-${digit}` : 'empty'}`}
                          style={
                            otpStatus === 'success'
                              ? { animationDelay: `${idx * 55}ms` }
                              : undefined
                          }
                          className={cn(
                            'relative flex h-13 items-center justify-center rounded-xl border-2 font-mono text-xl font-extrabold transition-colors duration-200 select-none',
                            otpStatus === 'success'
                              ? 'otp-success-wave border-emerald-400 bg-emerald-50 text-emerald-700 shadow-[0_6px_16px_-8px_rgba(16,185,129,0.55)]'
                              : otpStatus === 'error'
                                ? 'border-rose-400 bg-rose-50/90 text-rose-600 shadow-[0_6px_16px_-8px_rgba(244,63,94,0.45)]'
                                : isActiveSlot
                                  ? 'border-[#315CEB] bg-[#F5F9FF] text-[#10235D] ring-4 ring-[#315CEB]/15'
                                  : digit
                                    ? 'border-[#94B8F7] bg-white text-[#10235D]'
                                    : 'border-[#D8E2F2] bg-[#FAFBFD] text-[#CBD5E1]',
                          )}
                        >
                          {digit ? (
                            <span className={otpStatus === 'idle' ? 'otp-digit-pop' : undefined}>
                              {digit}
                            </span>
                          ) : isActiveSlot ? (
                            <span className="h-5 w-0.5 animate-pulse rounded-full bg-[#315CEB]" />
                          ) : (
                            <span className="text-base font-normal text-[#CBD5E1]">•</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              <Button
                type="submit"
                disabled={verifyingOtp || otp.length !== 6 || otpStatus === 'success'}
                className={cn(
                  'group h-11 w-full rounded-xl text-[14px] font-semibold text-white transition-all',
                  otpStatus === 'success'
                    ? 'bg-emerald-600 hover:bg-emerald-600'
                    : 'bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] shadow-[0_10px_24px_-10px_rgba(23,44,131,0.6)] hover:opacity-95',
                )}
                data-testid="button-verify-otp"
              >
                {otpStatus === 'success' ? (
                  <>
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                    Verified! Continuing…
                  </>
                ) : verifyingOtp ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Verifying OTP...
                  </>
                ) : (
                  <>
                    Verify &amp; Continue
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>

              <div className="flex items-center justify-between pt-1 text-xs text-[#64748B]">
                <span>Didn&apos;t receive the code?</span>
                <button
                  type="button"
                  disabled={resendCooldown > 0 || sendingOtp}
                  onClick={() => handleSendOtp()}
                  className={cn(
                    'inline-flex items-center gap-1 font-semibold',
                    resendCooldown > 0 || sendingOtp
                      ? 'cursor-not-allowed text-[#9AA8C2]'
                      : 'text-[#315CEB] hover:text-[#172C83]',
                  )}
                  data-testid="button-resend-otp"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', sendingOtp && 'animate-spin')} />
                  {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* STEP 2: Clinic Details */}
      {step === 2 && (
        <form onSubmit={handleCompleteRegistration} className="space-y-4">
          {/* Verified Contact Pill */}
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-emerald-200/90 bg-emerald-50/85 px-3.5 py-2.5 text-xs text-emerald-900"
            data-testid="verified-contact-banner"
          >
            <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700">
              <ShieldCheck className="h-4 w-4" />
              Verified
            </span>
            <span className="font-semibold">{normalizedPhone}</span>
            {normalizedEmail && <span className="text-emerald-800/85">· {normalizedEmail}</span>}
          </div>

          {step2Error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/95 px-3.5 py-3 text-[13px] text-red-800"
              data-testid="error-step-2"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{step2Error}</span>
            </div>
          )}

          {/* Clinic Name + Auto Slug */}
          <div className="space-y-1.5">
            <Label htmlFor="reg-clinic-name" className="text-[13px] font-semibold text-[#172B4D]">
              Clinic / Hospital name <span className="text-red-500">*</span>
            </Label>
            <div className="relative">
              <Building2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7E96]" />
              <Input
                id="reg-clinic-name"
                required
                value={clinicName}
                onChange={(e) => setClinicName(e.target.value)}
                placeholder="e.g. Apex Care Polyclinic"
                className="h-11 rounded-xl border-[#D5E1F3] bg-white/95 pl-10 shadow-2xs focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                data-testid="input-reg-clinic-name"
              />
            </div>

            {clinicName.trim() && (
              <div
                className="flex items-center justify-between gap-2 rounded-xl border border-[#DCE6F7] bg-[#F5F9FF] px-3 py-2 text-xs"
                data-testid="clinic-slug-preview"
              >
                <div className="flex min-w-0 items-center gap-1.5 text-[#4A5975]">
                  <Globe className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                  <span className="shrink-0">Clinic URL:</span>
                  <span className="truncate font-mono font-bold text-[#172C83]" data-testid="text-clinic-slug">
                    /{slug || 'clinic'}
                  </span>
                </div>
                <span className="shrink-0 text-[11px] font-semibold">
                  {slugChecking ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#315CEB]" />
                  ) : slugAdjusted ? (
                    <span className="rounded-full bg-amber-100/90 px-2 py-0.5 text-amber-800">
                      Unique suffix
                    </span>
                  ) : (
                    <span className="rounded-full bg-emerald-100/90 px-2 py-0.5 text-emerald-800">
                      Available
                    </span>
                  )}
                </span>
              </div>
            )}
          </div>

          {/* Clinic Type Selector */}
          <div className="space-y-1.5">
            <Label className="text-[13px] font-semibold text-[#172B4D]">
              Clinic type <span className="text-red-500">*</span>
            </Label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setClinicType('individual')}
                className={cn(
                  'flex flex-col items-start rounded-2xl border p-3.5 text-left transition-all',
                  clinicType === 'individual'
                    ? 'border-[#315CEB] bg-[#F0F6FF] shadow-[0_8px_20px_-14px_rgba(49,92,235,0.5)] ring-2 ring-[#315CEB]/18'
                    : 'border-[#DCE6F7] bg-white/95 hover:border-[#A8C0EC] hover:bg-[#FAFCEF]/40',
                )}
                data-testid="button-type-individual"
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={cn(
                      'grid h-8 w-8 place-items-center rounded-xl transition-colors',
                      clinicType === 'individual'
                        ? 'bg-[#172C83] text-white'
                        : 'bg-[#EEF4FC] text-[#5F6F86]',
                    )}
                  >
                    <Building2 className="h-4 w-4" />
                  </span>
                  <span
                    className={cn(
                      'flex h-4 w-4 items-center justify-center rounded-full border',
                      clinicType === 'individual'
                        ? 'border-[#315CEB] bg-[#315CEB] text-white'
                        : 'border-[#CBD5E1]',
                    )}
                  >
                    {clinicType === 'individual' && <Check className="h-2.5 w-2.5" />}
                  </span>
                </div>
                <div className="mt-2.5 text-[13.5px] font-bold text-[#172B4D]">Individual</div>
                <div className="mt-0.5 text-[11px] leading-snug text-[#64748B]">
                  Single clinic with a physical address
                </div>
              </button>

              <button
                type="button"
                onClick={() => setClinicType('group')}
                className={cn(
                  'flex flex-col items-start rounded-2xl border p-3.5 text-left transition-all',
                  clinicType === 'group'
                    ? 'border-[#315CEB] bg-[#F0F6FF] shadow-[0_8px_20px_-14px_rgba(49,92,235,0.5)] ring-2 ring-[#315CEB]/18'
                    : 'border-[#DCE6F7] bg-white/95 hover:border-[#A8C0EC] hover:bg-[#FAFCEF]/40',
                )}
                data-testid="button-type-group"
              >
                <div className="flex w-full items-center justify-between">
                  <span
                    className={cn(
                      'grid h-8 w-8 place-items-center rounded-xl transition-colors',
                      clinicType === 'group'
                        ? 'bg-[#172C83] text-white'
                        : 'bg-[#EEF4FC] text-[#5F6F86]',
                    )}
                  >
                    <Network className="h-4 w-4" />
                  </span>
                  <span
                    className={cn(
                      'flex h-4 w-4 items-center justify-center rounded-full border',
                      clinicType === 'group'
                        ? 'border-[#315CEB] bg-[#315CEB] text-white'
                        : 'border-[#CBD5E1]',
                    )}
                  >
                    {clinicType === 'group' && <Check className="h-2.5 w-2.5" />}
                  </span>
                </div>
                <div className="mt-2.5 text-[13.5px] font-bold text-[#172B4D]">Group</div>
                <div className="mt-0.5 text-[11px] leading-snug text-[#64748B]">
                  Multi-branch clinic or hospital group
                </div>
              </button>
            </div>
          </div>

          {/* Conditional Address Section (Individual only) */}
          {clinicType === 'individual' && (
            <div
              className="space-y-3.5 rounded-2xl border border-[#DCE6F7] bg-[#F6FAFF]/90 p-4"
              data-testid="individual-address-section"
            >
              <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em] text-[#172C83]">
                <MapPin className="h-3.5 w-3.5 text-[#315CEB]" />
                Clinic Address
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="reg-pincode" className="text-[12px] font-semibold text-[#172B4D]">
                    Pincode <span className="text-red-500">*</span>
                  </Label>
                  <div className="relative">
                    <Input
                      id="reg-pincode"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={pincode}
                      onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="e.g. 400001"
                      className="h-10 rounded-xl border-[#D5E1F3] bg-white pr-9 font-mono focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                      data-testid="input-reg-pincode"
                    />
                    {pincodeLoading && (
                      <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-[#315CEB]" />
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12px] font-semibold text-[#172B4D]">
                    Country <span className="text-red-500">*</span>
                  </Label>
                  <Select
                    value={country}
                    onValueChange={setCountry}
                    disabled={countryOptions.length === 0}
                  >
                    <SelectTrigger
                      className="h-10 rounded-xl border-[#D5E1F3] bg-white"
                      data-testid="select-reg-country"
                    >
                      <SelectValue placeholder="Auto-filled from pincode" />
                    </SelectTrigger>
                    <SelectContent>
                      {countryOptions.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {pincodeError && (
                <p className="text-xs font-medium text-red-600" data-testid="error-pincode">
                  {pincodeError}
                </p>
              )}

              <IndiaLocationFields
                state={stateVal}
                city={city}
                onChange={({ state: nextState, city: nextCity }) => {
                  setStateVal(nextState);
                  setCity(nextCity);
                }}
                stateId="reg-state"
                cityId="reg-city"
                stateTestId="select-reg-state"
                cityTestId="select-reg-city"
                stateLabel="State"
                cityLabel="City"
                required
                gridClassName="grid gap-3 sm:grid-cols-2"
                labelClassName="text-[12px] font-semibold text-[#172B4D]"
                triggerClassName="h-10 rounded-xl border-[#D5E1F3] bg-white"
              />

              <div className="space-y-1.5">
                <Label htmlFor="reg-addr-1" className="text-[12px] font-semibold text-[#172B4D]">
                  Address Line 1 <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="reg-addr-1"
                  required
                  value={addressLine1}
                  onChange={(e) => setAddressLine1(e.target.value)}
                  placeholder="Building / Floor / Street name"
                  className="h-10 rounded-xl border-[#D5E1F3] bg-white focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                  data-testid="input-reg-address-1"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reg-addr-2" className="text-[12px] font-semibold text-[#172B4D]">
                  Address Line 2 <span className="font-normal text-[#718096]">(optional)</span>
                </Label>
                <Input
                  id="reg-addr-2"
                  value={addressLine2}
                  onChange={(e) => setAddressLine2(e.target.value)}
                  placeholder="Landmark / Locality"
                  className="h-10 rounded-xl border-[#D5E1F3] bg-white focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                  data-testid="input-reg-address-2"
                />
              </div>
            </div>
          )}

          {/* Password & Confirm Password */}
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="reg-password" className="text-[13px] font-semibold text-[#172B4D]">
                Password <span className="text-red-500">*</span>
              </Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7E96]" />
                <Input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  className="h-10 rounded-xl border-[#D5E1F3] bg-white/95 pl-10 pr-10 focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                  data-testid="input-reg-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reg-confirm-password" className="text-[13px] font-semibold text-[#172B4D]">
                Confirm Password <span className="text-red-500">*</span>
              </Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7E96]" />
                <Input
                  id="reg-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="h-10 rounded-xl border-[#D5E1F3] bg-white/95 pl-10 pr-10 focus-visible:border-[#315CEB] focus-visible:ring-[#315CEB]/20"
                  data-testid="input-reg-confirm-password"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((v) => !v)}
                  aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                >
                  {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>

          {/* Password Strength Checklist */}
          <div className="rounded-2xl border border-[#DCE6F7] bg-[#F7FAFF]/90 px-3.5 py-3">
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-bold uppercase tracking-wider text-[#5F6F86]">
                Password security
              </span>
              <span
                className={cn(
                  'font-semibold',
                  metPasswordCount === 6 ? 'text-emerald-700' : 'text-[#5F6F86]',
                )}
              >
                {metPasswordCount}/6 met
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
              {passwordRules.map((rule) => (
                <div
                  key={rule.key}
                  className={cn(
                    'flex items-center gap-1.5',
                    rule.met ? 'font-medium text-emerald-700' : 'text-[#64748B]',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full',
                      rule.met ? 'bg-emerald-600 text-white' : 'bg-[#DCE6F7]',
                    )}
                  >
                    {rule.met && <Check className="h-2.5 w-2.5" />}
                  </span>
                  <span>{rule.label}</span>
                </div>
              ))}
              <div
                className={cn(
                  'flex items-center gap-1.5',
                  passwordsMatch ? 'font-medium text-emerald-700' : 'text-[#64748B]',
                )}
              >
                <span
                  className={cn(
                    'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full',
                    passwordsMatch ? 'bg-emerald-600 text-white' : 'bg-[#DCE6F7]',
                  )}
                >
                  {passwordsMatch && <Check className="h-2.5 w-2.5" />}
                </span>
                <span>Passwords match</span>
              </div>
            </div>
          </div>

          <GdprDpdpConsentCheckbox
            id="register-clinic-consent"
            checked={consentAccepted}
            onCheckedChange={(checked) => {
              setConsentAccepted(checked);
              if (checked && step2Error?.includes('Privacy Policy')) {
                setStep2Error(null);
              }
            }}
            accountLabel="clinic"
            tone="navy"
            hasError={Boolean(step2Error?.includes('Privacy Policy') && !consentAccepted)}
            testId="checkbox-clinic-consent"
          />

          <Button
            type="submit"
            disabled={submitting}
            className="group mt-1 h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(23,44,131,0.6)] hover:opacity-95"
            data-testid="button-register-clinic-submit"
          >
            {submitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Creating Clinic Account...
              </>
            ) : (
              <>
                Complete Clinic Registration
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      )}

      {/* STEP 3: Registration Complete */}
      {step === 3 && completed && (
        <div className="space-y-4" data-testid="status-register-clinic">
          <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/95 to-white p-5 text-emerald-950 shadow-xs">
            <div className="flex items-start gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-600 text-white shadow-xs">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-bold text-emerald-900">
                  Clinic registered successfully
                </div>
                <p className="mt-1 text-[13px] text-emerald-800">
                  <strong>{completed.clinic.clinicName}</strong> is now active on DigiQ.
                </p>

                <div className="mt-3.5 space-y-2 rounded-xl border border-emerald-200/80 bg-white/90 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Clinic Slug</span>
                    <span className="font-mono font-bold text-[#172C83]" data-testid="completed-clinic-slug">
                      /{completed.clinic.slug}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Clinic Type</span>
                    <span className="font-semibold capitalize text-[#172B4D]">
                      {completed.clinic.clinicType}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#64748B]">Mobile</span>
                    <span className="font-medium text-[#172B4D]">{completed.clinic.phone}</span>
                  </div>
                  {completed.clinic.email && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#64748B]">Email</span>
                      <span className="font-medium text-[#172B4D]">{completed.clinic.email}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 border-t border-emerald-100 pt-2">
                    <span className="text-[#64748B]">Free Trial</span>
                    <span className="font-bold text-emerald-700" data-testid="completed-clinic-trial">
                      30-Day Free Trial Active
                      {(completed.trial?.trialEndDateDisplay || completed.clinic.trial?.trialEndDateDisplay)
                        ? ` (ends ${completed.trial?.trialEndDateDisplay || completed.clinic.trial?.trialEndDateDisplay})`
                        : ''}
                    </span>
                  </div>
                </div>

                <div
                  className="mt-3 rounded-xl border border-emerald-200 bg-emerald-100/60 px-3 py-2 text-xs text-emerald-900"
                  data-testid="completed-trial-limits-note"
                >
                  During your 30-day free trial, you can manage up to <strong>1 branch</strong> and{' '}
                  <strong>1 doctor</strong>. Enroll in a plan before the trial ends so patient booking stays uninterrupted.
                </div>

                {completed.clinic.email && (
                  <p className="mt-3 text-xs text-emerald-800" data-testid="welcome-email-status">
                    {completed.welcomeEmailSent
                      ? `A Welcome to DigiQ email has been sent to ${completed.clinic.email} with next steps to add doctors and generate your QR code.`
                      : `Registration saved. Welcome email to ${completed.clinic.email} could not be dispatched (${completed.welcomeEmailNote || 'SMTP not enabled'}).`}
                  </p>
                )}
              </div>
            </div>
          </div>

          <Link href="/clinic-login" className="block">
            <Button
              className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(23,44,131,0.6)] hover:opacity-95"
              data-testid="link-go-clinic-login"
            >
              Sign in to Clinic Portal
              <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </Button>
          </Link>
        </div>
      )}
    </PortalSplitLayout>
  );
}
