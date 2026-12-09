import { useState } from 'react';
import { useGetDashboardSummary } from '@workspace/api-client-react';
import { Power, Lock, Timer, Hourglass, MonitorSmartphone, Gauge } from 'lucide-react';
import { PageHeader, Panel, ErrorState } from '@/components/kit';
import { ConfirmDialog, useAdmin, useAdminPermission, useSignOut } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, fmtDateTime } from '@/lib/auth';

export default function SettingsPage() {
  const admin = useAdmin();
  const { can } = useAdminPermission();
  const { data, isLoading, isError, error, refetch } = useGetDashboardSummary({
    query: { enabled: can('dashboard', 'view') },
  });
  const signOut = useSignOut();
  const [confirmAll, setConfirmAll] = useState(false);

  const policy = data?.securityPolicy;
  const rows = [
    { icon: Lock, label: 'Lockout threshold', desc: 'Consecutive failed sign-ins before lock', v: policy?.maxFailedAttempts, u: 'attempts' },
    { icon: Timer, label: 'Lockout duration', desc: 'How long a locked account stays locked', v: policy?.lockoutDurationMinutes, u: 'min' },
    { icon: Hourglass, label: 'Idle timeout', desc: 'Inactivity before a session ends', v: policy?.sessionIdleTimeoutMinutes, u: 'min' },
    { icon: MonitorSmartphone, label: 'Session expiry', desc: 'Absolute lifetime of any session', v: policy?.sessionAbsoluteTimeoutHours, u: 'hrs' },
    { icon: Gauge, label: 'Rate limit', desc: 'Authentication requests per IP', v: policy?.rateLimitPerMinute, u: '/ min' },
  ];

  return (
    <div>
      <PageHeader
        eyebrow="Account"
        title="Security & Account Settings"
        description="Review the policy protecting this console and manage emergency session sign-out."
      />
      <div className="grid items-start gap-5 lg:grid-cols-5">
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

        <Panel title="Emergency sign-out" className="lg:col-span-2" bodyClass="p-5">
          <p className="mb-4 text-[13px] text-[#718096]">Suspect a compromised device? Revoke every active session immediately, including this one.</p>
          <Button variant="outline" className="w-full rounded-xl border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => setConfirmAll(true)} data-testid="button-settings-logout-all"><Power className="mr-1.5 h-4 w-4" />Logout all devices</Button>
        </Panel>
      </div>
      <ConfirmDialog open={confirmAll} onOpenChange={setConfirmAll} testId="settings-logout-all" title="Sign out of every device?" description="All active sessions will be revoked and you will need to sign in again." confirmLabel="Logout all devices" onConfirm={signOut.logoutAll} pending={signOut.pendingAll} />
    </div>
  );
}
