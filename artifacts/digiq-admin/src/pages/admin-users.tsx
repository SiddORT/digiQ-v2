import { useListAdminUsers } from '@workspace/api-client-react';
import { ShieldCheck, Lock, Users } from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState, EmptyState, TableSkeleton, th, td } from '@/components/kit';
import { errorMessage, fmtDateTime, initials } from '@/lib/auth';

export default function AdminUsersPage() {
  const { data, isLoading, isError, error, refetch } = useListAdminUsers();
  return (
    <div>
      <PageHeader eyebrow="Access Control" title="Admin Users & Roles" description="Privileged accounts with access to the DigiQ control plane. Role ID 1 is reserved for the Super Admin and cannot be reassigned." />
      {isError ? <Panel><ErrorState message={errorMessage(error)} onRetry={() => refetch()} /></Panel> : (
        <div className="grid gap-5 xl:grid-cols-3">
          <Panel title="Admin accounts" subtitle={data ? `${data.users.length} account(s)` : undefined} className="xl:col-span-2">
            {isLoading ? <TableSkeleton rows={4} cols={5} /> : !data?.users.length ? <EmptyState icon={<Users className="h-5 w-5" />} title="No admin accounts" /> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px]">
                  <thead className="bg-[#F8FAFE]"><tr><th className={th}>Admin</th><th className={th}>Role</th><th className={th}>Status</th><th className={th}>Last login</th><th className={th}>Created</th></tr></thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {data.users.map((u) => (
                      <tr key={u.id} className="hover:bg-[#F8FAFE]" data-testid={`row-user-${u.id}`}>
                        <td className={td}>
                          <div className="flex items-center gap-3">
                            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#315CEB] text-xs font-bold text-white">{initials(u.name)}</span>
                            <div><div className="font-semibold">{u.name}</div><div className="text-[12px] text-[#718096]">{u.email}</div></div>
                          </div>
                        </td>
                        <td className={td}>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[12px] text-[#718096]">#{u.roleId}</span>
                            <span className="font-medium">{u.roleName}</span>
                            {u.roleId === 1 && <StatusPill tone="navy" dot={false} testId={`badge-protected-${u.id}`}><Lock className="h-3 w-3" />Protected</StatusPill>}
                          </div>
                        </td>
                        <td className={td}><StatusPill tone={u.status === 'active' ? 'active' : 'expired'}>{u.status}</StatusPill></td>
                        <td className={`${td} whitespace-nowrap text-[#718096]`}>{fmtDateTime(u.lastLoginAt)}</td>
                        <td className={`${td} whitespace-nowrap text-[#718096]`}>{fmtDateTime(u.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <Panel title="System roles">
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : !data?.roles.length ? <EmptyState title="No roles defined" /> : (
              <ul className="divide-y divide-[#EEF2FA]">
                {data.roles.map((r) => (
                  <li key={r.id} className="flex gap-3 px-5 py-4" data-testid={`row-role-${r.id}`}>
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl font-mono text-[13px] font-bold ${r.id === 1 ? 'bg-[#172C83] text-white' : 'bg-[#EEF2FA] text-[#172C83]'}`}>{r.id}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-semibold text-[#172B4D]">{r.roleName}{r.id === 1 && <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />}</div>
                      <div className="text-[12px] text-[#718096]">{r.description ?? 'No description'}</div>
                      {r.id === 1 && <div className="mt-1.5 text-[11px] font-semibold text-[#087DE5]">Reserved · system-protected</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
