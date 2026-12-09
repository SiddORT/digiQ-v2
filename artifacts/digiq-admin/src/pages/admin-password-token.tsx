import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';
import {
  AdminApiError,
  completeAdminResetPassword,
  completeAdminSetPassword,
  validateAdminEmailToken,
  type AdminTokenValidationResult,
} from '@/lib/admin-rbac';

const BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;

export function AdminPasswordTokenPage({ mode }: { mode: 'invite' | 'reset' }) {
  const [, setLocation] = useLocation();
  const isInvite = mode === 'invite';
  const purpose = isInvite ? 'invite' : 'password_reset';

  const [token] = useState(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('token')?.trim() || '';
  });

  const [validationState, setValidationState] = useState<
    | { status: 'loading' }
    | { status: 'valid'; info: AdminTokenValidationResult }
    | { status: 'invalid'; message: string }
  >({ status: 'loading' });

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [completedMessage, setCompletedMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!token) {
      setValidationState({
        status: 'invalid',
        message: isInvite
          ? 'This invitation link is missing its security token. Ask your administrator to resend your invite.'
          : 'This password reset link is missing its security token. Please request a new reset email.',
      });
      return;
    }

    setValidationState({ status: 'loading' });
    validateAdminEmailToken(token, purpose)
      .then((info) => {
        if (active) setValidationState({ status: 'valid', info });
      })
      .catch((err) => {
        if (!active) return;
        const msg =
          err instanceof AdminApiError
            ? err.data?.error || err.message
            : 'This link is invalid or has expired.';
        setValidationState({ status: 'invalid', message: msg });
      });

    return () => {
      active = false;
    };
  }, [token, purpose, isInvite]);

  const rules = useMemo(() => evaluateClinicPasswordRules(password), [password]);
  const allRulesMet = rules.every((r) => r.met);
  const passwordsMatch = password.length > 0 && password === confirmPassword;
  const canSubmit = allRulesMet && passwordsMatch;

  const submitMutation = useMutation({
    mutationFn: () =>
      isInvite
        ? completeAdminSetPassword({ token, password, confirmPassword })
        : completeAdminResetPassword({ token, password, confirmPassword }),
    onSuccess: (res) => {
      setPassword('');
      setConfirmPassword('');
      setCompletedMessage(res.message);
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit || submitMutation.isPending) return;
    submitMutation.mutate();
  };

  const title = isInvite ? 'Set your admin password' : 'Reset your admin password';
  const subtitle = isInvite
    ? 'Create a strong password to activate your DigiQ Admin account.'
    : 'Choose a new strong password for your DigiQ Admin account.';

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#10235D]">
      <img
        src={BG_SRC}
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full select-none object-cover object-center"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-gradient-to-br from-[#0B1B4D]/90 via-[#172C83]/78 to-[#0B2347]/88"
      />
      <div aria-hidden="true" className="grid-lines pointer-events-none fixed inset-0 opacity-60" />

      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-lg flex-col justify-center px-4 py-10 sm:px-6">
        <div className="mb-3">
          <Link
            href="/admin"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[12px] font-semibold text-white/90 backdrop-blur-md transition-colors hover:bg-white/20"
            data-testid="link-back-admin-login"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Admin Sign In
          </Link>
        </div>

        <div className="rounded-2xl border border-white/40 bg-white/[0.96] p-6 shadow-[0_24px_60px_-15px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <DigiQLogo imgClassName="h-24 sm:h-28" />
            <div className="mt-4 h-px w-full bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
            <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[#D5E3F8] bg-[#F4F8FF] px-3 py-1 text-[11px] font-semibold text-[#172C83]">
              <KeyRound className="h-3.5 w-3.5 text-[#315CEB]" />
              {isInvite ? 'Account Activation' : 'Password Recovery'}
            </div>
            <h1 className="mt-3 text-xl font-extrabold tracking-tight text-[#172B4D]">{title}</h1>
            <p className="mt-1 text-[13px] text-[#718096]">{subtitle}</p>
          </div>

          {validationState.status === 'loading' && (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <Loader2 className="h-7 w-7 animate-spin text-[#315CEB]" />
              <div className="text-sm font-medium text-[#4A5975]">
                Validating your security link…
              </div>
            </div>
          )}

          {validationState.status === 'invalid' && (
            <div className="space-y-4" data-testid="status-token-invalid">
              <div className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                <div>
                  <div className="font-semibold">Link unavailable</div>
                  <div className="mt-0.5 opacity-90">{validationState.message}</div>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => setLocation('/admin')}
                className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white"
                data-testid="button-go-admin-login"
              >
                Return to Admin Sign In
                <ArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            </div>
          )}

          {validationState.status === 'valid' && completedMessage && (
            <div className="space-y-4" data-testid="status-password-completed">
              <div className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div>
                  <div className="font-semibold">
                    {isInvite ? 'Account activated' : 'Password updated'}
                  </div>
                  <div className="mt-0.5 opacity-90">{completedMessage}</div>
                </div>
              </div>
              <Button
                type="button"
                onClick={() => setLocation('/admin')}
                className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white"
                data-testid="button-continue-to-login"
              >
                Continue to Admin Sign In
                <ArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            </div>
          )}

          {validationState.status === 'valid' && !completedMessage && (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-4 py-3 text-[13px]">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[#172B4D]">
                      {validationState.info.name}
                    </div>
                    <div className="truncate text-[12px] text-[#718096]">
                      {validationState.info.email}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#D5E3F8] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#172C83]">
                    <ShieldCheck className="h-3 w-3 text-[#12BFD0]" />
                    {validationState.info.roleName}
                  </span>
                </div>
              </div>

              {submitMutation.isError && (
                <div
                  className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800"
                  role="alert"
                  data-testid="status-submit-error"
                >
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    {submitMutation.error instanceof AdminApiError
                      ? submitMutation.error.data?.error || submitMutation.error.message
                      : 'Could not update password. Please try again.'}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="new-password" className="text-[13px] font-semibold text-[#172B4D]">
                  New password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="new-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter a strong password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-new-password"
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
                <Label
                  htmlFor="confirm-password"
                  className="text-[13px] font-semibold text-[#172B4D]"
                >
                  Confirm password
                </Label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input
                    id="confirm-password"
                    type={showConfirm ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                    data-testid="input-confirm-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((s) => !s)}
                    aria-label={showConfirm ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                  >
                    {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <PasswordStrengthChecklist password={password} confirmPassword={confirmPassword} />

              <Button
                type="submit"
                disabled={!canSubmit || submitMutation.isPending}
                className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.75)] hover:opacity-95"
                data-testid="button-submit-password"
              >
                {submitMutation.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving password…
                  </>
                ) : isInvite ? (
                  <>
                    Set password &amp; activate account
                    <ArrowRight className="ml-1.5 h-4 w-4" />
                  </>
                ) : (
                  <>
                    Reset password
                    <ArrowRight className="ml-1.5 h-4 w-4" />
                  </>
                )}
              </Button>
            </form>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] font-medium text-white/75">
          DigiQ Healthcare Operations Platform · Protected Admin Access
        </p>
      </div>
    </div>
  );
}

export function AdminSetPasswordPage() {
  return <AdminPasswordTokenPage mode="invite" />;
}

export function AdminResetPasswordPage() {
  return <AdminPasswordTokenPage mode="reset" />;
}
