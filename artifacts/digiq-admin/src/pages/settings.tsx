import { useState, type FormEvent } from 'react';
import { useGetDashboardSummary, useChangeAdminPassword } from '@workspace/api-client-react';
import { KeyRound, Power, Lock, Timer, Hourglass, MonitorSmartphone, Gauge, CheckCircle2 } from 'lucide-react';
import { PageHeader, Panel, ErrorState } from '@/components/kit';
import { ConfirmDialog, useAdmin, useAdminPermission, useSignOut } from '@/components/app-shell';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, fmtDateTime } from '@/lib/auth';
import { useToast } from '@/hooks/use-toast';

export default function SettingsPage() {
  const admin = useAdmin();
  const { can } = useAdminPermission();
  const canEditSettings = can('settings', 'edit');
  const { data, isLoading, isError, error, refetch } = useGetDashboardSummary({
    query: { enabled: can('dashboard', 'view') },
  });
  const change = useChangeAdminPassword();
  const signOut = useSignOut();
  const { toast } = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalErr(null);
    if (next.length < 12) return setLocalErr('New password must be at least 12 characters.');
    if (next !== confirmPw) return setLocalErr('New password and confirmation do not match.');
    if (next === cur) return setLocalErr('New password must differ from the current one.');
    change.mutate({ data: { currentPassword: cur, newPassword: next } }, {
      onSuccess: (r) => { setCur(''); setNext(''); setConfirmPw(''); toast({ title: 'Password updated', description: r.message }); },
    });
  };

  const policy = data?.securityPolicy;
  const rows = [
    { icon: Lock, label: 'Lockout threshold', desc: 'Consecutive failed sign-ins before lock', v: policy?.maxFailedAttempts, u: 'attempts' },
    { icon: Timer, label: 'Lockout duration', desc: 'How long a locked account stays locked', v: policy?.lockoutDurationMinutes, u: 'min' },
    { icon: Hourglass, label: 'Idle timeout', desc: 'Inactivity before a session ends', v: policy?.sessionIdleTimeoutMinutes, u: 'min' },
    { icon: MonitorSmartphone, label: 'Session expiry', desc: 'Absolute lifetime of any session', v: policy?.sessionAbsoluteTimeoutHours, u: 'hrs' },
    { icon: Gauge, label: 'Rate limit', desc: 'Authentication requests per IP', v: policy?.rateLimitPerMinute, u: '/ min' },
  ];
  const strength = Math.min(4, [next.length >= 12, /[A-Z]/.test(next) && /[a-z]/.test(next), /\d/.test(next), /[^A-Za-z0-9]/.test(next)].filter(Boolean).length);

  return (
    <div>
      <PageHeader eyebrow="Account" title="Security & Account Settings" description="Review the policy protecting this console and rotate your credentials." />
      <div className="grid gap-5 lg:grid-cols-5">
        <Panel title="Active security policy" subtitle="Server-enforced, read-only" className="lg:col-span-3">
          {isError ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : (
            <ul className="divide-y divide-[#EEF2FA]">
              {rows.map((r) => (
                <li key={r.label} className="flex items-center gap-4 px-5 py-4">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF0FE] text-[#315CEB]"><r.icon className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1"><div className="text-[14px] font-semibold text-[#172B4D]">{r.label}</div><div className="text-[12px] text-[#718096]">{r.desc}</div></div>
                  {isLoading ? <Skeleton className="h-6 w-16" /> : <div className="text-right" data-testid={`text-policy-${r.label.toLowerCase().replace(/\s/g, '-')}`}><span className="font-mono text-xl font-semibold text-[#172B4D]">{r.v}</span> <span className="text-[12px] text-[#718096]">{r.u}</span></div>}
                </li>
              ))}
            </ul>
          )}
          <div className="border-t border-[#E6ECF7] bg-[#F8FAFE] px-5 py-3 text-[12px] text-[#718096]">
            Signed in as <span className="font-semibold text-[#172B4D]">{admin?.user.email}</span> · session expires {fmtDateTime(admin?.sessionExpiresAt)}
          </div>
        </Panel>

        <div className="space-y-5 lg:col-span-2">
          <Panel title="Change password" subtitle="Minimum 12 characters" bodyClass="p-5">
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-1.5"><Label htmlFor="cur">Current password</Label><Input id="cur" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} className="h-10 rounded-xl" data-testid="input-current-password" /></div>
              <div className="space-y-1.5">
                <Label htmlFor="new">New password</Label>
                <Input id="new" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} className="h-10 rounded-xl" data-testid="input-new-password" />
                <div className="flex gap-1 pt-1">{[0, 1, 2, 3].map((i) => <span key={i} className={`h-1 flex-1 rounded-full ${i < strength ? (strength >= 3 ? 'bg-[#12BFD0]' : 'bg-amber-400') : 'bg-[#E6ECF7]'}`} />)}</div>
              </div>
              <div className="space-y-1.5"><Label htmlFor="conf">Confirm new password</Label><Input id="conf" type="password" autoComplete="new-password" required value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} className="h-10 rounded-xl" data-testid="input-confirm-password" /></div>
              {(localErr || change.isError) && <div className="rounded-lg bg-rose-50 px-3 py-2 text-[13px] text-rose-700" data-testid="status-password-error">{localErr ?? errorMessage(change.error)}</div>}
              {change.isSuccess && !localErr && <div className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[13px] text-emerald-700"><CheckCircle2 className="h-4 w-4" />{change.data.message}</div>}
              <Button type="submit" disabled={change.isPending || !canEditSettings} className="w-full rounded-xl bg-[#172C83] hover:bg-[#10235D]" data-testid="button-change-password"><KeyRound className="mr-1.5 h-4 w-4" />{change.isPending ? 'Updating…' : 'Update password'}</Button>
            </form>
          </Panel>
          <Panel title="Emergency sign-out" bodyClass="p-5">
            <p className="mb-4 text-[13px] text-[#718096]">Suspect a compromised device? Revoke every active session immediately, including this one.</p>
            <Button variant="outline" className="w-full rounded-xl border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => setConfirmAll(true)} data-testid="button-settings-logout-all"><Power className="mr-1.5 h-4 w-4" />Logout all devices</Button>
          </Panel>
        </div>
      </div>
      <ConfirmDialog open={confirmAll} onOpenChange={setConfirmAll} testId="settings-logout-all" title="Sign out of every device?" description="All active sessions will be revoked and you will need to sign in again." confirmLabel="Logout all devices" onConfirm={signOut.logoutAll} pending={signOut.pendingAll} />
    </div>
  );
}
