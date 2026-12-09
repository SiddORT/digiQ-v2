import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import {
  useListSessions, getListSessionsQueryKey, useRevokeSession, getGetDashboardSummaryQueryKey,
  type ListSessionsStatus, type AdminSessionItem,
} from '@workspace/api-client-react';
import { Monitor, Smartphone, LogOut, Power, MonitorSmartphone } from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState, EmptyState, TableSkeleton, th, td } from '@/components/kit';
import { ConfirmDialog, useAdminPermission, useSignOut } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import { errorMessage, fmtDateTime, fmtRelative } from '@/lib/auth';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

const FILTERS: ListSessionsStatus[] = ['all', 'active', 'revoked', 'expired'];

export default function SessionsPage() {
  const [status, setStatus] = useState<ListSessionsStatus>('all');
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const params = { status };
  const { data, isLoading, isError, error, refetch } = useListSessions(params, { query: { queryKey: getListSessionsQueryKey(params) } });
  const revoke = useRevokeSession();
  const signOut = useSignOut();
  const { can } = useAdminPermission();
  const canRevokeSession = can('sessions', 'status');
  const [target, setTarget] = useState<AdminSessionItem | null>(null);
  const [confirm, setConfirm] = useState<null | 'current' | 'all'>(null);

  const doRevoke = () => {
    if (!target) return;
    const wasCurrent = target.isCurrent;
    revoke.mutate({ sessionId: target.id }, {
      onSuccess: (r) => {
        setTarget(null);
        if (wasCurrent) { qc.clear(); setLocation('/admin'); return; }
        toast({ title: 'Session revoked', description: r.message });
        qc.invalidateQueries({ queryKey: getListSessionsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetDashboardSummaryQueryKey() });
      },
      onError: (e) => toast({ title: 'Could not revoke session', description: errorMessage(e), variant: 'destructive' }),
    });
  };

  return (
    <div>
      <PageHeader
        eyebrow="Security"
        title="Session Management"
        description="Every device signed in to your Super Admin account. Revoke anything you don't recognise."
        actions={<>
          <Button variant="outline" className="rounded-xl border-[#DCE4F5]" onClick={() => setConfirm('current')} data-testid="button-logout-current"><LogOut className="mr-1.5 h-4 w-4" />Logout current device</Button>
          <Button className="rounded-xl bg-rose-600 hover:bg-rose-700" onClick={() => setConfirm('all')} data-testid="button-logout-all"><Power className="mr-1.5 h-4 w-4" />Logout all devices</Button>
        </>}
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[#DCE4F5] bg-white p-1">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setStatus(f)} data-testid={`filter-status-${f}`}
              className={cn('rounded-lg px-3.5 py-1.5 text-[12px] font-semibold capitalize transition-colors', status === f ? 'bg-[#172C83] text-white' : 'text-[#718096] hover:text-[#172B4D]')}>
              {f}
            </button>
          ))}
        </div>
        {data && <div className="text-[12px] text-[#718096]" data-testid="text-session-counts"><span className="font-mono font-semibold text-[#172B4D]">{data.activeCount}</span> active of <span className="font-mono font-semibold text-[#172B4D]">{data.totalCount}</span> total</div>}
      </div>

      <Panel>
        {isLoading ? <TableSkeleton rows={6} cols={6} /> : isError ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : !data?.sessions.length ? (
          <EmptyState icon={<MonitorSmartphone className="h-5 w-5" />} title={`No ${status === 'all' ? '' : status + ' '}sessions`} description="Try a different status filter." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px]">
              <thead className="bg-[#F8FAFE]"><tr>
                <th className={th}>Device</th><th className={th}>IP address</th><th className={th}>Signed in</th><th className={th}>Last active</th><th className={th}>Expires</th><th className={th}>Status</th><th className={`${th} text-right`}>Action</th>
              </tr></thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {data.sessions.map((s) => {
                  const mobile = /android|ios|iphone|mobile/i.test(`${s.operatingSystem} ${s.deviceName}`);
                  const Icon = mobile ? Smartphone : Monitor;
                  return (
                    <tr key={s.id} className={cn('transition-colors hover:bg-[#F8FAFE]', s.isCurrent && 'bg-[#F2F9FE]')} data-testid={`row-session-${s.id}`}>
                      <td className={td}>
                        <div className="flex items-center gap-3">
                          <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl', s.isCurrent ? 'bg-[#E3F8FA] text-[#0B8E9B]' : 'bg-[#EEF2FA] text-[#172C83]')}><Icon className="h-4 w-4" /></span>
                          <div>
                            <div className="flex items-center gap-2 font-semibold">{s.deviceName}{s.isCurrent && <StatusPill tone="teal" testId={`badge-current-${s.id}`}>This device</StatusPill>}</div>
                            <div className="text-[12px] text-[#718096]">{s.browser} · {s.operatingSystem}</div>
                          </div>
                        </div>
                      </td>
                      <td className={`${td} font-mono text-[12px]`}>{s.ipAddress}</td>
                      <td className={`${td} whitespace-nowrap`}>{fmtDateTime(s.createdAt)}</td>
                      <td className={`${td} whitespace-nowrap text-[#718096]`}>{fmtRelative(s.lastActivityAt)}</td>
                      <td className={`${td} whitespace-nowrap text-[#718096]`}>{s.revokedAt ? `Revoked ${fmtRelative(s.revokedAt)}` : fmtDateTime(s.expiresAt)}</td>
                      <td className={td}><StatusPill tone={s.status} testId={`status-session-${s.id}`}>{s.status}</StatusPill></td>
                      <td className={`${td} text-right`}>
                        {s.status === 'active' && canRevokeSession ? (
                          <Button size="sm" variant="outline" className="rounded-lg border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => setTarget(s)} data-testid={`button-revoke-${s.id}`}>Logout device</Button>
                        ) : <span className="text-[12px] text-[#A0AEC0]">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <ConfirmDialog open={!!target} onOpenChange={(o) => !o && setTarget(null)} testId="revoke-session"
        title={target?.isCurrent ? 'Revoke your current session?' : `Logout ${target?.deviceName ?? 'device'}?`}
        description={target?.isCurrent ? 'This is the device you are using. You will be signed out immediately.' : `The session from ${target?.ipAddress ?? ''} (${target?.browser ?? ''}) will be terminated and must re-authenticate.`}
        confirmLabel="Revoke session" onConfirm={doRevoke} pending={revoke.isPending} />
      <ConfirmDialog open={confirm === 'current'} onOpenChange={(o) => !o && setConfirm(null)} testId="sessions-logout-current"
        title="Sign out of this device?" description="Your current session will be revoked and you will return to the sign-in screen."
        confirmLabel="Logout this device" onConfirm={signOut.logoutCurrent} pending={signOut.pendingCurrent} />
      <ConfirmDialog open={confirm === 'all'} onOpenChange={(o) => !o && setConfirm(null)} testId="sessions-logout-all"
        title="Sign out of every device?" description="All active sessions, including this one, will be revoked immediately."
        confirmLabel="Logout all devices" onConfirm={signOut.logoutAll} pending={signOut.pendingAll} />
    </div>
  );
}
