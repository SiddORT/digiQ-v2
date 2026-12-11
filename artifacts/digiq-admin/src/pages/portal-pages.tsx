import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Ban,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MapPin,
  MessageSquareText,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Ticket,
  UserRound,
  X,
} from 'lucide-react';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fmtDateTime } from '@/lib/auth';
import {
  CLINIC_ME_QUERY_KEY,
  ClinicAuthApiError,
  fetchCurrentClinic,
  loginClinic,
  requestClinicPasswordResetEmail,
  resetClinicPassword,
  sendClinicLoginOtp,
  sendClinicPasswordResetOtp,
  verifyClinicLoginOtp,
  verifyClinicPasswordResetOtp,
} from '@/lib/clinic-auth';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';
import { patientApi, type PatientAccount, type PublicClinicListItem } from '@/lib/patient-api';
import { GdprDpdpConsentCheckbox } from '@/components/gdpr-dpdp-consent-checkbox';
import clinicLoginBg from '@/assets/clinic-login-bg.jpg';
import guestBookingBg from '@/assets/guest-booking-bg.jpg';
import patientLoginBg from '@/assets/patient-login-bg.jpg';

const CLINIC_BG_SRC = clinicLoginBg;
const PATIENT_BG_SRC = patientLoginBg;
const GUEST_BOOKING_BG_SRC = guestBookingBg;

export function PatientLoginPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const nextPath = useMemo(() => {
    const raw = new URLSearchParams(search).get('next');
    if (raw && raw.startsWith('/') && !raw.startsWith('//')) return raw;
    return '/my-tokens';
  }, [search]);

  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [consentAccepted, setConsentAccepted] = useState(false);

  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [normalizedPhone, setNormalizedPhone] = useState<string | null>(null);
  const [accountExists, setAccountExists] = useState(true);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    patientApi
      .me()
      .then(() => {
        setLocation(nextPath);
      })
      .catch(() => {
        // Not signed in yet
      });
  }, [nextPath, setLocation]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [resendCooldown]);

  const handleSendOtp = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null);
    setNotice(null);
    if (phone.trim().length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await patientApi.sendLoginOtp(phone.trim());
      setChallengeId(res.challengeId);
      setNormalizedPhone(res.phone);
      setAccountExists(res.accountExists);
      setDevOtpHint(res.devOtp ?? null);
      setResendCooldown(res.resendAfterSeconds || 30);
      setNotice(res.message);
    } catch (err: any) {
      setError(err?.message || 'Unable to send OTP. Please try again.');
      if (err?.retryAfterSeconds) setResendCooldown(err.retryAfterSeconds);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: FormEvent) => {
    e.preventDefault();
    if (!challengeId) return;
    setError(null);
    if (otp.trim().length < 4) {
      setError('Please enter the 6-digit OTP.');
      return;
    }
    if (!accountExists && fullName.trim().length < 2) {
      setError('Please enter your full name to create your patient account.');
      return;
    }
    if (!accountExists && !consentAccepted) {
      setError(
        'Please accept the Privacy Policy and Terms & Conditions (GDPR & DPDP Act, 2023) to create your patient account.',
      );
      return;
    }
    setLoading(true);
    try {
      await patientApi.verifyLoginOtp({
        challengeId,
        otp: otp.trim(),
        fullName: !accountExists ? fullName.trim() : undefined,
        email: !accountExists && email.trim() ? email.trim() : undefined,
        rememberMe,
        consentAccepted: !accountExists ? consentAccepted : undefined,
      });
      setLocation(nextPath);
    } catch (err: any) {
      setError(err?.message || 'Verification failed. Please check the OTP and try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <PortalSplitLayout
      orientation="photo-left"
      theme="teal"
      imageSrc={PATIENT_BG_SRC}
      imageAlt="Sunlit patient lounge at a modern clinic"
      imageClassName="object-[34%_center]"
      backHref="/"
      backLabel="Back to home"
      backTestId="link-back-home"
      badge="Patient Portal"
      badgeIcon={<Ticket className="h-3 w-3" />}
      title="Patient Sign In"
      subtitle="Sign in with your mobile number via 6-digit OTP to book slots in one click and track your live queue tokens."
      mobileHeroBadge={
        <div className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-[#063647]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="live-dot h-2 w-2 rounded-full bg-[#2DD4BF]" />
          <span>Token T-04</span>
          <span className="text-white/75">· Arrive 10m early</span>
        </div>
      }
      photoHighlight={
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(6,54,71,0.55)] backdrop-blur-md">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#087DE5] to-[#12BFD0] font-mono text-[15px] font-bold text-white shadow-xs">
              T-04
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                <span className="live-dot h-2 w-2 rounded-full bg-[#10B981]" />
                Live Queue Token
              </div>
              <div className="mt-0.5 text-[13.5px] font-bold text-[#172B4D]">
                Tentative 10:45 AM · Arrive by 10:35 AM
              </div>
              <div className="text-[11.5px] text-[#5F6F86]">
                Arrive right on time — skip crowded waiting rooms
              </div>
            </div>
          </div>

          <p className="text-[22px] font-bold leading-snug tracking-tight text-white drop-shadow-xs">
            Care that respects your time.
          </p>
        </div>
      }
      footer={
        <div className="space-y-3">
          <p className="text-center text-[11px] font-bold uppercase tracking-[0.12em] text-[#6B7E96] lg:text-left">
            Prefer not to sign in?
          </p>
          <Link
            href="/guest-booking"
            data-testid="link-patient-guest-booking"
            className="group flex items-center justify-between gap-3 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-4 py-3 text-left transition-all hover:border-[#12BFD0] hover:bg-[#E4F8FA] hover:shadow-xs"
          >
            <div className="flex items-center gap-3">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white text-[#0A7D8C] shadow-xs ring-1 ring-[#CBEFF3]">
                <CalendarPlus className="h-4 w-4" />
              </div>
              <div>
                <div className="text-[13.5px] font-bold text-[#103948]">
                  Continue with Patient Guest Booking
                </div>
                <div className="text-[11.5px] text-[#4E6E78]">
                  Browse clinics and book a slot with mobile OTP — no account needed
                </div>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-[#0A7D8C] transition-transform group-hover:translate-x-0.5" />
          </Link>
        </div>
      }
    >
      {error && (
        <div
          className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
          data-testid="patient-login-error"
        >
          {error}
        </div>
      )}

      {!challengeId ? (
        <form onSubmit={handleSendOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="patient-phone" className="text-[13px] font-semibold text-[#172B4D]">
              Mobile number
            </Label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B8594]" />
              <Input
                id="patient-phone"
                type="tel"
                autoComplete="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="h-11 rounded-xl border-[#CFE4EA] bg-white pl-10 focus-visible:ring-[#12BFD0]"
                data-testid="input-patient-phone"
              />
            </div>
            <p className="text-[11.5px] text-[#5F6F86]">
              New to DigiQ? We will set up your patient profile automatically after OTP verification.
            </p>
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,125,229,0.65)] hover:opacity-95"
            data-testid="button-patient-send-otp"
          >
            {loading ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                Sending OTP...
              </>
            ) : (
              <>
                Send 6-Digit OTP
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-[#CBEFF3] bg-[#EFFBFC] px-3.5 py-2.5 text-xs text-[#103948]">
            <span>
              OTP sent to <strong>{normalizedPhone}</strong>
            </span>
            <button
              type="button"
              onClick={() => {
                setChallengeId(null);
                setOtp('');
                setDevOtpHint(null);
                setNotice(null);
                setError(null);
                setConsentAccepted(false);
              }}
              className="font-bold text-[#0A7D8C] hover:underline"
            >
              Change
            </button>
          </div>

          {!accountExists && (
            <div className="space-y-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5">
              <div className="text-xs font-bold text-[#172C83]">
                First time here — complete your patient profile
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="patient-fullname" className="text-xs font-semibold text-[#172B4D]">
                  Full Name *
                </Label>
                <Input
                  id="patient-fullname"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter your full name"
                  className="h-10 rounded-xl border-[#CFE4EA] bg-white"
                  data-testid="input-patient-fullname"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="patient-email" className="text-xs font-semibold text-[#5F6F86]">
                  Email (optional)
                </Label>
                <Input
                  id="patient-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="h-10 rounded-xl border-[#CFE4EA] bg-white"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="patient-otp" className="text-[13px] font-semibold text-[#172B4D]">
                6-Digit OTP
              </Label>
              <button
                type="button"
                disabled={loading || resendCooldown > 0}
                onClick={() => handleSendOtp()}
                className="text-xs font-semibold text-[#0A7D8C] disabled:text-[#9AA8C2]"
              >
                {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend OTP'}
              </button>
            </div>
            <Input
              id="patient-otp"
              inputMode="numeric"
              maxLength={6}
              required
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
              placeholder="Enter 6-digit OTP"
              className="h-11 rounded-xl border-[#CFE4EA] bg-white font-mono text-base tracking-[0.22em] focus-visible:ring-[#12BFD0]"
              data-testid="input-patient-otp"
            />
            {notice && <p className="text-[11px] text-[#5F6F86]">{notice}</p>}
            {devOtpHint && (
              <p
                className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900"
                data-testid="patient-login-dev-otp"
              >
                Dev Preview OTP: <span className="font-mono font-bold">{devOtpHint}</span>
              </p>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-[#4A5975]">
            <Checkbox
              checked={rememberMe}
              onCheckedChange={(v) => setRememberMe(Boolean(v))}
            />
            Keep me signed in on this device
          </label>

          {!accountExists && (
            <GdprDpdpConsentCheckbox
              id="patient-login-consent"
              checked={consentAccepted}
              onCheckedChange={(checked) => {
                setConsentAccepted(checked);
                if (checked && error?.includes('Privacy Policy')) {
                  setError(null);
                }
              }}
              accountLabel="patient"
              tone="teal"
              hasError={Boolean(error?.includes('Privacy Policy') && !consentAccepted)}
              testId="checkbox-patient-login-consent"
            />
          )}

          <Button
            type="submit"
            disabled={loading}
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(8,125,229,0.65)] hover:opacity-95"
            data-testid="button-patient-login-submit"
          >
            {loading ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                Verifying...
              </>
            ) : (
              <>
                {accountExists ? 'Verify & Sign In' : 'Verify & Create Patient Account'}
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      )}
    </PortalSplitLayout>
  );
}

type ClinicLoginBanner = {
  icon: typeof Ban;
  title: string;
  body: string;
  tone: 'rose' | 'amber';
};

function describeClinicLoginError(err: unknown): ClinicLoginBanner {
  if (err instanceof ClinicAuthApiError) {
    const code = (err.data.code || '').toUpperCase();
    const msg = err.data.error;
    if (code === 'OTP_COOLDOWN') {
      return {
        icon: Clock,
        tone: 'amber',
        title: 'Please wait before resending',
        body: msg ?? 'Please wait a moment before requesting another OTP.',
      };
    }
    if (code === 'OTP_MAX_ATTEMPTS') {
      return {
        icon: ShieldAlert,
        tone: 'amber',
        title: 'Verification code limit reached',
        body: msg ?? 'Maximum OTP attempts reached. Please request a new code.',
      };
    }
    if (err.status === 429 || code.includes('RATE')) {
      return {
        icon: Activity,
        tone: 'amber',
        title: 'Too many requests',
        body: `${msg ?? 'Too many attempts. Please try again shortly.'}${
          err.data.retryAfterSeconds && !msg?.includes('retry in') && !msg?.includes('try again in')
            ? ` Try again in ${err.data.retryAfterSeconds}s.`
            : ''
        }`,
      };
    }
    if (err.status === 423 || code.includes('LOCK')) {
      return {
        icon: Clock,
        tone: 'amber',
        title: 'Account temporarily locked',
        body: `${msg ?? 'Too many failed sign-in attempts.'}${
          err.data.lockedUntil ? ` Access resumes at ${fmtDateTime(err.data.lockedUntil)}.` : ''
        }`,
      };
    }
    if (err.status === 403 || code.includes('SUSPENDED') || code.includes('INACTIVE')) {
      return {
        icon: Ban,
        tone: 'rose',
        title: 'Clinic account unavailable',
        body: msg ?? 'This clinic account is not active. Please contact DigiQ support.',
      };
    }
    if (code === 'CLINIC_NOT_FOUND') {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Clinic account not found',
        body: msg ?? 'No registered clinic account was found for this mobile number or email.',
      };
    }
    if (code === 'INVALID_PHONE' || code === 'INVALID_EMAIL' || code === 'INVALID_IDENTIFIER') {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Check your contact details',
        body: msg ?? 'Please enter a valid mobile number or email address.',
      };
    }
    if (
      code === 'INVALID_OTP' ||
      code === 'OTP_EXPIRED' ||
      code === 'OTP_ALREADY_USED' ||
      code === 'INVALID_CHALLENGE'
    ) {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Verification code issue',
        body: msg ?? 'The verification code is invalid or expired. Please request a new one.',
      };
    }
    if (code === 'INVALID_RESET_TOKEN' || code === 'RESET_TOKEN_USED' || code === 'RESET_TOKEN_EXPIRED') {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Reset session unavailable',
        body: msg ?? 'Your password reset session expired or was already used. Please start again.',
      };
    }
    if (code === 'WEAK_PASSWORD' || code === 'PASSWORD_MISMATCH') {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Password requirements not met',
        body: msg ?? 'Please ensure your new password meets all security requirements.',
      };
    }
    if (err.status === 401 || code === 'INVALID_CREDENTIALS') {
      return {
        icon: ShieldAlert,
        tone: 'rose',
        title: 'Invalid credentials',
        body: msg ?? 'The mobile number, email, or password you entered is incorrect.',
      };
    }
    return {
      icon: ShieldAlert,
      tone: 'rose',
      title: 'Request failed',
      body: msg || err.message || 'Unable to complete your request right now. Please try again.',
    };
  }
  return {
    icon: ShieldAlert,
    tone: 'rose',
    title: 'Request failed',
    body: err instanceof Error ? err.message : 'Something went wrong. Please try again.',
  };
}

export function ClinicLoginPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();

  // Top-level view: normal sign-in (Password or OTP) vs Forgot Password
  const [view, setView] = useState<'signin' | 'forgot'>('signin');
  const [authMode, setAuthMode] = useState<'password' | 'otp'>('password');

  // Password sign-in state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  // OTP sign-in state
  const [otpIdentifier, setOtpIdentifier] = useState('');
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpNormalizedPhone, setOtpNormalizedPhone] = useState('');
  const [otpMaskedEmail, setOtpMaskedEmail] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [otpDevCode, setOtpDevCode] = useState<string | null>(null);
  const [otpInfoMessage, setOtpInfoMessage] = useState<string | null>(null);

  // Forgot password state
  const [recoveryChannel, setRecoveryChannel] = useState<'email' | 'mobile'>('email');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [emailResetSent, setEmailResetSent] = useState<{
    message: string;
    devResetUrl?: string;
  } | null>(null);

  // Forgot password via mobile OTP state
  const [resetPhone, setResetPhone] = useState('');
  const [resetChallengeId, setResetChallengeId] = useState<string | null>(null);
  const [resetNormalizedPhone, setResetNormalizedPhone] = useState('');
  const [resetOtpCode, setResetOtpCode] = useState('');
  const [resetOtpCooldown, setResetOtpCooldown] = useState(0);
  const [resetDevOtp, setResetDevOtp] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [resetClinicName, setResetClinicName] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [mobileResetCompleted, setMobileResetCompleted] = useState(false);

  const currentClinic = useQuery({
    queryKey: CLINIC_ME_QUERY_KEY,
    queryFn: fetchCurrentClinic,
    retry: false,
  });

  useEffect(() => {
    if (currentClinic.data) {
      setLocation('/clinic-portal');
    }
  }, [currentClinic.data, setLocation]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setOtpCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpCooldown]);

  useEffect(() => {
    if (resetOtpCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResetOtpCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resetOtpCooldown]);

  // Mutations
  const loginMutation = useMutation({
    mutationFn: loginClinic,
    onSuccess: async () => {
      setPassword('');
      await qc.invalidateQueries({ queryKey: CLINIC_ME_QUERY_KEY });
      setLocation('/clinic-portal');
    },
  });

  const sendLoginOtpMutation = useMutation({
    mutationFn: sendClinicLoginOtp,
    onSuccess: (res) => {
      setOtpChallengeId(res.challengeId);
      setOtpNormalizedPhone(res.phone);
      setOtpMaskedEmail(res.maskedEmail ?? null);
      setOtpCode('');
      setOtpCooldown(res.resendAfterSeconds || 30);
      setOtpDevCode(res.devOtp ?? null);
      setOtpInfoMessage(res.message);
      verifyLoginOtpMutation.reset();
    },
  });

  const verifyLoginOtpMutation = useMutation({
    mutationFn: verifyClinicLoginOtp,
    onSuccess: async () => {
      setOtpCode('');
      await qc.invalidateQueries({ queryKey: CLINIC_ME_QUERY_KEY });
      setLocation('/clinic-portal');
    },
  });

  const requestEmailResetMutation = useMutation({
    mutationFn: requestClinicPasswordResetEmail,
    onSuccess: (res) => {
      setEmailResetSent({
        message: res.message,
        devResetUrl: res.devResetUrl,
      });
    },
  });

  const sendResetOtpMutation = useMutation({
    mutationFn: sendClinicPasswordResetOtp,
    onSuccess: (res) => {
      setResetChallengeId(res.challengeId);
      setResetNormalizedPhone(res.phone);
      setResetOtpCode('');
      setResetOtpCooldown(res.resendAfterSeconds || 30);
      setResetDevOtp(res.devOtp ?? null);
      verifyResetOtpMutation.reset();
    },
  });

  const verifyResetOtpMutation = useMutation({
    mutationFn: verifyClinicPasswordResetOtp,
    onSuccess: (res) => {
      setResetToken(res.resetToken);
      setResetClinicName(res.clinicName);
      setResetOtpCode('');
      completeMobileResetMutation.reset();
    },
  });

  const completeMobileResetMutation = useMutation({
    mutationFn: resetClinicPassword,
    onSuccess: () => {
      setNewPassword('');
      setConfirmNewPassword('');
      setMobileResetCompleted(true);
    },
  });

  const newPasswordRules = useMemo(() => evaluateClinicPasswordRules(newPassword), [newPassword]);
  const allNewPasswordRulesMet = newPasswordRules.every((r) => r.met);
  const newPasswordsMatch = newPassword.length > 0 && newPassword === confirmNewPassword;

  const resetAllErrors = () => {
    loginMutation.reset();
    sendLoginOtpMutation.reset();
    verifyLoginOtpMutation.reset();
    requestEmailResetMutation.reset();
    sendResetOtpMutation.reset();
    verifyResetOtpMutation.reset();
    completeMobileResetMutation.reset();
  };

  const openForgotPassword = () => {
    resetAllErrors();
    setEmailResetSent(null);
    setResetChallengeId(null);
    setResetToken(null);
    setResetDevOtp(null);
    setMobileResetCompleted(false);
    setNewPassword('');
    setConfirmNewPassword('');
    if (identifier.includes('@')) {
      setRecoveryEmail(identifier.trim());
      setRecoveryChannel('email');
    } else if (identifier.trim()) {
      setResetPhone(identifier.trim());
    }
    setView('forgot');
  };

  const returnToSignIn = (mode: 'password' | 'otp' = 'password') => {
    resetAllErrors();
    setAuthMode(mode);
    setView('signin');
  };

  const onPasswordSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    loginMutation.mutate({
      identifier: identifier.trim(),
      password,
      rememberMe,
    });
  };

  const onSendLoginOtp = (e: FormEvent) => {
    e.preventDefault();
    if (!otpIdentifier.trim()) return;
    sendLoginOtpMutation.mutate(otpIdentifier.trim());
  };

  const onVerifyLoginOtp = (e: FormEvent) => {
    e.preventDefault();
    if (!otpChallengeId || otpCode.trim().length < 6) return;
    verifyLoginOtpMutation.mutate({
      challengeId: otpChallengeId,
      otp: otpCode.trim(),
      rememberMe,
    });
  };

  const onRequestEmailReset = (e: FormEvent) => {
    e.preventDefault();
    if (!recoveryEmail.trim()) return;
    requestEmailResetMutation.mutate(recoveryEmail.trim());
  };

  const onSendResetOtp = (e: FormEvent) => {
    e.preventDefault();
    if (!resetPhone.trim()) return;
    sendResetOtpMutation.mutate(resetPhone.trim());
  };

  const onVerifyResetOtp = (e: FormEvent) => {
    e.preventDefault();
    if (!resetChallengeId || resetOtpCode.trim().length < 6) return;
    verifyResetOtpMutation.mutate({
      challengeId: resetChallengeId,
      otp: resetOtpCode.trim(),
    });
  };

  const onCompleteMobileReset = (e: FormEvent) => {
    e.preventDefault();
    if (!resetToken || !allNewPasswordRulesMet || !newPasswordsMatch) return;
    completeMobileResetMutation.mutate({
      resetToken,
      password: newPassword,
      confirmPassword: confirmNewPassword,
    });
  };

  const activeError =
    view === 'signin'
      ? authMode === 'password'
        ? loginMutation.error
        : verifyLoginOtpMutation.error || sendLoginOtpMutation.error
      : recoveryChannel === 'email'
        ? requestEmailResetMutation.error
        : completeMobileResetMutation.error || verifyResetOtpMutation.error || sendResetOtpMutation.error;

  const banner = activeError ? describeClinicLoginError(activeError) : null;
  const BannerIcon = banner?.icon;

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={CLINIC_BG_SRC}
      imageAlt="Modern clinic reception and doctor workspace"
      imageClassName="object-[62%_25%] lg:object-[62%_center]"
      backHref="/"
      backLabel="Back to home"
      backTestId="link-back-home"
      badge="Clinic & Doctor Portal"
      badgeIcon={<Stethoscope className="h-3 w-3" />}
      title={view === 'forgot' ? 'Reset Clinic Password' : 'Clinic Sign In'}
      subtitle={
        view === 'forgot'
          ? 'Recover access using your registered email address or a 6-digit SMS verification OTP.'
          : authMode === 'password'
            ? 'Sign in with your registered mobile number, email, or individual Clinic ID to manage doctors, slots, and QR codes.'
            : 'Sign in quickly with a one-time 6-digit OTP sent to your registered mobile number and email.'
      }
      mobileHeroBadge={
        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#0B1B4D]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="h-1.5 w-1.5 rounded-full bg-[#38BDF8]" />
          <span>QR Desk · Roster · Branches</span>
        </div>
      }
      photoHighlight={
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[#93C5FD]">
              <span className="h-2 w-2 rounded-full bg-[#38BDF8]" />
              Clinic Operations Suite
            </div>
            <p className="max-w-md text-[22px] font-bold leading-snug tracking-tight text-white">
              Built for modern front desks, doctors, and multi-branch teams.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5 rounded-2xl border border-white/15 bg-[#0A1847]/72 p-2.5 shadow-[0_16px_40px_-12px_rgba(7,18,56,0.65)] backdrop-blur-md">
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <QrCode className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>QR Desk</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Instant walk-in check-in
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <Stethoscope className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Doctor Roster</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Live OPD &amp; slot sync
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.08] px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-white">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-[#60A5FA]" />
                <span>Multi-Branch</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-white/75">
                Unified group control
              </p>
            </div>
          </div>
        </div>
      }
      footer={
        <div className="text-center lg:text-left">
          New to DigiQ?{' '}
          <Link href="/register-clinic" className="font-semibold text-[#315CEB] hover:text-[#172C83]">
            Register your clinic
          </Link>
        </div>
      }
    >
      {view === 'signin' && (
        <div
          className="mb-5 grid grid-cols-2 rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-1"
          role="tablist"
          aria-label="Clinic sign-in method"
        >
          <button
            type="button"
            role="tab"
            aria-selected={authMode === 'password'}
            onClick={() => {
              resetAllErrors();
              setAuthMode('password');
            }}
            data-testid="tab-clinic-login-password"
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[13px] font-semibold transition-all ${
              authMode === 'password'
                ? 'bg-white text-[#172C83] shadow-sm'
                : 'text-[#5A6B89] hover:text-[#172B4D]'
            }`}
          >
            <Lock className="h-3.5 w-3.5" />
            Password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={authMode === 'otp'}
            onClick={() => {
              resetAllErrors();
              setAuthMode('otp');
            }}
            data-testid="tab-clinic-login-otp"
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[13px] font-semibold transition-all ${
              authMode === 'otp'
                ? 'bg-white text-[#172C83] shadow-sm'
                : 'text-[#5A6B89] hover:text-[#172B4D]'
            }`}
          >
            <MessageSquareText className="h-3.5 w-3.5" />
            OTP
          </button>
        </div>
      )}

      {banner && BannerIcon && (
        <div
          role="alert"
          data-testid="banner-clinic-login-error"
          className={`mb-5 flex gap-3 rounded-xl border p-3.5 text-sm ${
            banner.tone === 'rose'
              ? 'border-rose-200 bg-rose-50 text-rose-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <BannerIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold">{banner.title}</div>
            <p className="mt-0.5 text-xs leading-relaxed opacity-90">{banner.body}</p>
          </div>
        </div>
      )}

      {view === 'signin' && authMode === 'password' && (
        <form onSubmit={onPasswordSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="clinic-identifier" className="text-[13px] font-semibold text-[#172B4D]">
              Mobile number, email, or Clinic ID
            </Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="clinic-identifier"
                type="text"
                autoComplete="username"
                required
                value={identifier}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  if (loginMutation.isError) loginMutation.reset();
                }}
                placeholder="+91 98765 43210, desk@clinic.in, or APEX-IND-01"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-clinic-identifier"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="clinic-pw" className="text-[13px] font-semibold text-[#172B4D]">
                Password
              </Label>
              <button
                type="button"
                onClick={openForgotPassword}
                className="text-[12px] font-semibold text-[#315CEB] transition-colors hover:text-[#172C83]"
                data-testid="button-clinic-forgot-password"
              >
                Forgot password?
              </button>
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="clinic-pw"
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (loginMutation.isError) loginMutation.reset();
                }}
                placeholder="Enter your clinic password"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                data-testid="input-clinic-password"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <Checkbox
              id="clinic-remember"
              checked={rememberMe}
              onCheckedChange={(v) => setRememberMe(Boolean(v))}
              data-testid="checkbox-clinic-remember"
            />
            <Label
              htmlFor="clinic-remember"
              className="cursor-pointer text-[12px] font-medium text-[#4A5568]"
            >
              Keep this clinic signed in on this device
            </Label>
          </div>

          <Button
            type="submit"
            disabled={loginMutation.isPending}
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
            data-testid="button-clinic-login-submit"
          >
            {loginMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Signing in…
              </>
            ) : (
              <>
                <Stethoscope className="mr-1.5 h-4 w-4" />
                Sign in to Clinic Portal
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      )}

      {view === 'signin' && authMode === 'otp' && !otpChallengeId && (
        <form onSubmit={onSendLoginOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="clinic-otp-identifier" className="text-[13px] font-semibold text-[#172B4D]">
              Registered mobile number or email
            </Label>
            <div className="relative">
              <UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="clinic-otp-identifier"
                type="text"
                autoComplete="username"
                required
                value={otpIdentifier}
                onChange={(e) => {
                  setOtpIdentifier(e.target.value);
                  if (sendLoginOtpMutation.isError) sendLoginOtpMutation.reset();
                }}
                placeholder="+91 98765 43210 or desk@clinic.in"
                className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                data-testid="input-clinic-otp-identifier"
              />
            </div>
            <p className="text-[11.5px] text-[#718096]">
              We will send a 6-digit OTP via SMS and your registered email to verify and sign you directly into your Clinic Portal.
            </p>
          </div>

          <Button
            type="submit"
            disabled={sendLoginOtpMutation.isPending}
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
            data-testid="button-clinic-otp-send"
          >
            {sendLoginOtpMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending OTP…
              </>
            ) : (
              <>
                <MessageSquareText className="mr-1.5 h-4 w-4" />
                Send 6-Digit OTP
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      )}

      {view === 'signin' && authMode === 'otp' && otpChallengeId && (
        <form onSubmit={onVerifyLoginOtp} className="space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3.5 py-2.5 text-xs">
            <div>
              <span className="text-[#5A6B89]">OTP sent to </span>
              <span className="font-mono font-semibold text-[#172B4D]">{otpNormalizedPhone}</span>
              {otpMaskedEmail && (
                <>
                  <span className="text-[#5A6B89]"> &amp; </span>
                  <span className="font-mono font-semibold text-[#172B4D]">{otpMaskedEmail}</span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setOtpChallengeId(null);
                setOtpMaskedEmail(null);
                setOtpCode('');
                setOtpDevCode(null);
                resetAllErrors();
              }}
              className="font-semibold text-[#315CEB] hover:text-[#172C83]"
              data-testid="button-clinic-otp-change-phone"
            >
              Change
            </button>
          </div>

          {otpDevCode && (
            <div
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              data-testid="banner-clinic-login-dev-otp"
            >
              <span className="font-semibold">Dev Preview OTP:</span>{' '}
              <span className="font-mono text-sm font-bold tracking-widest">{otpDevCode}</span>
              <span className="ml-1.5 opacity-80">(SMS &amp; email gateways not configured)</span>
            </div>
          )}

          {!otpDevCode && otpInfoMessage && (
            <p className="text-xs text-[#4A5568]">{otpInfoMessage}</p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="clinic-otp-code" className="text-[13px] font-semibold text-[#172B4D]">
              Enter 6-digit OTP
            </Label>
            <Input
              id="clinic-otp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={otpCode}
              onChange={(e) => {
                setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                if (verifyLoginOtpMutation.isError) verifyLoginOtpMutation.reset();
              }}
              placeholder="000000"
              className="h-12 rounded-xl border-[#D8E2F2] bg-white text-center font-mono text-lg font-bold tracking-[0.35em]"
              data-testid="input-clinic-otp-code"
            />
          </div>

          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <Checkbox
                id="clinic-otp-remember"
                checked={rememberMe}
                onCheckedChange={(v) => setRememberMe(Boolean(v))}
              />
              <Label
                htmlFor="clinic-otp-remember"
                className="cursor-pointer text-[12px] font-medium text-[#4A5568]"
              >
                Keep signed in
              </Label>
            </div>
            <button
              type="button"
              disabled={otpCooldown > 0 || sendLoginOtpMutation.isPending}
              onClick={() => sendLoginOtpMutation.mutate(otpIdentifier.trim() || otpNormalizedPhone)}
              className="inline-flex items-center gap-1 font-semibold text-[#315CEB] hover:text-[#172C83] disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="button-clinic-otp-resend"
            >
              <RefreshCw className="h-3 w-3" />
              {otpCooldown > 0 ? `Resend in ${otpCooldown}s` : 'Resend OTP'}
            </button>
          </div>

          <Button
            type="submit"
            disabled={verifyLoginOtpMutation.isPending || otpCode.length < 6}
            className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
            data-testid="button-clinic-otp-verify"
          >
            {verifyLoginOtpMutation.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Verifying…
              </>
            ) : (
              <>
                <Stethoscope className="mr-1.5 h-4 w-4" />
                Verify &amp; Sign In
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </>
            )}
          </Button>
        </form>
      )}

      {view === 'forgot' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => returnToSignIn('password')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#315CEB] hover:text-[#172C83]"
              data-testid="button-forgot-back-signin"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to sign in
            </button>
          </div>

          {!mobileResetCompleted && !resetToken && (
            <div
              className="grid grid-cols-2 rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-1"
              role="tablist"
              aria-label="Password recovery channel"
            >
              <button
                type="button"
                role="tab"
                aria-selected={recoveryChannel === 'email'}
                onClick={() => {
                  resetAllErrors();
                  setRecoveryChannel('email');
                }}
                data-testid="tab-forgot-channel-email"
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[13px] font-semibold transition-all ${
                  recoveryChannel === 'email'
                    ? 'bg-white text-[#172C83] shadow-sm'
                    : 'text-[#5A6B89] hover:text-[#172B4D]'
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                Email Link
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={recoveryChannel === 'mobile'}
                onClick={() => {
                  resetAllErrors();
                  setRecoveryChannel('mobile');
                }}
                data-testid="tab-forgot-channel-mobile"
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[13px] font-semibold transition-all ${
                  recoveryChannel === 'mobile'
                    ? 'bg-white text-[#172C83] shadow-sm'
                    : 'text-[#5A6B89] hover:text-[#172B4D]'
                }`}
              >
                <Phone className="h-3.5 w-3.5" />
                Mobile OTP
              </button>
            </div>
          )}

          {/* Forgot password via Email */}
          {recoveryChannel === 'email' && (
            emailResetSent ? (
              <div className="space-y-4" data-testid="status-forgot-email-sent">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                  <div className="flex items-start gap-2.5">
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                    <div>
                      <div className="font-semibold">Check your email</div>
                      <p className="mt-1 text-xs leading-relaxed opacity-90">
                        {emailResetSent.message}
                      </p>
                    </div>
                  </div>
                </div>

                {emailResetSent.devResetUrl && (
                  <div
                    className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
                    data-testid="banner-forgot-dev-reset-link"
                  >
                    <div className="font-semibold">Dev Preview Reset Link (SMTP not configured)</div>
                    <a
                      href={emailResetSent.devResetUrl}
                      className="mt-1.5 inline-flex items-center gap-1 font-semibold text-[#172C83] underline break-all"
                    >
                      Open password reset page
                      <ArrowRight className="h-3 w-3 shrink-0" />
                    </a>
                  </div>
                )}

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => returnToSignIn('password')}
                  className="h-11 w-full rounded-xl"
                >
                  Return to Clinic Sign In
                </Button>
              </div>
            ) : (
              <form onSubmit={onRequestEmailReset} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="clinic-recovery-email" className="text-[13px] font-semibold text-[#172B4D]">
                    Registered clinic email
                  </Label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                    <Input
                      id="clinic-recovery-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={recoveryEmail}
                      onChange={(e) => {
                        setRecoveryEmail(e.target.value);
                        if (requestEmailResetMutation.isError) requestEmailResetMutation.reset();
                      }}
                      placeholder="desk@yourclinic.in"
                      className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                      data-testid="input-forgot-email"
                    />
                  </div>
                  <p className="text-[11.5px] text-[#718096]">
                    We will email a secure, single-use reset link valid for 30 minutes.
                  </p>
                </div>

                <Button
                  type="submit"
                  disabled={requestEmailResetMutation.isPending}
                  className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                  data-testid="button-forgot-email-submit"
                >
                  {requestEmailResetMutation.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Sending reset link…
                    </>
                  ) : (
                    <>
                      <Mail className="mr-1.5 h-4 w-4" />
                      Send Password Reset Link
                      <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                    </>
                  )}
                </Button>
              </form>
            )
          )}

          {/* Forgot password via Mobile OTP */}
          {recoveryChannel === 'mobile' && mobileResetCompleted && (
            <div className="space-y-4" data-testid="status-forgot-mobile-success">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  <div>
                    <div className="font-semibold">Password reset complete</div>
                    <p className="mt-1 text-xs leading-relaxed opacity-90">
                      Your clinic password has been updated and all previous sessions have been signed out. You can now sign in with your new password.
                    </p>
                  </div>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => {
                  setIdentifier(resetNormalizedPhone || resetPhone);
                  returnToSignIn('password');
                }}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white"
                data-testid="button-forgot-mobile-go-login"
              >
                Sign in with New Password
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </Button>
            </div>
          )}

          {recoveryChannel === 'mobile' && !mobileResetCompleted && !resetChallengeId && !resetToken && (
            <form onSubmit={onSendResetOtp} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="clinic-reset-phone" className="text-[13px] font-semibold text-[#172B4D]">
                  Registered mobile number
                </Label>
                <div className="relative">
                  <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="clinic-reset-phone"
                    type="tel"
                    autoComplete="tel"
                    required
                    value={resetPhone}
                    onChange={(e) => {
                      setResetPhone(e.target.value);
                      if (sendResetOtpMutation.isError) sendResetOtpMutation.reset();
                    }}
                    placeholder="+91 98765 43210"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                    data-testid="input-forgot-mobile-phone"
                  />
                </div>
                <p className="text-[11.5px] text-[#718096]">
                  We will send a 6-digit verification OTP to confirm your mobile number before resetting your password.
                </p>
              </div>

              <Button
                type="submit"
                disabled={sendResetOtpMutation.isPending}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                data-testid="button-forgot-mobile-send"
              >
                {sendResetOtpMutation.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Sending OTP…
                  </>
                ) : (
                  <>
                    <MessageSquareText className="mr-1.5 h-4 w-4" />
                    Send Verification OTP
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>
          )}

          {recoveryChannel === 'mobile' && !mobileResetCompleted && resetChallengeId && !resetToken && (
            <form onSubmit={onVerifyResetOtp} className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3.5 py-2.5 text-xs">
                <div>
                  <span className="text-[#5A6B89]">Verification OTP sent to </span>
                  <span className="font-mono font-semibold text-[#172B4D]">{resetNormalizedPhone}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setResetChallengeId(null);
                    setResetOtpCode('');
                    setResetDevOtp(null);
                    resetAllErrors();
                  }}
                  className="font-semibold text-[#315CEB] hover:text-[#172C83]"
                >
                  Change
                </button>
              </div>

              {resetDevOtp && (
                <div
                  className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
                  data-testid="banner-forgot-mobile-dev-otp"
                >
                  <span className="font-semibold">Dev Preview OTP:</span>{' '}
                  <span className="font-mono text-sm font-bold tracking-widest">{resetDevOtp}</span>
                  <span className="ml-1.5 opacity-80">(SMS gateway not configured)</span>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="clinic-reset-otp-code" className="text-[13px] font-semibold text-[#172B4D]">
                  Enter 6-digit verification OTP
                </Label>
                <Input
                  id="clinic-reset-otp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={resetOtpCode}
                  onChange={(e) => {
                    setResetOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    if (verifyResetOtpMutation.isError) verifyResetOtpMutation.reset();
                  }}
                  placeholder="000000"
                  className="h-12 rounded-xl border-[#D8E2F2] bg-white text-center font-mono text-lg font-bold tracking-[0.35em]"
                  data-testid="input-forgot-mobile-otp"
                />
              </div>

              <div className="flex justify-end text-xs">
                <button
                  type="button"
                  disabled={resetOtpCooldown > 0 || sendResetOtpMutation.isPending}
                  onClick={() => sendResetOtpMutation.mutate(resetNormalizedPhone || resetPhone)}
                  className="inline-flex items-center gap-1 font-semibold text-[#315CEB] hover:text-[#172C83] disabled:cursor-not-allowed disabled:opacity-50"
                  data-testid="button-forgot-mobile-resend"
                >
                  <RefreshCw className="h-3 w-3" />
                  {resetOtpCooldown > 0 ? `Resend in ${resetOtpCooldown}s` : 'Resend OTP'}
                </button>
              </div>

              <Button
                type="submit"
                disabled={verifyResetOtpMutation.isPending || resetOtpCode.length < 6}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                data-testid="button-forgot-mobile-verify"
              >
                {verifyResetOtpMutation.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Verifying OTP…
                  </>
                ) : (
                  <>
                    Verify OTP &amp; Continue
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>
          )}

          {recoveryChannel === 'mobile' && !mobileResetCompleted && resetToken && (
            <form onSubmit={onCompleteMobileReset} className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                <span className="font-semibold">Mobile verified</span>
                {resetClinicName ? ` for ${resetClinicName}` : ''}. Choose your new password below.
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mobile-new-password" className="text-[13px] font-semibold text-[#172B4D]">
                  New password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="mobile-new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={newPassword}
                    onChange={(e) => {
                      setNewPassword(e.target.value);
                      if (completeMobileResetMutation.isError) completeMobileResetMutation.reset();
                    }}
                    placeholder="Create a strong new password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-forgot-new-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((s) => !s)}
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                  >
                    {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mobile-confirm-password" className="text-[13px] font-semibold text-[#172B4D]">
                  Confirm new password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="mobile-confirm-password"
                    type={showConfirmNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmNewPassword}
                    onChange={(e) => {
                      setConfirmNewPassword(e.target.value);
                      if (completeMobileResetMutation.isError) completeMobileResetMutation.reset();
                    }}
                    placeholder="Re-enter your new password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-forgot-confirm-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmNewPassword((s) => !s)}
                    aria-label={showConfirmNewPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                  >
                    {showConfirmNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <PasswordStrengthChecklist
                password={newPassword}
                confirmPassword={confirmNewPassword}
              />

              <Button
                type="submit"
                disabled={
                  completeMobileResetMutation.isPending ||
                  !allNewPasswordRulesMet ||
                  !newPasswordsMatch
                }
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                data-testid="button-forgot-mobile-reset-submit"
              >
                {completeMobileResetMutation.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Resetting password…
                  </>
                ) : (
                  <>
                    <KeyRound className="mr-1.5 h-4 w-4" />
                    Reset Clinic Password
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>
          )}
        </div>
      )}
    </PortalSplitLayout>
  );
}

export { RegisterClinicPage } from './register-clinic';

export function GuestBookingPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [clinics, setClinics] = useState<PublicClinicListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signedInPatient, setSignedInPatient] = useState<PatientAccount | null>(null);

  useEffect(() => {
    patientApi
      .me()
      .then((res) => setSignedInPatient(res.patient))
      .catch(() => setSignedInPatient(null));
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      patientApi
        .listPublicClinics(searchQuery)
        .then((res) => {
          if (active) setClinics(res.clinics);
        })
        .catch((err) => {
          if (active) setError(err?.message || 'Unable to load clinics.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  return (
    <PortalSplitLayout
      orientation="photo-left"
      theme="teal"
      imageSrc={GUEST_BOOKING_BG_SRC}
      imageAlt="Calm sunlit patient lounge for express clinic booking"
      imageClassName="object-[42%_26%] lg:object-[42%_34%]"
      backHref="/"
      backLabel="Back to home"
      backTestId="link-back-home"
      cardClassName="max-w-[520px]"
      badge="Express Booking"
      badgeIcon={<CalendarPlus className="h-3 w-3" />}
      title="Book as Patient"
      subtitle="Select a DigiQ clinic to choose your doctor, check live 30-day slot availability, and generate your queue token via mobile OTP."
      mobileHeroBadge={
        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/30 bg-[#063647]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="live-dot h-2 w-2 rounded-full bg-[#2DD4BF]" />
          <span>No Account Needed</span>
        </div>
      }
      photoHighlight={
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(6,54,71,0.55)] backdrop-blur-md">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#087DE5] to-[#12BFD0] text-white shadow-xs">
              <QrCode className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                <span className="live-dot h-2 w-2 rounded-full bg-[#10B981]" />
                Express Queue Token
              </div>
              <div className="mt-0.5 text-[13.5px] font-bold text-[#172B4D]">
                Pick Clinic · Choose Doctor · Instant OTP
              </div>
              <div className="text-[11.5px] text-[#5F6F86]">
                Real-time slots across clinics — no signup required
              </div>
            </div>
          </div>

          <p className="text-[22px] font-bold leading-snug tracking-tight text-white drop-shadow-xs">
            Skip the waiting room. Arrive right on time.
          </p>

          <div className="flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#063647]/65 px-3 py-1.5 text-[11.5px] font-semibold text-white/95 backdrop-blur-md">
              <Clock className="h-3.5 w-3.5 text-[#5EEAD4]" />
              30-Day Live Slots
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#063647]/65 px-3 py-1.5 text-[11.5px] font-semibold text-white/95 backdrop-blur-md">
              <ShieldCheck className="h-3.5 w-3.5 text-[#5EEAD4]" />
              Mobile OTP Verified
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#063647]/65 px-3 py-1.5 text-[11.5px] font-semibold text-white/95 backdrop-blur-md">
              <Ticket className="h-3.5 w-3.5 text-[#5EEAD4]" />
              Instant Token
            </span>
          </div>
        </div>
      }
      footer={
        signedInPatient ? (
          <div className="text-center lg:text-left">
            Signed in as <strong className="text-[#172B4D]">{signedInPatient.fullName}</strong> ·{' '}
            <Link href="/my-tokens" className="font-semibold text-[#0A7D8C] hover:text-[#172C83]">
              Open My Appointments
            </Link>
          </div>
        ) : (
          <div className="text-center lg:text-left">
            Have a patient account?{' '}
            <Link href="/patient-login" className="font-semibold text-[#0A7D8C] hover:text-[#172C83]">
              Sign in as Patient
            </Link>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {signedInPatient && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#BFEAEF] bg-gradient-to-r from-[#EFFBFC] to-[#F3FAFF] px-4 py-3 text-left shadow-2xs"
            data-testid="guest-booking-signed-in-banner"
          >
            <div className="flex items-start gap-2.5">
              <div className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-white text-[#0A7D8C] shadow-xs ring-1 ring-[#CBEFF3]">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div className="text-xs">
                <div className="font-bold text-[#103948]">
                  Welcome back, {signedInPatient.fullName}
                </div>
                <div className="mt-0.5 text-[11px] text-[#4E6E78]">
                  {signedInPatient.phone} · Instant 1-tap booking active
                </div>
              </div>
            </div>
            <Link
              href="/my-tokens"
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3.5 py-2 text-xs font-bold text-white shadow-[0_8px_18px_-10px_rgba(8,125,229,0.7)] transition-opacity hover:opacity-95"
              data-testid="link-guest-booking-my-appointments"
            >
              <Ticket className="h-3.5 w-3.5" />
              My Appointments
            </Link>
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="guest-clinic-search" className="text-[13px] font-semibold text-[#172B4D]">
              Find a clinic by name or city
            </Label>
            <span
              className="inline-flex items-center gap-1 rounded-full border border-[#CBEFF3] bg-[#EFFBFC] px-2.5 py-0.5 text-[11px] font-semibold text-[#0A6C7A]"
              data-testid="guest-clinic-count"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Searching
                </>
              ) : (
                <>
                  <Sparkles className="h-3 w-3" />
                  {clinics.length} {clinics.length === 1 ? 'clinic' : 'clinics'}
                </>
              )}
            </span>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5B7D8C]" />
            <Input
              id="guest-clinic-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search clinic name, city, or handle..."
              className="h-11 rounded-xl border-[#CBE4EA] bg-white/95 pl-10 pr-9 shadow-2xs focus-visible:border-[#12BFD0] focus-visible:ring-[#12BFD0]/25"
              data-testid="input-guest-clinic"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear clinic search"
                className="absolute right-2.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-[#6B8594] transition-colors hover:bg-[#E8F6F8] hover:text-[#103948]"
                data-testid="button-clear-clinic-search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="space-y-2.5 py-1" aria-label="Loading live clinics">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-3 rounded-2xl border border-[#DCEEF2] bg-white/80 p-3.5"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="h-10 w-10 shrink-0 animate-pulse rounded-xl bg-[#E4F4F7]" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="h-3.5 w-40 animate-pulse rounded-md bg-[#E4F4F7]" />
                    <div className="h-2.5 w-28 animate-pulse rounded-md bg-[#EEF7F9]" />
                  </div>
                </div>
                <div className="h-8 w-16 shrink-0 animate-pulse rounded-xl bg-[#E4F4F7]" />
              </div>
            ))}
          </div>
        ) : clinics.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#BFE4EC] bg-[#F5FCFD] px-5 py-7 text-center">
            <div className="mx-auto mb-2.5 grid h-10 w-10 place-items-center rounded-2xl bg-white text-[#0A7D8C] shadow-xs ring-1 ring-[#D3F0F4]">
              <Search className="h-4 w-4" />
            </div>
            <p className="text-[13px] font-bold text-[#172B4D]">No matching clinics found</p>
            <p className="mt-1 text-xs leading-relaxed text-[#5F6F86]">
              {searchQuery
                ? `We couldn't find an active clinic matching "${searchQuery}". Try another name or city.`
                : 'No active clinics are listed right now. You can also scan a clinic or doctor QR code directly.'}
            </p>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-white px-3 py-1.5 text-xs font-semibold text-[#0A7D8C] transition-colors hover:bg-[#EFFBFC]"
              >
                <X className="h-3.5 w-3.5" />
                Clear search
              </button>
            )}
          </div>
        ) : (
          <div className="max-h-[340px] space-y-2.5 overflow-y-auto pr-1" data-testid="guest-clinic-list">
            {clinics.map((clinic) => (
              <Link
                key={clinic.id}
                href={`/c/${clinic.slug}`}
                className="group flex items-center justify-between gap-3 rounded-2xl border border-[#D4EBF0] bg-white/95 p-3.5 shadow-2xs transition-all hover:border-[#12BFD0] hover:bg-[#F3FCFD] hover:shadow-[0_10px_24px_-16px_rgba(8,125,229,0.45)]"
                data-testid={`guest-clinic-item-${clinic.slug}`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#E6F8FA] to-[#EAF3FF] text-[#0A6C7A] ring-1 ring-[#D1EEF3] transition-colors group-hover:from-[#087DE5] group-hover:to-[#12BFD0] group-hover:text-white group-hover:ring-transparent">
                    <Building2 className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[14px] font-bold text-[#172B4D] group-hover:text-[#087DE5]">
                        {clinic.clinicName}
                      </span>
                      {clinic.clinicType === 'group' && (
                        <span className="rounded-full border border-[#CBEFF3] bg-[#E8FAFC] px-2 py-0.5 text-[10px] font-bold text-[#0A6C7A]">
                          {clinic.activeBranchCount} branches
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-[#5F6F86]">
                      {clinic.city && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 text-[#0A7D8C]" />
                          {clinic.city}
                          {clinic.state ? `, ${clinic.state}` : ''}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <Stethoscope className="h-3 w-3 text-[#087DE5]" />
                        {clinic.activeDoctorCount}{' '}
                        {clinic.activeDoctorCount === 1 ? 'active doctor' : 'active doctors'}
                      </span>
                    </div>
                  </div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#E8FAFC] px-3 py-1.5 text-xs font-bold text-[#0A6C7A] ring-1 ring-[#CBEFF3] transition-all group-hover:bg-gradient-to-r group-hover:from-[#087DE5] group-hover:to-[#12BFD0] group-hover:text-white group-hover:ring-transparent">
                  Book
                  <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
    </PortalSplitLayout>
  );
}
