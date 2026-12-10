import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MessageSquareText,
  Phone,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
} from 'lucide-react';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';
import {
  DoctorApiError,
  doctorAuthApi,
  type DoctorOtpSendResponse,
} from '@/lib/doctor-api';

const CLINIC_BG_SRC = `${import.meta.env.BASE_URL}clinic-login-bg.jpg`;

type ViewMode = 'login' | 'forgot-send' | 'forgot-verify' | 'forgot-reset' | 'forgot-done';
type AuthMode = 'password' | 'otp';

export default function DoctorLoginPage() {
  const [, setLocation] = useLocation();
  const [view, setView] = useState<ViewMode>('login');
  const [authMode, setAuthMode] = useState<AuthMode>('password');

  // Login state
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Mobile OTP login state
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpMaskedPhone, setOtpMaskedPhone] = useState('');
  const [otpMaskedEmail, setOtpMaskedEmail] = useState<string | null>(null);
  const [otpNormalizedPhone, setOtpNormalizedPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpDevOtp, setOtpDevOtp] = useState<string | null>(null);
  const [otpCooldown, setOtpCooldown] = useState(0);

  // Forgot password state
  const [fpPhone, setFpPhone] = useState('');
  const [fpChallengeId, setFpChallengeId] = useState<string | null>(null);
  const [fpMaskedPhone, setFpMaskedPhone] = useState('');
  const [fpMaskedEmail, setFpMaskedEmail] = useState<string | null>(null);
  const [fpChannels, setFpChannels] = useState<DoctorOtpSendResponse['channels'] | null>(null);
  const [fpOtp, setFpOtp] = useState('');
  const [fpDevOtp, setFpDevOtp] = useState<string | null>(null);
  const [fpCooldown, setFpCooldown] = useState(0);
  const [fpResetToken, setFpResetToken] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);

  useEffect(() => {
    doctorAuthApi
      .me()
      .then((res) => {
        if (res) setLocation('/doctor-portal');
      })
      .catch(() => {
        // Not signed in
      });
  }, [setLocation]);

  useEffect(() => {
    if (fpCooldown <= 0) return;
    const t = window.setInterval(() => {
      setFpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [fpCooldown]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const t = window.setInterval(() => {
      setOtpCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [otpCooldown]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!phone.trim() || !password) {
      setError('Please enter your mobile number and password.');
      return;
    }
    setLoading(true);
    try {
      await doctorAuthApi.login({
        phone: phone.trim(),
        password,
        rememberMe,
      });
      setLocation('/doctor-portal');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendLoginOtp(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    setNotice(null);
    const target = (otpChallengeId ? otpNormalizedPhone || phone : phone).trim();
    if (target.length < 10) {
      setError('Please enter your registered 10-digit mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await doctorAuthApi.sendLoginOtp(target);
      setOtpChallengeId(res.challengeId);
      setOtpMaskedPhone(res.maskedPhone);
      setOtpMaskedEmail(res.maskedEmail ?? null);
      setOtpNormalizedPhone(res.phone);
      setOtpCode('');
      setOtpDevOtp(res.devOtp ?? null);
      setOtpCooldown(res.resendAfterSeconds || 30);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Could not send login OTP.');
      if (err instanceof DoctorApiError && err.data.retryAfterSeconds) {
        setOtpCooldown(err.data.retryAfterSeconds);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyLoginOtp(e: FormEvent) {
    e.preventDefault();
    if (!otpChallengeId) return;
    setError(null);
    setNotice(null);
    if (otpCode.trim().length < 6) {
      setError('Enter the 6-digit OTP sent to your mobile or email.');
      return;
    }
    setLoading(true);
    try {
      await doctorAuthApi.verifyLoginOtp({
        challengeId: otpChallengeId,
        otp: otpCode.trim(),
        rememberMe,
      });
      setLocation('/doctor-portal');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Invalid or expired OTP.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSendForgotOtp(e?: FormEvent) {
    e?.preventDefault();
    setError(null);
    setNotice(null);
    const target = fpPhone.trim() || phone.trim();
    if (target.length < 10) {
      setError('Please enter your registered 10-digit mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await doctorAuthApi.sendForgotPasswordOtp(target);
      setFpPhone(target);
      setFpChallengeId(res.challengeId);
      setFpMaskedPhone(res.maskedPhone);
      setFpMaskedEmail(res.maskedEmail ?? null);
      setFpChannels(res.channels ?? null);
      setFpDevOtp(res.devOtp ?? null);
      setFpCooldown(res.resendAfterSeconds || 30);
      setNotice(res.message);
      setView('forgot-verify');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Could not send password reset OTP.');
      if (err instanceof DoctorApiError && err.data.retryAfterSeconds) {
        setFpCooldown(err.data.retryAfterSeconds);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyForgotOtp(e: FormEvent) {
    e.preventDefault();
    if (!fpChallengeId) return;
    setError(null);
    if (fpOtp.trim().length < 4) {
      setError('Enter the 6-digit OTP sent to your mobile or email.');
      return;
    }
    setLoading(true);
    try {
      const res = await doctorAuthApi.verifyForgotPasswordOtp({
        challengeId: fpChallengeId,
        otp: fpOtp.trim(),
      });
      setFpResetToken(res.resetToken);
      setNotice('OTP verified. Choose a strong new password below.');
      setView('forgot-reset');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Invalid or expired OTP.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCompleteReset(e: FormEvent) {
    e.preventDefault();
    if (!fpResetToken) return;
    setError(null);
    const pwRules = evaluateClinicPasswordRules(newPassword);
    if (!pwRules.every((r) => r.met)) {
      setError('Please satisfy all password strength requirements.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await doctorAuthApi.resetPassword({
        resetToken: fpResetToken,
        password: newPassword,
        confirmPassword,
      });
      setNotice(res.message);
      setPassword('');
      setPhone(fpPhone);
      setView('forgot-done');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Could not reset password.');
    } finally {
      setLoading(false);
    }
  }

  const titleByView: Record<ViewMode, string> = {
    login: 'Doctor Sign In',
    'forgot-send': 'Reset Doctor Password',
    'forgot-verify': 'Verify Reset OTP',
    'forgot-reset': 'Set New Password',
    'forgot-done': 'Password Updated',
  };

  const forgotVerifySubtitle = (() => {
    const smsSent = Boolean(fpChannels?.sms?.sent);
    const emailSent = Boolean(fpChannels?.email?.sent && fpMaskedEmail);
    const phoneDisplay = fpMaskedPhone || fpPhone;
    if (smsSent && emailSent) {
      return `Enter the 6-digit verification code sent via SMS to ${phoneDisplay} and email to ${fpMaskedEmail}.`;
    }
    if (emailSent) {
      return `Enter the 6-digit verification code sent via email to ${fpMaskedEmail}.`;
    }
    return `Enter the 6-digit verification code sent to ${phoneDisplay}.`;
  })();

  const subtitleByView: Record<ViewMode, string> = {
    login:
      authMode === 'otp'
        ? 'Sign in with a 6-digit OTP sent via SMS and email (if on file) to run OPD queues, manage slots, and view patients across all your clinics.'
        : 'Sign in with your mobile number and password to run OPD queues, manage slots, and view patients across all your clinics.',
    'forgot-send': 'Enter your registered mobile number to receive a 6-digit password reset OTP via SMS and email (if on file).',
    'forgot-verify': forgotVerifySubtitle,
    'forgot-reset': 'Create a strong new password for your Doctor Portal account.',
    'forgot-done': 'Your password has been updated. You can now sign in with your new password.',
  };

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={CLINIC_BG_SRC}
      imageAlt="Doctor reviewing OPD schedules and live patient queues"
      badge="Doctor Portal"
      badgeIcon={<Stethoscope className="h-3 w-3" />}
      title={titleByView[view]}
      subtitle={subtitleByView[view]}
      mobileHeroBadge={
        <div className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-[#0B1B4D]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="live-dot h-2 w-2 rounded-full bg-[#38BDF8]" />
          <span>Multi-Clinic OPD</span>
          <span className="text-white/75">· Slots · Patients</span>
        </div>
      }
      photoHighlight={
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(7,18,56,0.55)] backdrop-blur-md">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
              <Activity className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#172C83]">
                <span className="live-dot h-2 w-2 rounded-full bg-[#10B981]" />
                Multi-Clinic Workspace
              </div>
              <div className="mt-0.5 text-[13.5px] font-bold text-[#172B4D]">
                One login for all your clinics & OPD sessions
              </div>
            </div>
          </div>
          <p className="text-[13px] leading-relaxed text-white/85">
            Switch between accepted clinics, pause or resume OPD sessions, update weekly slots and unavailabilities, and review repeat patient visits in one place.
          </p>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#718096]">
          <span>Invited by a clinic? Open your setup link first.</span>
          <Link href="/portals" className="font-semibold text-[#315CEB] hover:underline">
            All Portals
          </Link>
        </div>
      }
    >
      {error && (
        <div
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          role="alert"
          data-testid="alert-doctor-login-error"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800"
          data-testid="alert-doctor-login-notice"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {view === 'login' && (
        <div
          role="tablist"
          aria-label="Doctor sign-in method"
          className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-[#DCE6F7] bg-[#F1F5FC] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={authMode === 'password'}
            onClick={() => {
              setError(null);
              setNotice(null);
              setAuthMode('password');
            }}
            data-testid="tab-doctor-login-password"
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
              setError(null);
              setNotice(null);
              setAuthMode('otp');
            }}
            data-testid="tab-doctor-login-otp"
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 text-[13px] font-semibold transition-all ${
              authMode === 'otp'
                ? 'bg-white text-[#172C83] shadow-sm'
                : 'text-[#5A6B89] hover:text-[#172B4D]'
            }`}
          >
            <MessageSquareText className="h-3.5 w-3.5" />
            Mobile OTP
          </button>
        </div>
      )}

      {view === 'login' && authMode === 'password' && (
        <form onSubmit={handleLogin} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doctor-login-phone" className="text-xs font-semibold text-[#172B4D]">
              Mobile Number
            </Label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctor-login-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                autoComplete="tel"
                className="h-11 rounded-xl border-[#D8E2F2] pl-9 text-sm"
                data-testid="input-doctor-login-phone"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="doctor-login-password" className="text-xs font-semibold text-[#172B4D]">
                Password
              </Label>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setFpPhone(phone);
                  setView('forgot-send');
                }}
                className="text-xs font-semibold text-[#315CEB] hover:text-[#172C83] hover:underline"
                data-testid="button-doctor-forgot-password"
              >
                Forgot password?
              </button>
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctor-login-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your Doctor Portal password"
                autoComplete="current-password"
                className="h-11 rounded-xl border-[#D8E2F2] pl-9 pr-10 text-sm"
                data-testid="input-doctor-login-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="doctor-remember-me"
              checked={rememberMe}
              onCheckedChange={(v) => setRememberMe(Boolean(v))}
            />
            <Label htmlFor="doctor-remember-me" className="cursor-pointer text-xs text-[#4A5975]">
              Keep me signed in on this device for 7 days
            </Label>
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white shadow-md hover:from-[#10235D] hover:to-[#172C83]"
            data-testid="button-doctor-login-submit"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Signing in...
              </>
            ) : (
              'Sign In to Doctor Portal'
            )}
          </Button>
        </form>
      )}

      {view === 'login' && authMode === 'otp' && !otpChallengeId && (
        <form onSubmit={handleSendLoginOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doctor-otp-phone" className="text-xs font-semibold text-[#172B4D]">
              Registered Mobile Number
            </Label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctor-otp-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                autoComplete="tel"
                className="h-11 rounded-xl border-[#D8E2F2] pl-9 text-sm"
                data-testid="input-doctor-otp-phone"
              />
            </div>
            <p className="text-[11.5px] text-[#718096]">
              We will send a 6-digit OTP via SMS and your registered email (if on file) to verify and sign you directly into your Doctor Portal.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Checkbox
              id="doctor-otp-remember-send"
              checked={rememberMe}
              onCheckedChange={(v) => setRememberMe(Boolean(v))}
            />
            <Label htmlFor="doctor-otp-remember-send" className="cursor-pointer text-xs text-[#4A5975]">
              Keep me signed in on this device for 7 days
            </Label>
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white shadow-md hover:from-[#10235D] hover:to-[#172C83]"
            data-testid="button-doctor-otp-send"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending OTP...
              </>
            ) : (
              <>
                <MessageSquareText className="mr-2 h-4 w-4" />
                Send 6-Digit OTP
              </>
            )}
          </Button>
        </form>
      )}

      {view === 'login' && authMode === 'otp' && otpChallengeId && (
        <form onSubmit={handleVerifyLoginOtp} className="space-y-4">
          <div className="flex items-center justify-between rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3.5 py-2.5 text-xs">
            <div>
              <span className="text-[#5A6B89]">OTP sent to </span>
              <span className="font-mono font-semibold text-[#172B4D]">
                {otpMaskedPhone || otpNormalizedPhone}
              </span>
              {otpMaskedEmail && (
                <>
                  <span className="text-[#5A6B89]"> &amp; </span>
                  <span className="font-mono font-semibold text-[#172B4D]">
                    {otpMaskedEmail}
                  </span>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setOtpChallengeId(null);
                setOtpMaskedEmail(null);
                setOtpCode('');
                setOtpDevOtp(null);
                setError(null);
                setNotice(null);
              }}
              className="font-semibold text-[#315CEB] hover:text-[#172C83]"
              data-testid="button-doctor-otp-change-phone"
            >
              Change
            </button>
          </div>

          {otpDevOtp && (
            <div
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              data-testid="banner-doctor-login-dev-otp"
            >
              <span className="font-semibold">Development OTP:</span>{' '}
              <strong className="font-mono text-sm tracking-widest">{otpDevOtp}</strong>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="doctor-login-otp" className="text-xs font-semibold text-[#172B4D]">
              6-Digit Login OTP
            </Label>
            <Input
              id="doctor-login-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value.replace(/\D+/g, '').slice(0, 6))}
              placeholder="Enter 6-digit OTP"
              className="h-12 rounded-xl border-[#D8E2F2] text-center font-mono text-lg font-bold tracking-[0.35em]"
              data-testid="input-doctor-login-otp"
            />
          </div>

          <div className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <Checkbox
                id="doctor-otp-remember-verify"
                checked={rememberMe}
                onCheckedChange={(v) => setRememberMe(Boolean(v))}
                data-testid="checkbox-doctor-otp-remember"
              />
              <Label htmlFor="doctor-otp-remember-verify" className="cursor-pointer text-xs text-[#4A5975]">
                Keep me signed in (7 days)
              </Label>
            </div>
            <button
              type="button"
              disabled={otpCooldown > 0 || loading}
              onClick={() => handleSendLoginOtp()}
              className="inline-flex items-center gap-1 font-semibold text-[#315CEB] hover:text-[#172C83] disabled:cursor-not-allowed disabled:text-[#94A3B8]"
              data-testid="button-doctor-login-otp-resend"
            >
              <RefreshCw className="h-3 w-3" />
              {otpCooldown > 0 ? `Resend in ${otpCooldown}s` : 'Resend OTP'}
            </button>
          </div>

          <Button
            type="submit"
            disabled={loading || otpCode.length < 6}
            className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white shadow-md hover:from-[#10235D] hover:to-[#172C83]"
            data-testid="button-doctor-login-otp-verify"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Verifying...
              </>
            ) : (
              'Verify & Sign In'
            )}
          </Button>
        </form>
      )}

      {view === 'forgot-send' && (
        <form onSubmit={handleSendForgotOtp} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doctor-fp-phone" className="text-xs font-semibold text-[#172B4D]">
              Registered Mobile Number
            </Label>
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctor-fp-phone"
                type="tel"
                value={fpPhone}
                onChange={(e) => setFpPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="h-11 rounded-xl border-[#D8E2F2] pl-9 text-sm"
                data-testid="input-doctor-fp-phone"
              />
            </div>
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]"
            data-testid="button-doctor-fp-send-otp"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Sending OTP...
              </>
            ) : (
              <>
                <MessageSquareText className="mr-2 h-4 w-4" />
                Send Verification OTP
              </>
            )}
          </Button>

          <button
            type="button"
            onClick={() => {
              setError(null);
              setNotice(null);
              setView('login');
            }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4A5975] hover:text-[#172C83]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Sign In
          </button>
        </form>
      )}

      {view === 'forgot-verify' && (
        <form onSubmit={handleVerifyForgotOtp} className="space-y-4">
          {fpChannels && (
            <div
              className="space-y-2 rounded-xl border border-[#D8E2F2] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#172B4D]"
              data-testid="panel-doctor-fp-channels"
            >
              <div className="flex items-center justify-between gap-2" data-testid="status-doctor-fp-sms">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#334155]">
                  <MessageSquareText className="h-3.5 w-3.5 text-[#315CEB]" />
                  SMS · {fpMaskedPhone || fpPhone}
                </span>
                <span
                  className={
                    fpChannels.sms?.sent
                      ? 'rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800'
                      : 'rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600'
                  }
                >
                  {fpChannels.sms?.sent ? 'Sent' : 'Not sent'}
                </span>
              </div>
              {fpMaskedEmail && (
                <div className="flex items-center justify-between gap-2" data-testid="status-doctor-fp-email">
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#334155]">
                    <Mail className="h-3.5 w-3.5 text-[#315CEB]" />
                    Email · {fpMaskedEmail}
                  </span>
                  <span
                    className={
                      fpChannels.email?.sent
                        ? 'rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800'
                        : 'rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600'
                    }
                  >
                    {fpChannels.email?.sent ? 'Sent' : 'Not sent'}
                  </span>
                </div>
              )}
            </div>
          )}

          {fpDevOtp && (
            <div
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              data-testid="banner-doctor-fp-dev-otp"
            >
              Development OTP: <strong className="font-mono text-sm tracking-widest">{fpDevOtp}</strong>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="doctor-fp-otp" className="text-xs font-semibold text-[#172B4D]">
              6-Digit Verification OTP
            </Label>
            <Input
              id="doctor-fp-otp"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={fpOtp}
              onChange={(e) => setFpOtp(e.target.value.replace(/\D+/g, ''))}
              placeholder="Enter 6-digit OTP"
              className="h-11 rounded-xl border-[#D8E2F2] text-center font-mono text-lg tracking-[0.35em]"
              data-testid="input-doctor-fp-otp"
            />
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]"
            data-testid="button-doctor-fp-verify-otp"
          >
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Verify OTP
          </Button>

          <div className="flex items-center justify-between text-xs">
            <button
              type="button"
              onClick={() => setView('forgot-send')}
              className="font-semibold text-[#4A5975] hover:text-[#172C83]"
            >
              Change number
            </button>
            <button
              type="button"
              disabled={fpCooldown > 0 || loading}
              onClick={() => handleSendForgotOtp()}
              className="font-semibold text-[#315CEB] disabled:text-[#94A3B8]"
            >
              {fpCooldown > 0 ? `Resend in ${fpCooldown}s` : 'Resend OTP'}
            </button>
          </div>
        </form>
      )}

      {view === 'forgot-reset' && (
        <form onSubmit={handleCompleteReset} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="doctor-new-pw" className="text-xs font-semibold text-[#172B4D]">
              New Password
            </Label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctor-new-pw"
                type={showNewPw ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Create a strong password"
                className="h-11 rounded-xl border-[#D8E2F2] pl-9 pr-10 text-sm"
                data-testid="input-doctor-reset-password"
              />
              <button
                type="button"
                onClick={() => setShowNewPw((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096]"
              >
                {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="doctor-confirm-pw" className="text-xs font-semibold text-[#172B4D]">
              Confirm New Password
            </Label>
            <Input
              id="doctor-confirm-pw"
              type={showNewPw ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              className="h-11 rounded-xl border-[#D8E2F2] text-sm"
              data-testid="input-doctor-reset-confirm"
            />
          </div>

          <PasswordStrengthChecklist password={newPassword} confirmPassword={confirmPassword} />

          <Button
            type="submit"
            disabled={loading}
            className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]"
            data-testid="button-doctor-reset-submit"
          >
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Save New Password
          </Button>
        </form>
      )}

      {view === 'forgot-done' && (
        <div className="space-y-4">
          <Button
            type="button"
            onClick={() => {
              setError(null);
              setView('login');
            }}
            className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]"
          >
            Return to Doctor Sign In
          </Button>
        </div>
      )}
    </PortalSplitLayout>
  );
}
