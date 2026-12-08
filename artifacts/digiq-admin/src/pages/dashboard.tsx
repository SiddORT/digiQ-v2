import { Link } from 'wouter';
import { useGetDashboardSummary } from '@workspace/api-client-react';
import { MonitorSmartphone, LogIn, ShieldAlert, AlertOctagon, ScrollText, ShieldCheck, ArrowUpRight, Timer, Lock, Gauge, Hourglass } from 'lucide-react';
import { PageHeader, Panel, StatCard, StatusPill, ErrorState, EmptyState, TableSkeleton, th, td } from '@/components/kit';
import { useAdmin } from '@/components/app-shell';
import { errorMessage, fmtDateTime, fmtRelative, humanize } from '@/lib/auth';
import { Skeleton } from '@/components/ui/skeleton';

export default function DashboardPage() {
  const admin = useAdmin();
  const { data, isLoading, isError, error, refetch } = useGetDashboardSummary();

  const first = admin?.user.name.split(' ')[0] ?? 'Admin';
  return (
    <div>
      <PageHeader
        eyebrow="Security Overview"
        title={`Good to see you, ${first}`}
        description="Live posture of your Super Admin account — sessions, sign-in activity and audited events."
        actions={<>
          <Link href="/sessions" className="inline-flex items-center gap-1.5 rounded-xl bg-[#172C83] px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-[#10235D]" data-testid="link-quick-sessions"><MonitorSmartphone className="h-4 w-4" />Session Management</Link>
          <Link href="/audit-logs" className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE4F5] bg-white px-4 py-2.5 text-[13px] font-semibold text-[#172C83] hover:bg-[#F4F7FC]" data-testid="link-quick-audit"><ScrollText className="h-4 w-4" />Audit Logs</Link>
        </>}
      />

      {isError ? <Panel><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></Panel> : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard label="Active sessions" value={data?.activeSessionsCount} loading={isLoading} icon={<MonitorSmartphone className="h-4 w-4" />} accent="linear-gradient(135deg,#315CEB,#087DE5)" hint="Devices signed in now" testId="stat-active-sessions" />
            <StatCard label="Logins today" value={data?.totalLoginsToday} loading={isLoading} icon={<LogIn className="h-4 w-4" />} accent="linear-gradient(135deg,#087DE5,#12BFD0)" hint="Successful authentications" testId="stat-logins-today" />
            <StatCard label="Failed (24h)" value={data?.failedAttempts24h} loading={isLoading} icon={<ShieldAlert className="h-4 w-4" />} accent="linear-gradient(135deg,#e5484d,#f97362)" hint="Rejected sign-ins" testId="stat-failed-24h" />
            <StatCard label="Suspicious" value={data?.suspiciousEventsCount} loading={isLoading} icon={<AlertOctagon className="h-4 w-4" />} accent="linear-gradient(135deg,#d97706,#f5b83d)" hint="Flagged by heuristics" testId="stat-suspicious" />
            <StatCard label="Audit events" value={data?.auditEventsTotal} loading={isLoading} icon={<ScrollText className="h-4 w-4" />} accent="linear-gradient(135deg,#172C83,#315CEB)" hint="Total recorded" testId="stat-audit-total" />
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-3">
            <section className="rise relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#10235D] to-[#10235D] p-6 text-white">
              <div className="grid-lines absolute inset-0 opacity-60" />
              <div className="relative">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#9DEAF2]">Account identity</span>
                  <ShieldCheck className="h-5 w-5 text-[#12BFD0]" />
                </div>
                {isLoading ? <Skeleton className="mt-4 h-16 w-full bg-white/10" /> : (
                  <>
                    <div className="mt-4 text-lg font-bold" data-testid="text-dashboard-email">{admin?.user.email}</div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <span className="rounded-full bg-white/10 px-3 py-1 font-mono text-[11px]" data-testid="badge-role-id">role_id = {data?.roleId}</span>
                      <span className="rounded-full bg-[#12BFD0]/20 px-3 py-1 text-[11px] font-semibold text-[#9DEAF2]">{data?.roleName}</span>
                      <span className="rounded-full bg-emerald-400/15 px-3 py-1 text-[11px] font-semibold capitalize text-emerald-200" data-testid="badge-account-status">{data?.accountStatus}</span>
                    </div>
                    <div className="mt-5 border-t border-white/10 pt-4 text-[12px] text-white/60">Last login <span className="font-semibold text-white/90">{fmtDateTime(data?.lastLoginAt)}</span></div>
                  </>
                )}
              </div>
            </section>

            <Panel title="Security policy" subtitle="Enforced on every Super Admin session" className="lg:col-span-2" actions={<Link href="/settings" className="text-[12px] font-semibold text-[#315CEB]" data-testid="link-policy-settings">View settings</Link>}>
              <div className="grid grid-cols-2 gap-px bg-[#E6ECF7] md:grid-cols-5">
                {[
                  { icon: Lock, label: 'Lockout after', v: data?.securityPolicy.maxFailedAttempts, u: 'failed tries' },
                  { icon: Timer, label: 'Lockout window', v: data?.securityPolicy.lockoutDurationMinutes, u: 'minutes' },
                  { icon: Hourglass, label: 'Idle timeout', v: data?.securityPolicy.sessionIdleTimeoutMinutes, u: 'minutes' },
                  { icon: MonitorSmartphone, label: 'Session expiry', v: data?.securityPolicy.sessionAbsoluteTimeoutHours, u: 'hours' },
                  { icon: Gauge, label: 'Rate limit', v: data?.securityPolicy.rateLimitPerMinute, u: 'req / min' },
                ].map((p) => (
                  <div key={p.label} className="bg-white p-4">
                    <p.icon className="h-4 w-4 text-[#087DE5]" />
                    <div className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">{p.label}</div>
                    {isLoading ? <Skeleton className="mt-1 h-7 w-12" /> : <div className="mt-0.5 font-mono text-2xl font-semibold text-[#172B4D]">{p.v}</div>}
                    <div className="text-[11px] text-[#718096]">{p.u}</div>
                  </div>
                ))}
              </div>
            </Panel>
          </div>

          <div className="mt-5 grid gap-5 xl:grid-cols-2">
            <Panel title="Recent audit events" actions={<Link href="/audit-logs" className="inline-flex items-center text-[12px] font-semibold text-[#315CEB]" data-testid="link-all-audit">All logs<ArrowUpRight className="h-3.5 w-3.5" /></Link>}>
              {isLoading ? <TableSkeleton rows={5} cols={3} /> : !data?.recentAuditLogs.length ? <EmptyState title="No audit events yet" description="Security events will appear here as they happen." /> : (
                <ul className="divide-y divide-[#EEF2FA]">
                  {data.recentAuditLogs.map((l) => (
                    <li key={l.id} className="flex items-start gap-3 px-5 py-3.5 hover:bg-[#F8FAFE]" data-testid={`row-audit-${l.id}`}>
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${l.status === 'success' ? 'bg-emerald-500' : l.status === 'failure' ? 'bg-rose-500' : 'bg-amber-500'}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold text-[#172B4D]">{humanize(l.action)}</span>
                          <span className="shrink-0 text-[11px] text-[#718096]">{fmtRelative(l.createdAt)}</span>
                        </div>
                        <div className="truncate text-[12px] text-[#718096]">{l.description}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Recent login attempts" actions={<Link href="/audit-logs?tab=attempts" className="inline-flex items-center text-[12px] font-semibold text-[#315CEB]" data-testid="link-all-attempts">All attempts<ArrowUpRight className="h-3.5 w-3.5" /></Link>}>
              {isLoading ? <TableSkeleton rows={5} cols={4} /> : !data?.recentLoginAttempts.length ? <EmptyState title="No sign-in attempts" /> : (
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-[#F8FAFE]"><tr><th className={th}>Email</th><th className={th}>IP</th><th className={th}>Result</th><th className={th}>When</th></tr></thead>
                    <tbody className="divide-y divide-[#EEF2FA]">
                      {data.recentLoginAttempts.map((a) => (
                        <tr key={a.id} data-testid={`row-attempt-${a.id}`}>
                          <td className={td}><div className="max-w-[180px] truncate font-medium">{a.email}</div></td>
                          <td className={`${td} font-mono text-[12px]`}>{a.ipAddress}</td>
                          <td className={td}><div className="flex gap-1">{a.success ? <StatusPill tone="success">Success</StatusPill> : <StatusPill tone="failure">Failed</StatusPill>}{a.isSuspicious && <StatusPill tone="warning">Suspicious</StatusPill>}</div></td>
                          <td className={`${td} whitespace-nowrap text-[#718096]`}>{fmtRelative(a.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
