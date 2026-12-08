import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { DigiQLogo } from '@/components/brand-logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  ClinicAuthApiError,
  resetClinicPassword,
  validateClinicResetToken,
} from '@/lib/clinic-auth';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;

export function evaluateClinicPasswordRules(password: string) {
  return [
    { key: 'length', label: 'At least 12 characters', met: password.length >= 12 },
    { key: 'upper', label: 'One uppercase letter', met: /[A-Z]/.test(password) },
    { key: 'lower', label: 'One lowercase letter', met: /[a-z]/.test(password) },
    { key: 'digit', label: 'One number', met: /\d/.test(password) },
    { key: 'special', label: 'One special character', met: /[^A-Za-z0-9]/.test(password) },
  ];
}

export function PasswordStrengthChecklist({
  password,
  confirmPassword,
}: {
  password: string;
  confirmPassword: string;
}) {
  const rules = useMemo(() => evaluateClinicPasswordRules(password), [password]);
  const passwordsMatch = password.length > 0 && password === confirmPassword;

  return (
    <div className="rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-3.5">
      <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#455E87]">
        Password security requirements
      </div>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {rules.map((rule) => (
          <div
            key={rule.key}
            className={`flex items-center gap-2 text-[12px] ${
              rule.met ? 'font-medium text-emerald-700' : 'text-[#718096]'
            }`}
          >
            <span
              className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${
                rule.met ? 'bg-emerald-600 text-white' : 'bg-[#DCE6F7]'
              }`}
            >
              {rule.met && <Check className="h-2.5 w-2.5" />}
            </span>
            <span>{rule.label}</span>
          </div>
        ))}
        <div
          className={`flex items-center gap-2 text-[12px] ${
            passwordsMatch ? 'font-medium text-emerald-700' : 'text-[#718096]'
          }`}
        >
          <span
            className={`grid h-4 w-4 shrink-0 place-items-center rounded-full ${
              passwordsMatch ? 'bg-emerald-600 text-white' : 'bg-[#DCE6F7]'
            }`}
          >
            {passwordsMatch && <Check className="h-2.5 w-2.5" />}
          </span>
          <span>Passwords match</span>
        </div>
      </div>
    </div>
  );
}

export default function ClinicResetPasswordPage() {
  const [, setLocation] = useLocation();
  const [token] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token')?.trim() || '';
  });

  const [validationState, setValidationState] = useState<
    | { status: 'loading' }
    | { status: 'valid'; clinicName: string }
    | { status: 'invalid'; message: string; code?: string }
  >(() =>
    token
      ? { status: 'loading' }
      : {
          status: 'invalid',
          message: 'This password reset link is missing a token. Please request a new reset link.',
          code: 'MISSING_TOKEN',
        },
  );

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    validateClinicResetToken(token)
      .then((res) => {
        if (!cancelled) {
          setValidationState({ status: 'valid', clinicName: res.clinicName });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg =
          err instanceof ClinicAuthApiError
            ? err.data.error || err.message
            : 'This password reset link is invalid or has expired.';
        const code = err instanceof ClinicAuthApiError ? err.data.code : undefined;
        setValidationState({ status: 'invalid', message: msg, code });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const rules = useMemo(() => evaluateClinicPasswordRules(password), [password]);
  const allRulesMet = rules.every((r) => r.met);
  const passwordsMatch = password.length > 0 && password === confirmPassword;

  const resetMutation = useMutation({
    mutationFn: resetClinicPassword,
    onSuccess: () => {
      setPassword('');
      setConfirmPassword('');
      setFormError(null);
      setCompleted(true);
    },
    onError: (err: unknown) => {
      if (err instanceof ClinicAuthApiError) {
        setFormError(err.data.error || err.message);
      } else {
        setFormError(err instanceof Error ? err.message : 'Unable to reset password right now.');
      }
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!allRulesMet) {
      setFormError('Please ensure your new password meets all security requirements.');
      return;
    }
    if (!passwordsMatch) {
      setFormError('Password and confirmation password do not match.');
      return;
    }
    resetMutation.mutate({
      resetToken: token,
      password,
      confirmPassword,
    });
  };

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

      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col items-center justify-center px-4 py-8 sm:px-6">
        <div className="mb-4 w-full">
          <Link
            href="/clinic-login"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[12px] font-semibold text-white/90 backdrop-blur-md transition-colors hover:bg-white/20"
            data-testid="link-back-clinic-login"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Clinic Sign In
          </Link>
        </div>

        <div className="rise w-full rounded-2xl border border-white/40 bg-white/[0.95] p-6 shadow-[0_24px_60px_-15px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <DigiQLogo imgClassName="h-20 sm:h-22" />
            <div className="mt-4 h-px w-full bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
            <span className="mt-4 rounded-full bg-[#EAF3FF] px-3 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#172C83]">
              Clinic Account Recovery
            </span>
            <h1 className="mt-2.5 text-xl font-extrabold tracking-tight text-[#172B4D]">
              Reset Clinic Password
            </h1>
            <p className="mt-1 text-[13px] text-[#718096]">
              {validationState.status === 'valid'
                ? `Choose a strong new password for ${validationState.clinicName}.`
                : 'Set a new password to regain access to your Clinic Portal.'}
            </p>
          </div>

          {completed ? (
            <div className="space-y-4" data-testid="status-clinic-reset-success">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                  <div>
                    <div className="font-semibold">Password updated successfully</div>
                    <p className="mt-1 text-xs leading-relaxed opacity-90">
                      Your clinic password has been reset and all previous clinic sessions have been signed out for your security.
                    </p>
                  </div>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => setLocation('/clinic-login')}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                data-testid="button-reset-go-login"
              >
                Continue to Clinic Sign In
                <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
              </Button>
            </div>
          ) : validationState.status === 'loading' ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[#315CEB]" />
              <p className="mt-3 text-sm font-medium text-[#4A5568]">
                Verifying your password reset link…
              </p>
            </div>
          ) : validationState.status === 'invalid' ? (
            <div className="space-y-4" data-testid="status-clinic-reset-invalid">
              <div
                role="alert"
                className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
              >
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <div className="font-semibold">Reset link unavailable</div>
                  <p className="mt-1 text-xs leading-relaxed opacity-90">{validationState.message}</p>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => setLocation('/clinic-login')}
                className="h-11 w-full rounded-xl bg-[#172C83] text-[14px] font-semibold text-white hover:bg-[#10235D]"
                data-testid="button-invalid-reset-back-login"
              >
                Return to Clinic Sign In
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {formError && (
                <div
                  role="alert"
                  data-testid="banner-clinic-reset-error"
                  className="flex gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <p className="text-xs leading-relaxed">{formError}</p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="reset-new-password" className="text-[13px] font-semibold text-[#172B4D]">
                  New password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="reset-new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="Create a strong new password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-reset-new-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reset-confirm-password" className="text-[13px] font-semibold text-[#172B4D]">
                  Confirm new password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="reset-confirm-password"
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="Re-enter your new password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-reset-confirm-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((s) => !s)}
                    aria-label={showConfirm ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                  >
                    {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <PasswordStrengthChecklist password={password} confirmPassword={confirmPassword} />

              <Button
                type="submit"
                disabled={resetMutation.isPending || !allRulesMet || !passwordsMatch}
                className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.7)] hover:opacity-95"
                data-testid="button-reset-password-submit"
              >
                {resetMutation.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Updating password…
                  </>
                ) : (
                  <>
                    <KeyRound className="mr-1.5 h-4 w-4" />
                    Update Clinic Password
                    <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  </>
                )}
              </Button>
            </form>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] font-medium text-white/75">
          DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
        </p>
      </div>
    </div>
  );
}
