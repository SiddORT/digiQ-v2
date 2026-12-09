import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import {
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MessageSquareText,
  Phone,
  ShieldAlert,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';
import {
  DoctorApiError,
  doctorAuthApi,
  type DoctorInviteValidationResponse,
} from '@/lib/doctor-api';

const CLINIC_BG_SRC = `${import.meta.env.BASE_URL}clinic-login-bg.jpg`;

type Step = 'loading' | 'invalid' | 'send-otp' | 'verify-otp' | 'set-password';

export default function DoctorActivatePage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const inviteToken = useMemo(() => new URLSearchParams(search).get('token') || '', [search]);

  const [step, setStep] = useState<Step>('loading');
  const [inviteInfo, setInviteInfo] = useState<DoctorInviteValidationResponse | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [otp, setOtp] = useState('');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [setupToken, setSetupToken] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!inviteToken) {
      setError('Missing activation token. Please use the full invite link sent by your clinic.');
      setStep('invalid');
      return;
    }
    setStep('loading');
    doctorAuthApi
      .validateInvite(inviteToken)
      .then((res) => {
        setInviteInfo(res);
        setStep('send-otp');
      })
      .catch((err) => {
        setError(
          err instanceof DoctorApiError
            ? err.message
            : 'This activation link is invalid or has expired.',
        );
        setStep('invalid');
      });
  }, [inviteToken]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  async function handleSendOtp() {
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await doctorAuthApi.sendInviteOtp(inviteToken);
      setChallengeId(res.challengeId);
      setDevOtp(res.devOtp ?? null);
      setCooldown(res.resendAfterSeconds || 30);
      setNotice(res.message);
      setStep('verify-otp');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Unable to send OTP.');
      if (err instanceof DoctorApiError && err.data.retryAfterSeconds) {
        setCooldown(err.data.retryAfterSeconds);
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    if (!challengeId) return;
    setError(null);
    if (otp.trim().length < 4) {
      setError('Please enter the 6-digit OTP.');
      return;
    }
    setLoading(true);
    try {
      const res = await doctorAuthApi.verifyInviteOtp({
        inviteToken,
        challengeId,
        otp: otp.trim(),
      });
      setSetupToken(res.setupToken);
      setNotice(res.message);
      setStep('set-password');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Invalid or expired OTP.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCompleteActivation(e: FormEvent) {
    e.preventDefault();
    if (!setupToken) return;
    setError(null);
    const rules = evaluateClinicPasswordRules(password);
    if (!rules.every((r) => r.met)) {
      setError('Please satisfy all password strength requirements.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      await doctorAuthApi.completeInvite({
        inviteToken,
        setupToken,
        password,
        confirmPassword,
        rememberMe: true,
      });
      setLocation('/doctor-portal');
    } catch (err) {
      setError(err instanceof DoctorApiError ? err.message : 'Could not activate account.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={CLINIC_BG_SRC}
      imageAlt="DigiQ Doctor Portal account activation"
      badge="Doctor Account Activation"
      badgeIcon={<Stethoscope className="h-3 w-3" />}
      title="Activate Your Doctor Portal"
      subtitle="Verify your mobile number via 6-digit OTP and set a password to access your clinics, live OPD queues, and patient lists."
      photoHighlight={
        <div className="max-w-md space-y-3">
          <div className="inline-flex items-center gap-3 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-lg">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#172C83]">
                Verified Mobile Identity
              </div>
              <div className="text-xs font-semibold text-[#172B4D]">
                One account links all your clinics securely
              </div>
            </div>
          </div>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#718096]">
          <span>Already activated?</span>
          <Link href="/doctor-login" className="font-semibold text-[#315CEB] hover:underline">
            Sign In to Doctor Portal
          </Link>
        </div>
      }
    >
      {step === 'loading' && (
        <div className="flex flex-col items-center justify-center gap-3 py-10 text-xs text-[#718096]">
          <Loader2 className="h-6 w-6 animate-spin text-[#315CEB]" />
          Validating your invitation link...
        </div>
      )}

      {step === 'invalid' && (
        <div className="space-y-4">
          <div
            className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs font-medium text-rose-800"
            data-testid="alert-doctor-invite-invalid"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
          <Link href="/doctor-login">
            <Button className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]">
              Go to Doctor Sign In
            </Button>
          </Link>
        </div>
      )}

      {step !== 'loading' && step !== 'invalid' && inviteInfo && (
        <div className="space-y-4">
          {/* Invite summary card */}
          <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-[#172B4D]" data-testid="text-activate-doctor-name">
                  {inviteInfo.doctorName}
                </div>
                {inviteInfo.specialization && (
                  <div className="truncate text-xs text-[#526B94]">{inviteInfo.specialization}</div>
                )}
              </div>
              <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[10.5px] font-bold text-[#172C83]">
                <Building2 className="h-3 w-3 shrink-0" />
                <span className="truncate">{inviteInfo.clinicName}</span>
              </span>
            </div>
            <div className="mt-2 flex items-center gap-1.5 font-mono text-xs text-[#4A5975]">
              <Phone className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
              {inviteInfo.maskedPhone}
            </div>
          </div>

          {/* Step progress indicator */}
          <div className="grid grid-cols-3 gap-1.5 text-center text-[10.5px] font-semibold leading-tight sm:gap-2 sm:text-[11px]">
            <div
              className={`flex items-center justify-center rounded-lg px-1.5 py-1.5 ${
                step === 'send-otp'
                  ? 'bg-[#172C83] text-white'
                  : 'bg-emerald-50 text-emerald-700'
              }`}
            >
              1. Send OTP
            </div>
            <div
              className={`flex items-center justify-center rounded-lg px-1.5 py-1.5 ${
                step === 'verify-otp'
                  ? 'bg-[#172C83] text-white'
                  : step === 'set-password'
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-[#F1F5F9] text-[#64748B]'
              }`}
            >
              2. Verify Mobile
            </div>
            <div
              className={`flex items-center justify-center rounded-lg px-1.5 py-1.5 ${
                step === 'set-password'
                  ? 'bg-[#172C83] text-white'
                  : 'bg-[#F1F5F9] text-[#64748B]'
              }`}
            >
              3. Set Password
            </div>
          </div>

          {error && (
            <div
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
              role="alert"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>{notice}</span>
            </div>
          )}

          {step === 'send-otp' && (
            <div className="space-y-3">
              <p className="text-xs leading-relaxed text-[#4A5975]">
                Click below to send a 6-digit verification OTP to your registered mobile number{' '}
                <strong className="font-mono text-[#172B4D]">{inviteInfo.maskedPhone}</strong>.
              </p>
              <Button
                type="button"
                disabled={loading}
                onClick={handleSendOtp}
                className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white hover:from-[#10235D] hover:to-[#172C83]"
                data-testid="button-activate-send-otp"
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
            </div>
          )}

          {step === 'verify-otp' && (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              {devOtp && (
                <div
                  className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
                  data-testid="banner-activate-dev-otp"
                >
                  Development OTP: <strong className="font-mono text-sm tracking-widest">{devOtp}</strong>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="activate-otp" className="text-xs font-semibold text-[#172B4D]">
                  Enter 6-Digit OTP
                </Label>
                <Input
                  id="activate-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D+/g, ''))}
                  placeholder="000000"
                  className="h-11 rounded-xl border-[#D8E2F2] text-center font-mono text-lg tracking-[0.35em]"
                  data-testid="input-activate-otp"
                />
              </div>

              <Button
                type="submit"
                disabled={loading}
                className="h-11 w-full rounded-xl bg-[#172C83] text-sm font-bold text-white hover:bg-[#10235D]"
                data-testid="button-activate-verify-otp"
              >
                {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Verify Mobile Number
              </Button>

              <div className="text-right">
                <button
                  type="button"
                  disabled={cooldown > 0 || loading}
                  onClick={handleSendOtp}
                  className="text-xs font-semibold text-[#315CEB] disabled:text-[#94A3B8]"
                >
                  {cooldown > 0 ? `Resend OTP in ${cooldown}s` : 'Resend OTP'}
                </button>
              </div>
            </form>
          )}

          {step === 'set-password' && (
            <form onSubmit={handleCompleteActivation} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="activate-password" className="text-xs font-semibold text-[#172B4D]">
                  Create Password
                </Label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="activate-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Choose a strong password"
                    className="h-11 rounded-xl border-[#D8E2F2] pl-9 pr-10 text-sm"
                    data-testid="input-activate-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="activate-confirm" className="text-xs font-semibold text-[#172B4D]">
                  Confirm Password
                </Label>
                <Input
                  id="activate-confirm"
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="h-11 rounded-xl border-[#D8E2F2] text-sm"
                  data-testid="input-activate-confirm"
                />
              </div>

              <PasswordStrengthChecklist password={password} confirmPassword={confirmPassword} />

              <Button
                type="submit"
                disabled={loading}
                className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white hover:from-[#10235D] hover:to-[#172C83]"
                data-testid="button-activate-complete"
              >
                {loading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Activating Account...
                  </>
                ) : (
                  'Activate & Open Doctor Portal'
                )}
              </Button>
            </form>
          )}
        </div>
      )}
    </PortalSplitLayout>
  );
}
