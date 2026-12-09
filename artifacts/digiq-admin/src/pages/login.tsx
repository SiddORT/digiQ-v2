import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useLoginAdmin, useGetCurrentAdmin, getGetCurrentAdminQueryKey,
} from '@workspace/api-client-react';
import { Eye, EyeOff, Lock, Mail, ShieldAlert, Clock, Ban, Activity, ArrowLeft, ArrowRight, CheckCircle2, KeyRound } from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { asApiError, errorMessage, fmtDateTime } from '@/lib/auth';
import { requestAdminForgotPassword } from '@/lib/admin-rbac';

const LOGIN_BG_SRC = `${import.meta.env.BASE_URL}login-bg.jpg`;

type Banner = { icon: typeof Ban; title: string; body: string; tone: 'rose' | 'amber' };

function describeLoginError(e: unknown): Banner {
  const err = asApiError(e);
  const code = (err.data?.code || '').toUpperCase();
  const msg = err.data?.error;
  if (err.status === 423 || code.includes('LOCK')) {
    return { icon: Clock, tone: 'amber', title: 'Account temporarily locked',
      body: `${msg ?? 'Too many failed attempts.'}${err.data?.lockedUntil ? ` Access resumes at ${fmtDateTime(err.data.lockedUntil)}.` : ''}` };
  }
  if (err.status === 429 || code.includes('RATE')) {
    return { icon: Activity, tone: 'amber', title: 'Too many requests',
      body: `${msg ?? 'Sign-in is rate limited.'}${err.data?.retryAfterSeconds ? ` Try again in ${err.data.retryAfterSeconds}s.` : ''}` };
  }
  if (code === 'ACCOUNT_INVITED') {
    return { icon: Mail, tone: 'amber', title: 'Account awaiting activation',
      body: msg ?? 'Please open the invitation link sent to your email to set your password and activate your account.' };
  }
  if (err.status === 403 || code.includes('INACTIVE') || code.includes('UNAUTHORIZED') || code.includes('FORBIDDEN')) {
    return { icon: Ban, tone: 'rose', title: 'Account not authorised', body: msg ?? 'This account or its assigned role is currently inactive.' };
  }
  if (err.status === 401 || code.includes('INVALID')) {
    return { icon: ShieldAlert, tone: 'rose', title: 'Invalid credentials', body: msg ?? 'The email or password you entered is incorrect.' };
  }
  return { icon: ShieldAlert, tone: 'rose', title: 'Sign-in failed', body: errorMessage(e) };
}

export default function LoginPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const [mode, setMode] = useState<'login' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSentMessage, setForgotSentMessage] = useState<string | null>(null);
  const login = useLoginAdmin();
  const forgotMutation = useMutation({
    mutationFn: (targetEmail: string) => requestAdminForgotPassword(targetEmail),
    onSuccess: (res) => {
      setForgotSentMessage(res.message);
    },
  });
  const me = useGetCurrentAdmin({ query: { queryKey: getGetCurrentAdminQueryKey(), retry: false } });

  useEffect(() => { if (me.data) setLocation('/dashboard'); }, [me.data, setLocation]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ data: { email: email.trim(), password, rememberMe: remember } }, {
      onSuccess: async () => {
        setPassword('');
        await qc.invalidateQueries({ queryKey: getGetCurrentAdminQueryKey() });
        setLocation('/dashboard');
      },
    });
  };

  const submitForgot = (e: FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim() || forgotMutation.isPending) return;
    forgotMutation.mutate(forgotEmail.trim());
  };

  const banner = login.isError ? describeLoginError(login.error) : null;

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#10235D]">
      {/* Full-bleed enterprise healthcare background image */}
      <img
        src={LOGIN_BG_SRC}
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover object-center select-none"
      />
      {/* Brand-calibrated deep navy & electric blue scrim for contrast */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 bg-gradient-to-br from-[#0B1B4D]/90 via-[#172C83]/78 to-[#0B2347]/88"
      />
      <div aria-hidden="true" className="grid-lines pointer-events-none fixed inset-0 opacity-60" />

      {/* Main responsive container */}
      <div className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-7xl flex-col justify-center px-4 py-8 sm:px-6 md:px-10 lg:flex-row lg:items-center lg:justify-between lg:gap-12 lg:py-12">
        {/* Left editorial / security posture column (desktop & wide tablet) */}
        <div className="hidden max-w-xl flex-1 flex-col justify-between text-white lg:flex">
          <div className="rise">
            <div className="mb-7 flex items-center gap-4">
              <DigiQLogo onDark className="px-5 py-3" imgClassName="h-24 xl:h-28" />
              <div className="h-14 w-px bg-white/20" />
              <span className="text-xs font-semibold uppercase tracking-[0.2em] text-[#9DEAF2]">
                Super Admin
              </span>
            </div>

            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/[0.08] px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9DEAF2] backdrop-blur-md">
              <span className="live-dot h-1.5 w-1.5 rounded-full bg-[#12BFD0]" />
              Security Command Center
            </div>

            <h1 className="text-[40px] font-extrabold leading-[1.08] tracking-tight text-white xl:text-[44px]">
              Every clinic, queue and session — under one trusted key.
            </h1>

            <p className="mt-4 max-w-lg text-[15px] leading-relaxed text-white/80">
              Authenticate as the DigiQ Super Admin to audit security events, watch sign-in activity and control every active device across the organisation.
            </p>

            <div className="mt-9 grid max-w-lg grid-cols-3 gap-3">
              {[
                ['Role - Superadmin', 'Reserved'],
                ['Audit', 'Every event'],
                ['Sessions', 'Revocable'],
              ].map(([a, b]) => (
                <div
                  key={a}
                  className="rounded-xl border border-white/15 bg-white/[0.08] p-3.5 backdrop-blur-md"
                >
                  <div className="text-[13px] font-bold text-white">{a}</div>
                  <div className="text-[11px] text-white/65">{b}</div>
                </div>
              ))}
            </div>

            <p className="mt-10 text-[12px] text-white/60">
              Protected system. Access attempts are logged with IP, device and timestamp.
            </p>
          </div>
        </div>

        {/* Right sign-in card column (centered on mobile/tablet, anchored right on desktop) */}
        <div className="mx-auto w-full max-w-[440px] shrink-0 lg:mx-0 rise">
          <div className="mb-3">
            <Link
              href="/portals"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-[12px] font-semibold text-white/90 backdrop-blur-md transition-colors hover:bg-white/20"
              data-testid="link-back-portals"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              All portals
            </Link>
          </div>
          <div className="rounded-2xl border border-white/40 bg-white/[0.95] p-6 shadow-[0_24px_60px_-15px_rgba(7,18,56,0.55)] backdrop-blur-md sm:p-8">
            {/* Official DigiQ Logo prominently displayed on clean white surface */}
            <div className="mb-6 flex flex-col items-center text-center">
              <DigiQLogo imgClassName="h-28 sm:h-32" />
              <div className="mt-5 h-px w-full bg-gradient-to-r from-transparent via-[#DCE6F7] to-transparent" />
              <h2 className="mt-4 text-xl font-extrabold tracking-tight text-[#172B4D]">
                {mode === 'login' ? 'Admin Portal sign in' : 'Reset admin password'}
              </h2>
              <p className="mt-1 text-[13px] text-[#718096]">
                {mode === 'login'
                  ? 'Use your organisation credentials to access the control plane.'
                  : 'Enter your admin email address to receive a secure password reset link.'}
              </p>
            </div>

            {mode === 'forgot' ? (
              <div className="space-y-4">
                {forgotSentMessage && (
                  <div
                    className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900"
                    role="status"
                    data-testid="status-forgot-password-sent"
                  >
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    <div>
                      <div className="font-semibold">Check your inbox</div>
                      <div className="mt-0.5 opacity-90">{forgotSentMessage}</div>
                    </div>
                  </div>
                )}

                {forgotMutation.isError && (
                  <div
                    className="flex gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800"
                    role="alert"
                    data-testid="status-forgot-password-error"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>{errorMessage(forgotMutation.error)}</div>
                  </div>
                )}

                <form onSubmit={submitForgot} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="forgot-email" className="text-[13px] font-semibold text-[#172B4D]">
                      Admin email address
                    </Label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                      <Input
                        id="forgot-email"
                        type="email"
                        required
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        placeholder="admin@digi-q.in"
                        className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                        data-testid="input-forgot-email"
                      />
                    </div>
                  </div>

                  <Button
                    type="submit"
                    disabled={forgotMutation.isPending}
                    className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.75)] hover:opacity-95"
                    data-testid="button-send-reset-link"
                  >
                    {forgotMutation.isPending ? (
                      'Sending reset link…'
                    ) : (
                      <>
                        <KeyRound className="mr-1.5 h-4 w-4" />
                        Send password reset link
                      </>
                    )}
                  </Button>
                </form>

                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setForgotSentMessage(null);
                    forgotMutation.reset();
                  }}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[13px] font-semibold text-[#315CEB] transition-colors hover:bg-[#F4F8FF] hover:text-[#172C83]"
                  data-testid="button-back-to-login"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Back to sign in
                </button>
              </div>
            ) : (
              <>
                {banner && (
                  <div
                    className={`mb-5 flex gap-3 rounded-xl border p-3.5 text-sm ${
                      banner.tone === 'rose'
                        ? 'border-rose-200 bg-rose-50 text-rose-800'
                        : 'border-amber-200 bg-amber-50 text-amber-800'
                    }`}
                    data-testid="status-login-error"
                    role="alert"
                  >
                    <banner.icon className="mt-0.5 h-4 w-4 shrink-0" />
                    <div>
                      <div className="font-semibold">{banner.title}</div>
                      <div className="mt-0.5 opacity-90">{banner.body}</div>
                    </div>
                  </div>
                )}

                <form onSubmit={submit} className="space-y-4" autoComplete="on">
                  <div className="space-y-1.5">
                    <Label htmlFor="email" className="text-[13px] font-semibold text-[#172B4D]">
                      Email address
                    </Label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                      <Input
                        id="email"
                        type="email"
                        required
                        autoComplete="username"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="admin@digi-q.in"
                        className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10"
                        data-testid="input-email"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor="password" className="text-[13px] font-semibold text-[#172B4D]">
                        Password
                      </Label>
                      <button
                        type="button"
                        onClick={() => {
                          setForgotEmail(email.trim());
                          setForgotSentMessage(null);
                          forgotMutation.reset();
                          setMode('forgot');
                        }}
                        className="text-[12px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                        data-testid="button-forgot-password"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                      <Input
                        id="password"
                        type={show ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="h-11 rounded-xl border-[#D8E2F2] bg-white pl-10 pr-11"
                        data-testid="input-password"
                      />
                      <button
                        type="button"
                        onClick={() => setShow((s) => !s)}
                        aria-label={show ? 'Hide password' : 'Show password'}
                        className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
                        data-testid="button-toggle-password"
                      >
                        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-[#172B4D]">
                    <Checkbox
                      checked={remember}
                      onCheckedChange={(v) => setRemember(v === true)}
                      data-testid="checkbox-remember"
                    />
                    Keep me signed in on this device
                  </label>

                  <Button
                    type="submit"
                    disabled={login.isPending}
                    className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[14px] font-semibold text-white shadow-[0_10px_24px_-10px_rgba(49,92,235,0.75)] hover:opacity-95"
                    data-testid="button-login"
                  >
                    {login.isPending ? (
                      'Verifying credentials…'
                    ) : (
                      <>
                        Sign in securely
                        <ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                      </>
                    )}
                  </Button>
                </form>
              </>
            )}
          </div>

          <p className="mt-5 text-center text-[11px] font-medium text-white/75">
            DigiQ Healthcare Operations Platform · Protected Super Admin Access
          </p>
        </div>
      </div>
    </div>
  );
}
