import { useMemo, useState, type ReactNode } from 'react';
import {
  useListAuditLogs, getListAuditLogsQueryKey, useListLoginAttempts, getListLoginAttemptsQueryKey,
  type ListAuditLogsParams, type ListAuditLogsStatus, type ListLoginAttemptsParams, type ListLoginAttemptsSuccess,
} from '@workspace/api-client-react';
import { ScrollText, KeyRound, RotateCcw, Search } from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState, EmptyState, TableSkeleton, th, td } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { errorMessage, fmtDateTime, humanize } from '@/lib/auth';
import { cn } from '@/lib/utils';

const LIMIT = 100;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="space-y-1.5"><Label className="text-[11px] font-bold uppercase tracking-wider text-[#718096]">{label}</Label>{children}</div>;
}

function AuditTab() {
  const [f, setF] = useState({ dateFrom: '', dateTo: '', adminUser: '', action: 'all', ipAddress: '', status: 'all' as ListAuditLogsStatus });
  const params = useMemo<ListAuditLogsParams>(() => ({
    dateFrom: f.dateFrom ? new Date(f.dateFrom).toISOString() : undefined,
    dateTo: f.dateTo ? new Date(`${f.dateTo}T23:59:59`).toISOString() : undefined,
    adminUser: f.adminUser || undefined,
    action: f.action !== 'all' ? f.action : undefined,
    ipAddress: f.ipAddress || undefined,
    status: f.status,
    limit: LIMIT,
  }), [f]);
  const { data, isLoading, isError, error, refetch, isFetching } = useListAuditLogs(params, { query: { queryKey: getListAuditLogsQueryKey(params) } });
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  return (
    <>
      <Panel className="mb-4" bodyClass="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
          <Field label="From"><Input type="date" value={f.dateFrom} onChange={(e) => set('dateFrom', e.target.value)} className="rounded-xl" data-testid="input-date-from" /></Field>
          <Field label="To"><Input type="date" value={f.dateTo} onChange={(e) => set('dateTo', e.target.value)} className="rounded-xl" data-testid="input-date-to" /></Field>
          <Field label="Admin user"><Input placeholder="Name or email" value={f.adminUser} onChange={(e) => set('adminUser', e.target.value)} className="rounded-xl" data-testid="input-admin-user" /></Field>
          <Field label="Action">
            <Select value={f.action} onValueChange={(v) => set('action', v)}>
              <SelectTrigger className="rounded-xl" data-testid="select-action"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All actions</SelectItem>
                {(data?.availableActions ?? []).map((a) => <SelectItem key={a} value={a}>{humanize(a)}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="IP address"><Input placeholder="e.g. 10.0.4.12" value={f.ipAddress} onChange={(e) => set('ipAddress', e.target.value)} className="rounded-xl font-mono" data-testid="input-ip" /></Field>
          <Field label="Event status">
            <Select value={f.status} onValueChange={(v) => set('status', v)}>
              <SelectTrigger className="rounded-xl" data-testid="select-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                {['all', 'success', 'failure', 'warning'].map((s) => <SelectItem key={s} value={s} className="capitalize">{s === 'all' ? 'All statuses' : s}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <div className="mt-4 flex items-center justify-between">
          <span className="text-[12px] text-[#718096]" data-testid="text-audit-total">{data ? <><span className="font-mono font-semibold text-[#172B4D]">{data.total}</span> matching events{isFetching && ' · refreshing'}</> : ' '}</span>
          <Button variant="ghost" size="sm" onClick={() => setF({ dateFrom: '', dateTo: '', adminUser: '', action: 'all', ipAddress: '', status: 'all' })} data-testid="button-reset-filters"><RotateCcw className="mr-1.5 h-3.5 w-3.5" />Reset</Button>
        </div>
      </Panel>
      <Panel>
        {isLoading ? <TableSkeleton rows={8} cols={6} /> : isError ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : !data?.items.length ? (
          <EmptyState icon={<Search className="h-5 w-5" />} title="No events match these filters" description="Widen the date range or clear a filter." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px]">
              <thead className="bg-[#F8FAFE]"><tr><th className={th}>Timestamp</th><th className={th}>Action</th><th className={th}>Admin</th><th className={th}>Description</th><th className={th}>IP address</th><th className={th}>Status</th></tr></thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {data.items.map((l) => (
                  <tr key={l.id} className="hover:bg-[#F8FAFE]" data-testid={`row-audit-${l.id}`}>
                    <td className={`${td} whitespace-nowrap font-mono text-[12px] text-[#718096]`}>{fmtDateTime(l.createdAt)}</td>
                    <td className={td}><span className="rounded-md bg-[#EEF2FA] px-2 py-1 font-mono text-[11px] font-medium text-[#172C83]">{l.action}</span></td>
                    <td className={td}><div className="font-medium">{l.adminName ?? 'System'}</div><div className="text-[12px] text-[#718096]">{l.adminEmail ?? '—'}</div></td>
                    <td className={td}><div className="max-w-[340px] text-[#4A5568]" title={l.userAgent ?? undefined}>{l.description}</div></td>
                    <td className={`${td} font-mono text-[12px]`}>{l.ipAddress ?? '—'}</td>
                    <td className={td}><StatusPill tone={l.status}>{l.status}</StatusPill></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

function AttemptsTab() {
  const [email, setEmail] = useState('');
  const [ip, setIp] = useState('');
  const [success, setSuccess] = useState<ListLoginAttemptsSuccess>('all');
  const params = useMemo<ListLoginAttemptsParams>(() => ({ email: email || undefined, ipAddress: ip || undefined, success, limit: LIMIT }), [email, ip, success]);
  const { data, isLoading, isError, error, refetch } = useListLoginAttempts(params, { query: { queryKey: getListLoginAttemptsQueryKey(params) } });

  return (
    <>
      <Panel className="mb-4" bodyClass="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Email"><Input placeholder="Search email" value={email} onChange={(e) => setEmail(e.target.value)} className="rounded-xl" data-testid="input-attempt-email" /></Field>
          <Field label="IP address"><Input placeholder="e.g. 10.0.4.12" value={ip} onChange={(e) => setIp(e.target.value)} className="rounded-xl font-mono" data-testid="input-attempt-ip" /></Field>
          <Field label="Result">
            <Select value={success} onValueChange={(v) => setSuccess(v as ListLoginAttemptsSuccess)}>
              <SelectTrigger className="rounded-xl" data-testid="select-attempt-result"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All results</SelectItem><SelectItem value="true">Success</SelectItem><SelectItem value="false">Failure</SelectItem></SelectContent>
            </Select>
          </Field>
        </div>
        {data && (
          <div className="mt-4 flex flex-wrap gap-4 text-[12px] text-[#718096]" data-testid="text-attempt-summary">
            <span><span className="font-mono font-semibold text-[#172B4D]">{data.total}</span> attempts</span>
            <span><span className="font-mono font-semibold text-rose-600">{data.failedCount}</span> failed</span>
            <span><span className="font-mono font-semibold text-amber-600">{data.suspiciousCount}</span> suspicious</span>
          </div>
        )}
      </Panel>
      <Panel>
        {isLoading ? <TableSkeleton rows={8} cols={6} /> : isError ? <ErrorState message={errorMessage(error)} onRetry={() => refetch()} /> : !data?.items.length ? (
          <EmptyState icon={<KeyRound className="h-5 w-5" />} title="No login attempts found" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px]">
              <thead className="bg-[#F8FAFE]"><tr><th className={th}>Timestamp</th><th className={th}>Email</th><th className={th}>IP address</th><th className={th}>Browser / OS</th><th className={th}>Result</th><th className={th}>Failure reason</th></tr></thead>
              <tbody className="divide-y divide-[#EEF2FA]">
                {data.items.map((a) => (
                  <tr key={a.id} className={cn('hover:bg-[#F8FAFE]', a.isSuspicious && 'bg-amber-50/40')} data-testid={`row-attempt-${a.id}`}>
                    <td className={`${td} whitespace-nowrap font-mono text-[12px] text-[#718096]`}>{fmtDateTime(a.createdAt)}</td>
                    <td className={`${td} font-medium`}>{a.email}</td>
                    <td className={`${td} font-mono text-[12px]`}>{a.ipAddress}</td>
                    <td className={td}>{a.browser ?? 'Unknown'}<span className="text-[#718096]"> · {a.operatingSystem ?? 'Unknown'}</span></td>
                    <td className={td}><div className="flex gap-1">{a.success ? <StatusPill tone="success">Success</StatusPill> : <StatusPill tone="failure">Failed</StatusPill>}{a.isSuspicious && <StatusPill tone="warning">Suspicious</StatusPill>}</div></td>
                    <td className={`${td} text-[#4A5568]`}>{a.failureReason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

export default function AuditLogsPage() {
  const initial = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'attempts' ? 'attempts' : 'audit';
  const [tab, setTab] = useState<'audit' | 'attempts'>(initial);
  return (
    <div>
      <PageHeader eyebrow="Compliance" title="Audit Logs & Login Attempts" description="An immutable trail of every privileged action and every attempt to authenticate." />
      <div className="mb-4 inline-flex rounded-xl border border-[#DCE4F5] bg-white p-1">
        {([['audit', 'Audit events', ScrollText], ['attempts', 'Login attempts', KeyRound]] as const).map(([k, label, Icon]) => (
          <button key={k} onClick={() => setTab(k)} data-testid={`tab-${k}`}
            className={cn('inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-semibold transition-colors', tab === k ? 'bg-[#172C83] text-white' : 'text-[#718096] hover:text-[#172B4D]')}>
            <Icon className="h-4 w-4" />{label}
          </button>
        ))}
      </div>
      {tab === 'audit' ? <AuditTab /> : <AttemptsTab />}
    </div>
  );
}
