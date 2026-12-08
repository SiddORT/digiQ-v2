import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useLoginAdmin, useRequestPasswordReset, useGetCurrentAdmin, getGetCurrentAdminQueryKey,
} from '@workspace/api-client-react';
import { Eye, EyeOff, Lock, Mail, ShieldAlert, ShieldCheck, Clock, Ban, Activity, ArrowRight, KeyRound, CheckCircle2 } from 'lucide-react';
import { DigiQMark, DigiQWordmark } from '@/components/brand-logo';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { asApiError, errorMessage, fmtDateTime } from '@/lib/auth';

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
  if (err.status === 403 || code.includes('INACTIVE') || code.includes('UNAUTHORIZED') || code.includes('FORBIDDEN')) {
    return { icon: Ban, tone: 'rose', title: 'Account not authorised', body: msg ?? 'This account is inactive or lacks Super Admin privileges.' };
  }
  if (err.status === 401 || code.includes('INVALID')) {
    return { icon: ShieldAlert, tone: 'rose', title: 'Invalid credentials', body: msg ?? 'The email or password you entered is incorrect.' };
  }
  return { icon: ShieldAlert, tone: 'rose', title: 'Sign-in failed', body: errorMessage(e) };
}

function ForgotPasswordDialog({ open, onOpenChange, initialEmail }: { open: boolean; onOpenChange: (o: boolean) => void; initialEmail: string }) {
  const [email, setEmail] = useState(initialEmail);
  const reset = useRequestPasswordReset();
  useEffect(() => { if (open) { setEmail(initialEmail); reset.reset(); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e: FormEvent) => { e.preventDefault(); reset.mutate({ data: { email } }); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF0FE] text-[#315CEB]"><KeyRound className="h-5 w-5" /></div>
          <DialogTitle className="text-[#172B4D]">Reset your password</DialogTitle>
          <DialogDescription>Enter your Super Admin email. A reset request is logged to the security audit trail and routed to your registered address.</DialogDescription>
        </DialogHeader>
        {reset.isSuccess ? (
          <div className="flex gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800" data-testid="status-reset-success">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div>{reset.data.message}</div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reset-email">Email address</Label>
              <Input id="reset-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@digi-q.in" className="h-11" data-testid="input-reset-email" />
            </div>
            {reset.isError && <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700" data-testid="status-reset-error">{errorMessage(reset.error)}</div>}
            <Button type="submit" disabled={reset.isPending} className="h-11 w-full bg-[#172C83] hover:bg-[#10235D]" data-testid="button-submit-reset">
              {reset.isPending ? 'Sending request…' : 'Send reset request'}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function LoginPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [forgotOpen, setForgotOpen] = useState(false);
  const login = useLoginAdmin();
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

  const banner = login.isError ? describeLoginError(login.error) : null;

  return (
    <div className="flex min-h-[100dvh] bg-[#F4F7FC]">
      <div className="login-hero relative hidden w-[46%] flex-col justify-between overflow-hidden p-12 text-white lg:flex">
        <div className="grid-lines absolute inset-0" />
        <div className="relative"><DigiQWordmark light /></div>
        <div className="relative max-w-md rise">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#9DEAF2]">
            <span className="live-dot h-1.5 w-1.5 rounded-full bg-[#12BFD0]" />Security Command Center
          </div>
          <h1 className="text-[40px] font-extrabold leading-[1.08] tracking-tight">Every clinic, queue and session — under one trusted key.</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-white/70">Authenticate as the DigiQ Super Admin to audit security events, watch sign-in activity and control every active device across the organisation.</p>
          <div className="mt-10 grid grid-cols-3 gap-3">
            {[['Role ID 1', 'Reserved'], ['Audit', 'Every event'], ['Sessions', 'Revocable']].map(([a, b]) => (
              <div key={a} className="rounded-xl border border-white/10 bg-white/[0.06] p-3.5 backdrop-blur-sm">
                <div className="text-[13px] font-bold">{a}</div>
                <div className="text-[11px] text-white/55">{b}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="relative text-[11px] text-white/45">Protected system. Access attempts are logged with IP, device and timestamp.</div>
      </div>

      <div className="flex flex-1 items-center justify-center px-5 py-10">
        <div className="w-full max-w-[420px] rise">
          <div className="mb-8 lg:hidden"><DigiQWordmark /></div>
          <div className="glass-card p-7 sm:p-8">
            <div className="mb-6 flex items-center gap-3">
              <DigiQMark className="h-11 w-11" />
              <div>
                <h2 className="text-xl font-extrabold tracking-tight text-[#172B4D]">Super Admin sign in</h2>
                <p className="text-[13px] text-[#718096]">Use your organisation credentials.</p>
              </div>
            </div>

            {banner && (
              <div className={`mb-5 flex gap-3 rounded-xl border p-3.5 text-sm ${banner.tone === 'rose' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`} data-testid="status-login-error" role="alert">
                <banner.icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div><div className="font-semibold">{banner.title}</div><div className="mt-0.5 opacity-90">{banner.body}</div></div>
              </div>
            )}

            <form onSubmit={submit} className="space-y-4" autoComplete="on">
              <div className="space-y-1.5">
                <Label htmlFor="email" className="text-[13px] font-semibold text-[#172B4D]">Email address</Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input id="email" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@digi-q.in" className="h-11 rounded-xl bg-white pl-10" data-testid="input-email" />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password" className="text-[13px] font-semibold text-[#172B4D]">Password</Label>
                  <button type="button" onClick={() => setForgotOpen(true)} className="text-[12px] font-semibold text-[#315CEB] hover:text-[#172C83]" data-testid="button-forgot-password">Forgot password?</button>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                  <Input id="password" type={show ? 'text' : 'password'} required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Enter your password" className="h-11 rounded-xl bg-white pl-10 pr-11" data-testid="input-password" />
                  <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]" data-testid="button-toggle-password">
                    {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-[#172B4D]">
                <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} data-testid="checkbox-remember" />
                Keep me signed in on this device
              </label>
              <Button type="submit" disabled={login.isPending} className="group h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-[14px] font-semibold shadow-[0_8px_20px_-10px_rgba(49,92,235,.7)] hover:opacity-95" data-testid="button-login">
                {login.isPending ? 'Verifying credentials…' : <>Sign in securely<ArrowRight className="ml-1.5 h-4 w-4 transition-transform group-hover:translate-x-0.5" /></>}
              </Button>
            </form>
            <div className="mt-6 flex items-center gap-2 border-t border-[#E6ECF7] pt-5 text-[12px] text-[#718096]">
              <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />Encrypted session · lockout after repeated failures
            </div>
          </div>
          <p className="mt-6 text-center text-[11px] text-[#718096]">DigiQ Healthcare Operations Platform</p>
        </div>
      </div>
      <ForgotPasswordDialog open={forgotOpen} onOpenChange={setForgotOpen} initialEmail={email} />
    </div>
  );
}
