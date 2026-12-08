import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Network,
  Phone,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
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
import { cn } from '@/lib/utils';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;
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
  clinic: CompletedClinic;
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
    { key: 'length', label: 'At least 12 characters', met: password.length >= 12 },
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
  const [countryOptions, setCountryOptions] = useState<string[]>([]);
  const [stateOptions, setStateOptions] = useState<string[]>([]);
  const [cityOptions, setCityOptions] = useState<string[]>([]);
  const [country, setCountry] = useState('');
  const [stateVal, setStateVal] = useState('');
  const [city, setCity] = useState('');
  const [addressLine1, setAddressLine1] = useState('');
  const [addressLine2, setAddressLine2] = useState('');

  // Credentials
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);

  // Step 3: Completion
  const [completed, setCompleted] = useState<CompleteRegistrationResponse | null>(null);

  const lastLookedUpPincodeRef = useRef<string>('');

  // Resend cooldown countdown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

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
        setCountryOptions([]);
        setStateOptions([]);
        setCityOptions([]);
        setCountry('');
        setStateVal('');
        setCity('');
      }
      return;
    }

    if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
      setPincodeError('Please enter a valid 6-digit Indian pincode.');
      setCountryOptions([]);
      setStateOptions([]);
      setCityOptions([]);
      setCountry('');
      setStateVal('');
      setCity('');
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
          setCountryOptions([]);
          setStateOptions([]);
          setCityOptions([]);
          setCountry('');
          setStateVal('');
          setCity('');
          lastLookedUpPincodeRef.current = '';
          return;
        }
        const data = body as PincodeLookupResponse;
        lastLookedUpPincodeRef.current = cleanPin;
        setCountryOptions(data.countries || (data.country ? [data.country] : []));
        setStateOptions(data.states || (data.state ? [data.state] : []));
        setCityOptions(data.cities || (data.city ? [data.city] : []));
        setCountry(data.country || '');
        setStateVal(data.state || '');
        setCity(data.city || '');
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
    setStep1Error(null);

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
        if (body.retryAfterSeconds) {
          setResendCooldown(Number(body.retryAfterSeconds));
        }
        setStep1Error(body.error || 'Could not send OTP. Please check your details and try again.');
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
        setStep2Error('Please wait for pincode lookup to populate Country, State, and City.');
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
  }

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#10235D]">
      <img
        src={BG_SRC}
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center select-none"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-gradient-to-br from-[#0B1B4D]/90 via-[#172C83]/78 to-[#0B2347]/88"
      />
      <div aria-hidden="true" className="grid-lines pointer-events-none fixed inset-0 opacity-55" />

      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-xl flex-col items-center justify-center px-4 py-8 sm:px-6">
        <div className="mb-4 w-full">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[12px] font-semibold text-white/90 backdrop-blur-md transition-colors hover:bg-white/20"
            data-testid="link-back-portals"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All portals
          </Link>
        </div>

        <div className="rise w-full rounded-2xl border border-white/40 bg-white/[0.96] p-6 shadow-[0_24px_60px_-15px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-8">
          <div className="mb-5 flex flex-col items-center text-center">
            <DigiQLogo imgClassName="h-20 sm:h-22" />
            <div className="mt-4 h-px w-full bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
            <span className="mt-4 rounded-full bg-[#EAF3FF] px-3 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#172C83]">
              Clinic Onboarding
            </span>
            <h1 className="mt-2.5 text-xl font-extrabold tracking-tight text-[#172B4D]">
              {step === 3 ? 'Welcome to DigiQ' : 'Register Your Clinic'}
            </h1>
            <p className="mt-1 text-[13px] text-[#718096]">
              {step === 1 && 'Verify your mobile number (and optional email) with a one-time passcode.'}
              {step === 2 && 'Set up your clinic identity, location details, and account password.'}
              {step === 3 && 'Your clinic account is active and ready for onboarding.'}
            </p>
          </div>

          {/* Stepper Indicator */}
          {step !== 3 && (
            <div className="mb-6 flex items-center justify-center gap-2" data-testid="registration-stepper">
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold',
                    step > 1
                      ? 'bg-emerald-600 text-white'
                      : 'bg-[#172C83] text-white',
                  )}
                >
                  {step > 1 ? <Check className="h-3.5 w-3.5" /> : '1'}
                </span>
                <span className={cn('text-xs font-semibold', step === 1 ? 'text-[#172B4D]' : 'text-emerald-700')}>
                  Verify Contact
                </span>
              </div>
              <div className={cn('h-px w-10', step > 1 ? 'bg-emerald-400' : 'bg-[#D8E2F2]')} />
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold',
                    step === 2
                      ? 'bg-[#172C83] text-white'
                      : 'bg-[#EAF0FA] text-[#718096]',
                  )}
                >
                  2
                </span>
                <span className={cn('text-xs font-semibold', step === 2 ? 'text-[#172B4D]' : 'text-[#718096]')}>
                  Clinic Details
                </span>
              </div>
            </div>
          )}

          {/* STEP 1: Contact & OTP Verification */}
          {step === 1 && (
            <div className="space-y-4">
              {step1Error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[13px] text-red-800"
                  data-testid="error-step-1"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{step1Error}</span>
                </div>
              )}

              {!otpSent ? (
                <form onSubmit={handleSendOtp} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="reg-phone" className="text-[13px] font-semibold text-[#172B4D]">
                      Mobile number <span className="text-red-500">*</span>
                    </Label>
                    <div className="relative">
                      <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                      <Input
                        id="reg-phone"
                        type="tel"
                        required
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="+91 98765 43210"
                        className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                        data-testid="input-reg-phone"
                      />
                    </div>
                    <p className="text-[11px] text-[#718096]">
                      Required. We will send a 6-digit verification OTP via SMS.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="reg-email" className="text-[13px] font-semibold text-[#172B4D]">
                      Email address <span className="font-normal text-[#718096]">(optional)</span>
                    </Label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                      <Input
                        id="reg-email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="admin@clinic.in"
                        className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                        data-testid="input-reg-email"
                      />
                    </div>
                    <p className="text-[11px] text-[#718096]">
                      If provided, the same OTP and your DigiQ welcome email will be sent here.
                    </p>
                  </div>

                  <Button
                    type="submit"
                    disabled={sendingOtp}
                    className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white hover:opacity-95"
                    data-testid="button-send-otp"
                  >
                    {sendingOtp ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Sending OTP...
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
                  <div className="rounded-xl border border-[#D8E5FA] bg-[#F4F8FF] p-3.5 text-[13px] text-[#172B4D]">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-[#172C83]">{otpInfo?.message}</p>
                        <p className="mt-1 text-xs text-[#4A5975]">
                          Mobile: <span className="font-medium text-[#172B4D]">{normalizedPhone}</span>
                          {normalizedEmail && (
                            <>
                              {' · '}Email: <span className="font-medium text-[#172B4D]">{normalizedEmail}</span>
                            </>
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={handleChangeContact}
                        className="shrink-0 text-xs font-semibold text-[#315CEB] hover:text-[#172C83]"
                        data-testid="button-change-contact"
                      >
                        Edit
                      </button>
                    </div>

                    {otpInfo?.devOtp && (
                      <div
                        className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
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
                        : 'bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] hover:opacity-95',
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
                        Verify & Continue
                        <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </>
                    )}
                  </Button>

                  <div className="flex items-center justify-between pt-1 text-xs text-[#718096]">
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
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2.5 text-xs text-emerald-900"
                data-testid="verified-contact-banner"
              >
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <ShieldCheck className="h-4 w-4" />
                  Verified
                </span>
                <span className="font-medium">{normalizedPhone}</span>
                {normalizedEmail && <span className="text-emerald-800/85">· {normalizedEmail}</span>}
              </div>

              {step2Error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-[13px] text-red-800"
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
                  <Building2 className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="reg-clinic-name"
                    required
                    value={clinicName}
                    onChange={(e) => setClinicName(e.target.value)}
                    placeholder="e.g. Apex Care Polyclinic"
                    className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10"
                    data-testid="input-reg-clinic-name"
                  />
                </div>

                {clinicName.trim() && (
                  <div
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#E2EAF6] bg-[#F7FAFF] px-3 py-2 text-xs"
                    data-testid="clinic-slug-preview"
                  >
                    <div className="flex min-w-0 items-center gap-1.5 text-[#4A5975]">
                      <Globe className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                      <span className="shrink-0">Clinic URL:</span>
                      <span className="truncate font-mono font-semibold text-[#172C83]" data-testid="text-clinic-slug">
                        /{slug || 'clinic'}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] font-medium text-[#718096]">
                      {slugChecking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#315CEB]" />
                      ) : slugAdjusted ? (
                        <span className="text-amber-700">Unique suffix applied</span>
                      ) : (
                        <span className="text-emerald-700">Available</span>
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
                      'flex flex-col items-start rounded-xl border p-3.5 text-left transition-all',
                      clinicType === 'individual'
                        ? 'border-[#315CEB] bg-[#F0F6FF] ring-2 ring-[#315CEB]/20'
                        : 'border-[#D8E2F2] bg-white hover:border-[#A8C0EC]',
                    )}
                    data-testid="button-type-individual"
                  >
                    <div className="flex w-full items-center justify-between">
                      <Building2
                        className={cn(
                          'h-4 w-4',
                          clinicType === 'individual' ? 'text-[#172C83]' : 'text-[#718096]',
                        )}
                      />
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
                    <div className="mt-2 text-[13px] font-bold text-[#172B4D]">Individual</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[#718096]">
                      Single clinic with a physical address
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setClinicType('group')}
                    className={cn(
                      'flex flex-col items-start rounded-xl border p-3.5 text-left transition-all',
                      clinicType === 'group'
                        ? 'border-[#315CEB] bg-[#F0F6FF] ring-2 ring-[#315CEB]/20'
                        : 'border-[#D8E2F2] bg-white hover:border-[#A8C0EC]',
                    )}
                    data-testid="button-type-group"
                  >
                    <div className="flex w-full items-center justify-between">
                      <Network
                        className={cn(
                          'h-4 w-4',
                          clinicType === 'group' ? 'text-[#172C83]' : 'text-[#718096]',
                        )}
                      />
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
                    <div className="mt-2 text-[13px] font-bold text-[#172B4D]">Group</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[#718096]">
                      Multi-branch clinic or hospital group
                    </div>
                  </button>
                </div>
              </div>

              {/* Conditional Address Section (Individual only) */}
              {clinicType === 'individual' && (
                <div
                  className="space-y-3.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-4"
                  data-testid="individual-address-section"
                >
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#172C83]">
                    <MapPin className="h-3.5 w-3.5" />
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
                          className="h-10 rounded-xl border-[#D8E2F2] bg-white pr-9 font-mono"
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
                          className="h-10 rounded-xl border-[#D8E2F2] bg-white"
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

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label className="text-[12px] font-semibold text-[#172B4D]">
                        State <span className="text-red-500">*</span>
                      </Label>
                      <Select
                        value={stateVal}
                        onValueChange={setStateVal}
                        disabled={stateOptions.length === 0}
                      >
                        <SelectTrigger
                          className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                          data-testid="select-reg-state"
                        >
                          <SelectValue placeholder="Auto-filled from pincode" />
                        </SelectTrigger>
                        <SelectContent>
                          {stateOptions.map((s) => (
                            <SelectItem key={s} value={s}>
                              {s}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-[12px] font-semibold text-[#172B4D]">
                        City <span className="text-red-500">*</span>
                      </Label>
                      <Select
                        value={city}
                        onValueChange={setCity}
                        disabled={cityOptions.length === 0}
                      >
                        <SelectTrigger
                          className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                          data-testid="select-reg-city"
                        >
                          <SelectValue placeholder="Auto-filled from pincode" />
                        </SelectTrigger>
                        <SelectContent>
                          {cityOptions.map((ct) => (
                            <SelectItem key={ct} value={ct}>
                              {ct}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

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
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white"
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
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white"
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
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                    <Input
                      id="reg-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-10"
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
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                    <Input
                      id="reg-confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="h-10 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-10"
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
              <div className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                  {passwordRules.map((rule) => (
                    <div
                      key={rule.key}
                      className={cn(
                        'flex items-center gap-1.5',
                        rule.met ? 'font-medium text-emerald-700' : 'text-[#718096]',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-3.5 w-3.5 items-center justify-center rounded-full',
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
                      passwordsMatch ? 'font-medium text-emerald-700' : 'text-[#718096]',
                    )}
                  >
                    <span
                      className={cn(
                        'flex h-3.5 w-3.5 items-center justify-center rounded-full',
                        passwordsMatch ? 'bg-emerald-600 text-white' : 'bg-[#DCE6F7]',
                      )}
                    >
                      {passwordsMatch && <Check className="h-2.5 w-2.5" />}
                    </span>
                    <span>Passwords match</span>
                  </div>
                </div>
              </div>

              <Button
                type="submit"
                disabled={submitting}
                className="group mt-1 h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white hover:opacity-95"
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
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 p-5 text-emerald-950">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-bold text-emerald-900">
                      Clinic registered successfully
                    </div>
                    <p className="mt-1 text-[13px] text-emerald-800">
                      <strong>{completed.clinic.clinicName}</strong> is now registered on DigiQ.
                    </p>

                    <div className="mt-3.5 space-y-1.5 rounded-lg border border-emerald-200/80 bg-white/80 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#718096]">Clinic Slug</span>
                        <span className="font-mono font-bold text-[#172C83]" data-testid="completed-clinic-slug">
                          /{completed.clinic.slug}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#718096]">Clinic Type</span>
                        <span className="font-semibold capitalize text-[#172B4D]">
                          {completed.clinic.clinicType}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#718096]">Mobile</span>
                        <span className="font-medium text-[#172B4D]">{completed.clinic.phone}</span>
                      </div>
                      {completed.clinic.email && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#718096]">Email</span>
                          <span className="font-medium text-[#172B4D]">{completed.clinic.email}</span>
                        </div>
                      )}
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
                  className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white hover:opacity-95"
                  data-testid="link-go-clinic-login"
                >
                  Sign in to Clinic Portal
                  <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                </Button>
              </Link>
            </div>
          )}

          {step !== 3 && (
            <div className="mt-6 border-t border-[#E6ECF7] pt-4 text-center text-[12px] text-[#718096]">
              Already registered?{' '}
              <Link href="/clinic-login" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
                Sign in to Clinic Portal
              </Link>
            </div>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] font-medium text-white/75">
          DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
        </p>
      </div>
    </div>
  );
}
