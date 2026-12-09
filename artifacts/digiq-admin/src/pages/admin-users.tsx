import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  Globe2,
  Layers,
  Loader2,
  Lock,
  Mail,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
  ErrorState,
  EmptyState,
  TableSkeleton,
  th,
  td,
  type Tone,
} from '@/components/kit';
import { useAdmin, useAdminPermission } from '@/components/app-shell';
import { RoleEditorDialog } from '@/components/role-editor-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { errorMessage, fmtDateTime, initials } from '@/lib/auth';
import {
  createAdminRole,
  createAdminUser,
  fetchAdminRbacMeta,
  fetchAdminUsersAndRoles,
  resendAdminUserInvite,
  updateAdminRole,
  updateAdminRoleStatus,
  updateAdminUser,
  updateAdminUserStatus,
  type AdminRoleRecord,
  type AdminUserRecord,
  type RoleSavePayload,
} from '@/lib/admin-rbac';

function userStatusTone(status: string): Tone {
  if (status === 'active') return 'active';
  if (status === 'invited') return 'warning';
  if (status === 'suspended') return 'failure';
  return 'expired';
}

function summarizeClinicScope(role: AdminRoleRecord): { label: string; tone: Tone } {
  const scope = role.clinicScope;
  if (!scope || scope.scopeType === 'all') {
    return { label: 'All Clinics', tone: 'info' };
  }
  if (scope.scopeType === 'pincode') {
    const count = scope.values.length;
    return {
      label: count === 1 ? `Pincode: ${scope.values[0]}` : `${count} Pincodes`,
      tone: 'navy',
    };
  }
  if (scope.scopeType === 'city') {
    const count = scope.values.length;
    return {
      label: count === 1 ? `City: ${scope.values[0]}` : `${count} Cities`,
      tone: 'navy',
    };
  }
  return {
    label: `${scope.clinicIds.length} Selected Clinic(s)`,
    tone: 'navy',
  };
}

function summarizePermissions(role: AdminRoleRecord): string {
  if (role.id === 1 || role.isSystem) return 'Full unrestricted access';
  let moduleCount = 0;
  let actionCount = 0;
  for (const actions of Object.values(role.permissions ?? {})) {
    const enabled = Object.values(actions).filter(Boolean).length;
    if (enabled > 0) {
      moduleCount += 1;
      actionCount += enabled;
    }
  }
  if (moduleCount === 0) return 'No permissions granted';
  return `${moduleCount} page(s) · ${actionCount} action(s)`;
}

export default function AdminUsersPage({ defaultTab }: { defaultTab?: 'users' | 'roles' }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const currentAdmin = useAdmin();
  const { can } = useAdminPermission();

  const canViewUsers = can('admin_users', 'view');
  const canAddUsers = can('admin_users', 'add');
  const canEditUsers = can('admin_users', 'edit');
  const canStatusUsers = can('admin_users', 'status');

  const canViewRoles = can('role_master', 'view');
  const canAddRoles = can('role_master', 'add');
  const canEditRoles = can('role_master', 'edit');
  const canStatusRoles = can('role_master', 'status');

  const resolveInitialTab = (): 'users' | 'roles' => {
    if (defaultTab === 'roles' && canViewRoles) return 'roles';
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('tab');
      if (param === 'roles' && canViewRoles) return 'roles';
    }
    if (canViewUsers) return 'users';
    return 'roles';
  };

  const [tab, setTab] = useState<'users' | 'roles'>(resolveInitialTab);
  useEffect(() => {
    if (defaultTab === 'roles' && canViewRoles) setTab('roles');
    else if (defaultTab === 'users' && canViewUsers) setTab('users');
  }, [defaultTab, canViewRoles, canViewUsers]);

  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<string>('all');

  // User dialog state
  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<AdminUserRecord | null>(null);
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userRoleId, setUserRoleId] = useState<string>('');
  const [userFormError, setUserFormError] = useState<string | null>(null);

  // Role dialog state
  const [roleDialogOpen, setRoleDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<AdminRoleRecord | null>(null);
  const [roleFormError, setRoleFormError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['admin-users-and-roles'],
    queryFn: fetchAdminUsersAndRoles,
  });

  const { data: meta } = useQuery({
    queryKey: ['admin-rbac-meta'],
    queryFn: fetchAdminRbacMeta,
  });

  const users = data?.users ?? [];
  const roles = data?.roles ?? [];

  const assignableRoles = useMemo(
    () => roles.filter((r) => r.id !== 1 && !r.isSystem && r.status === 'active'),
    [roles],
  );

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (userStatusFilter !== 'all' && u.status !== userStatusFilter) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.roleName.toLowerCase().includes(q)
      );
    });
  }, [users, userSearch, userStatusFilter]);

  const invalidateAll = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-users-and-roles'] });
  };

  // --- Mutations ---

  const createUserMut = useMutation({
    mutationFn: createAdminUser,
    onSuccess: async (res) => {
      await invalidateAll();
      setUserDialogOpen(false);
      toast({
        title: res.emailSent ? 'Admin invited' : 'Admin created (email pending)',
        description: res.message,
        variant: res.emailSent ? 'default' : 'destructive',
      });
    },
    onError: (err) => setUserFormError(errorMessage(err)),
  });

  const updateUserMut = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: { name: string; email: string; roleId: number } }) =>
      updateAdminUser(id, payload),
    onSuccess: async (res) => {
      await invalidateAll();
      setUserDialogOpen(false);
      toast({ title: 'Admin updated', description: res.message });
    },
    onError: (err) => setUserFormError(errorMessage(err)),
  });

  const statusUserMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'inactive' | 'suspended' }) =>
      updateAdminUserStatus(id, status),
    onSuccess: async (res) => {
      await invalidateAll();
      toast({ title: 'Status updated', description: res.message });
    },
    onError: (err) =>
      toast({ title: 'Status update failed', description: errorMessage(err), variant: 'destructive' }),
  });

  const resendInviteMut = useMutation({
    mutationFn: resendAdminUserInvite,
    onSuccess: async (res) => {
      await invalidateAll();
      toast({
        title: res.emailSent ? 'Invitation resent' : 'Invite email failed',
        description: res.message,
        variant: res.emailSent ? 'default' : 'destructive',
      });
    },
    onError: (err) =>
      toast({ title: 'Resend failed', description: errorMessage(err), variant: 'destructive' }),
  });

  const createRoleMut = useMutation({
    mutationFn: createAdminRole,
    onSuccess: async (res) => {
      await invalidateAll();
      setRoleDialogOpen(false);
      toast({ title: 'Role created', description: res.message });
    },
    onError: (err) => setRoleFormError(errorMessage(err)),
  });

  const updateRoleMut = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: RoleSavePayload }) =>
      updateAdminRole(id, payload),
    onSuccess: async (res) => {
      await invalidateAll();
      setRoleDialogOpen(false);
      toast({ title: 'Role updated', description: res.message });
    },
    onError: (err) => setRoleFormError(errorMessage(err)),
  });

  const statusRoleMut = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'active' | 'inactive' }) =>
      updateAdminRoleStatus(id, status),
    onSuccess: async (res) => {
      await invalidateAll();
      toast({ title: 'Role status updated', description: res.message });
    },
    onError: (err) =>
      toast({ title: 'Update failed', description: errorMessage(err), variant: 'destructive' }),
  });

  // --- Handlers ---

  const openAddUserDialog = () => {
    setEditingUser(null);
    setUserName('');
    setUserEmail('');
    setUserRoleId(assignableRoles[0] ? String(assignableRoles[0].id) : '');
    setUserFormError(null);
    setUserDialogOpen(true);
  };

  const openEditUserDialog = (u: AdminUserRecord) => {
    setEditingUser(u);
    setUserName(u.name);
    setUserEmail(u.email);
    setUserRoleId(String(u.roleId));
    setUserFormError(null);
    setUserDialogOpen(true);
  };

  const handleSaveUser = (e: FormEvent) => {
    e.preventDefault();
    setUserFormError(null);
    const name = userName.trim();
    const email = userEmail.trim();
    const roleId = Number(userRoleId);
    if (name.length < 2) {
      setUserFormError('Full name must be at least 2 characters.');
      return;
    }
    if (!email) {
      setUserFormError('Email address is required.');
      return;
    }
    if (!roleId) {
      setUserFormError('Please select a role. Create a custom role in Role Master first if none exist.');
      return;
    }

    if (editingUser) {
      updateUserMut.mutate({ id: editingUser.id, payload: { name, email, roleId } });
    } else {
      createUserMut.mutate({ name, email, roleId });
    }
  };

  const openCreateRoleDialog = () => {
    setEditingRole(null);
    setRoleFormError(null);
    setRoleDialogOpen(true);
  };

  const openEditRoleDialog = (r: AdminRoleRecord) => {
    setEditingRole(r);
    setRoleFormError(null);
    setRoleDialogOpen(true);
  };

  const handleSaveRole = (payload: RoleSavePayload) => {
    setRoleFormError(null);
    if (editingRole) {
      updateRoleMut.mutate({ id: editingRole.id, payload });
    } else {
      createRoleMut.mutate(payload);
    }
  };

  // Summary metrics
  const activeUsersCount = users.filter((u) => u.status === 'active').length;
  const invitedUsersCount = users.filter((u) => u.status === 'invited').length;
  const inactiveUsersCount = users.filter(
    (u) => u.status === 'inactive' || u.status === 'suspended',
  ).length;
  const customActiveRolesCount = roles.filter(
    (r) => r.id !== 1 && !r.isSystem && r.status === 'active',
  ).length;
  const scopedRolesCount = roles.filter(
    (r) => r.clinicScope && r.clinicScope.scopeType !== 'all',
  ).length;

  return (
    <div>
      <PageHeader
        eyebrow="Access Control"
        title={tab === 'roles' ? 'Role Master' : 'Admin Users & Role Master'}
        description={
          tab === 'roles'
            ? 'Define custom roles with granular page permissions and clinic scoping. Role ID 1 (Super Admin) is system-protected.'
            : 'Invite administrators by email with a single assigned role, manage account status, and configure custom roles.'
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              className="rounded-xl"
              data-testid="button-refresh-admin-users"
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Refresh
            </Button>
            {tab === 'users' && canAddUsers && (
              <Button
                type="button"
                size="sm"
                onClick={openAddUserDialog}
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white hover:opacity-95"
                data-testid="button-open-add-admin"
              >
                <UserPlus className="mr-1.5 h-4 w-4" />
                Add Admin User
              </Button>
            )}
            {tab === 'roles' && canAddRoles && (
              <Button
                type="button"
                size="sm"
                onClick={openCreateRoleDialog}
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white hover:opacity-95"
                data-testid="button-open-create-role"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Create Role
              </Button>
            )}
          </div>
        }
      />

      {/* Tab Switcher */}
      {canViewUsers && canViewRoles && (
        <div className="mb-5 inline-flex rounded-xl border border-[#DCE6F7] bg-white p-1 shadow-xs">
          <button
            type="button"
            onClick={() => setTab('users')}
            data-testid="tab-admin-users"
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px] font-semibold transition-colors ${
              tab === 'users'
                ? 'bg-[#172C83] text-white shadow-xs'
                : 'text-[#4A5975] hover:bg-[#F4F8FF] hover:text-[#172C83]'
            }`}
          >
            <Users className="h-4 w-4" />
            Admin Users
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                tab === 'users' ? 'bg-white/20 text-white' : 'bg-[#EEF2FA] text-[#4A5975]'
              }`}
            >
              {users.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab('roles')}
            data-testid="tab-role-master"
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-[13px] font-semibold transition-colors ${
              tab === 'roles'
                ? 'bg-[#172C83] text-white shadow-xs'
                : 'text-[#4A5975] hover:bg-[#F4F8FF] hover:text-[#172C83]'
            }`}
          >
            <Shield className="h-4 w-4" />
            Role Master
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                tab === 'roles' ? 'bg-white/20 text-white' : 'bg-[#EEF2FA] text-[#4A5975]'
              }`}
            >
              {roles.length}
            </span>
          </button>
        </div>
      )}

      {isError ? (
        <Panel>
          <ErrorState message={errorMessage(error)} onRetry={() => refetch()} />
        </Panel>
      ) : tab === 'users' ? (
        <div className="space-y-5">
          {/* KPI Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Total Admin Users" value={users.length} icon={<Users className="h-4 w-4" />} accent="linear-gradient(135deg,#172C83,#315CEB)" testId="stat-admin-users-total" />
            <StatCard label="Active Accounts" value={activeUsersCount} icon={<CheckCircle2 className="h-4 w-4" />} accent="linear-gradient(135deg,#059669,#10B981)" testId="stat-admin-users-active" />
            <StatCard label="Pending Invites" value={invitedUsersCount} icon={<Mail className="h-4 w-4" />} accent="linear-gradient(135deg,#D97706,#F59E0B)" testId="stat-admin-users-invited" />
            <StatCard label="Inactive / Suspended" value={inactiveUsersCount} icon={<Clock className="h-4 w-4" />} accent="linear-gradient(135deg,#087DE5,#12BFD0)" testId="stat-admin-users-inactive" />
          </div>

          <Panel
            title="Admin accounts"
            subtitle={`${filteredUsers.length} of ${users.length} account(s)`}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#718096]" />
                  <Input
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Search name, email, role…"
                    className="h-9 w-56 rounded-xl border-[#D8E2F2] pl-8 text-xs"
                    data-testid="input-search-admin-users"
                  />
                </div>
                <Select value={userStatusFilter} onValueChange={setUserStatusFilter}>
                  <SelectTrigger className="h-9 w-36 rounded-xl border-[#D8E2F2] text-xs">
                    <SelectValue placeholder="Status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="invited">Invited</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            }
          >
            {isLoading ? (
              <TableSkeleton rows={4} cols={6} />
            ) : filteredUsers.length === 0 ? (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="No matching admin accounts"
                description="Invite a new administrator by email or adjust your search filters."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px]">
                  <thead className="bg-[#F8FAFE]">
                    <tr>
                      <th className={th}>Admin</th>
                      <th className={th}>Assigned Role</th>
                      <th className={th}>Status</th>
                      <th className={th}>Last Login</th>
                      <th className={th}>Created</th>
                      <th className={`${th} text-right`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {filteredUsers.map((u) => {
                      const isSelf = currentAdmin?.user.id === u.id;
                      const isProtectedSuperAdmin = u.roleId === 1;
                      return (
                        <tr
                          key={u.id}
                          className="hover:bg-[#F8FAFE]"
                          data-testid={`row-user-${u.id}`}
                        >
                          <td className={td}>
                            <div className="flex items-center gap-3">
                              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#315CEB] text-xs font-bold text-white">
                                {initials(u.name)}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 font-semibold text-[#172B4D]">
                                  <span className="truncate">{u.name}</span>
                                  {isSelf && (
                                    <span className="rounded bg-[#EAF3FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#172C83]">
                                      You
                                    </span>
                                  )}
                                </div>
                                <div className="truncate text-[12px] text-[#718096]">{u.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className={td}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-[12px] text-[#718096]">
                                #{u.roleId}
                              </span>
                              <span className="font-medium text-[#172B4D]">{u.roleName}</span>
                              {isProtectedSuperAdmin && (
                                <StatusPill
                                  tone="navy"
                                  dot={false}
                                  testId={`badge-protected-${u.id}`}
                                >
                                  <Lock className="h-3 w-3" />
                                  Protected
                                </StatusPill>
                              )}
                              {u.roleStatus === 'inactive' && (
                                <StatusPill tone="warning" dot={false}>
                                  Role inactive
                                </StatusPill>
                              )}
                            </div>
                          </td>
                          <td className={td}>
                            <StatusPill tone={userStatusTone(u.status)}>{u.status}</StatusPill>
                          </td>
                          <td className={`${td} whitespace-nowrap text-[#718096]`}>
                            {fmtDateTime(u.lastLoginAt)}
                          </td>
                          <td className={`${td} whitespace-nowrap text-[#718096]`}>
                            {fmtDateTime(u.createdAt)}
                          </td>
                          <td className={`${td} text-right`}>
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {u.status === 'invited' && (canAddUsers || canEditUsers) && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={resendInviteMut.isPending}
                                  onClick={() => resendInviteMut.mutate(u.id)}
                                  className="h-8 rounded-lg px-2.5 text-xs text-[#172C83]"
                                  data-testid={`button-resend-invite-${u.id}`}
                                >
                                  <Send className="mr-1 h-3 w-3" />
                                  Resend invite
                                </Button>
                              )}

                              {canEditUsers && (!isProtectedSuperAdmin || isSelf) && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openEditUserDialog(u)}
                                  className="h-8 rounded-lg px-2.5 text-xs"
                                  data-testid={`button-edit-user-${u.id}`}
                                >
                                  <Pencil className="mr-1 h-3 w-3" />
                                  Edit
                                </Button>
                              )}

                              {canStatusUsers && !isProtectedSuperAdmin && !isSelf && (
                                <Select
                                  value={u.status}
                                  onValueChange={(val) =>
                                    statusUserMut.mutate({
                                      id: u.id,
                                      status: val as 'active' | 'inactive' | 'suspended',
                                    })
                                  }
                                  disabled={statusUserMut.isPending}
                                >
                                  <SelectTrigger
                                    className="h-8 w-28 rounded-lg border-[#D8E2F2] text-xs"
                                    data-testid={`select-user-status-${u.id}`}
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {u.status === 'invited' && (
                                      <SelectItem value="invited" disabled>
                                        Invited
                                      </SelectItem>
                                    )}
                                    <SelectItem
                                      value="active"
                                      disabled={u.status === 'invited'}
                                    >
                                      Active
                                    </SelectItem>
                                    <SelectItem value="inactive">Inactive</SelectItem>
                                    <SelectItem value="suspended">Suspended</SelectItem>
                                  </SelectContent>
                                </Select>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      ) : (
        /* Role Master Tab */
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard label="Total Roles" value={roles.length} icon={<Shield className="h-4 w-4" />} accent="linear-gradient(135deg,#172C83,#315CEB)" testId="stat-roles-total" />
            <StatCard label="Active Custom Roles" value={customActiveRolesCount} icon={<ShieldCheck className="h-4 w-4" />} accent="linear-gradient(135deg,#059669,#10B981)" testId="stat-roles-active" />
            <StatCard label="Clinic-Scoped Roles" value={scopedRolesCount} icon={<MapPin className="h-4 w-4" />} accent="linear-gradient(135deg,#087DE5,#12BFD0)" testId="stat-roles-scoped" />
          </div>

          <Panel
            title="Role Master"
            subtitle="Role ID 1 (Super Admin) is system-protected and cannot be modified or assigned to other users."
          >
            {isLoading ? (
              <TableSkeleton rows={4} cols={6} />
            ) : roles.length === 0 ? (
              <EmptyState icon={<Shield className="h-5 w-5" />} title="No roles defined" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px]">
                  <thead className="bg-[#F8FAFE]">
                    <tr>
                      <th className={th}>Role</th>
                      <th className={th}>Clinic Scope</th>
                      <th className={th}>Permissions</th>
                      <th className={th}>Users</th>
                      <th className={th}>Status</th>
                      <th className={`${th} text-right`}>Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2FA]">
                    {roles.map((r) => {
                      const isProtected = r.id === 1 || r.isSystem;
                      const scopeSummary = summarizeClinicScope(r);
                      return (
                        <tr
                          key={r.id}
                          className="hover:bg-[#F8FAFE]"
                          data-testid={`row-role-${r.id}`}
                        >
                          <td className={td}>
                            <div className="flex items-start gap-3">
                              <span
                                className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl font-mono text-[13px] font-bold ${
                                  isProtected
                                    ? 'bg-[#172C83] text-white'
                                    : 'bg-[#EEF2FA] text-[#172C83]'
                                }`}
                              >
                                {r.id}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 font-semibold text-[#172B4D]">
                                  <span>{r.roleName}</span>
                                  {isProtected && (
                                    <StatusPill tone="navy" dot={false}>
                                      <Lock className="h-3 w-3" />
                                      System Protected
                                    </StatusPill>
                                  )}
                                </div>
                                <div className="text-[12px] text-[#718096]">
                                  {r.description || 'No description'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className={td}>
                            <StatusPill tone={scopeSummary.tone} dot={false}>
                              {r.clinicScope?.scopeType === 'all' ? (
                                <Globe2 className="h-3 w-3" />
                              ) : r.clinicScope?.scopeType === 'custom' ? (
                                <Layers className="h-3 w-3" />
                              ) : (
                                <MapPin className="h-3 w-3" />
                              )}
                              {scopeSummary.label}
                            </StatusPill>
                          </td>
                          <td className={`${td} text-[12px] text-[#4A5975]`}>
                            {summarizePermissions(r)}
                          </td>
                          <td className={`${td} font-mono text-[13px] font-semibold text-[#172B4D]`}>
                            {r.userCount ?? 0}
                          </td>
                          <td className={td}>
                            <StatusPill tone={r.status === 'active' ? 'active' : 'expired'}>
                              {r.status}
                            </StatusPill>
                          </td>
                          <td className={`${td} text-right`}>
                            {isProtected ? (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-[#718096]">
                                <Lock className="h-3.5 w-3.5" />
                                Reserved
                              </span>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {canEditRoles && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => openEditRoleDialog(r)}
                                    className="h-8 rounded-lg px-2.5 text-xs"
                                    data-testid={`button-edit-role-${r.id}`}
                                  >
                                    <Pencil className="mr-1 h-3 w-3" />
                                    Edit
                                  </Button>
                                )}
                                {canStatusRoles && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={statusRoleMut.isPending}
                                    onClick={() =>
                                      statusRoleMut.mutate({
                                        id: r.id,
                                        status: r.status === 'active' ? 'inactive' : 'active',
                                      })
                                    }
                                    className="h-8 rounded-lg px-2.5 text-xs"
                                    data-testid={`button-toggle-role-status-${r.id}`}
                                  >
                                    {r.status === 'active' ? 'Deactivate' : 'Activate'}
                                  </Button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      {/* Add / Edit Admin User Dialog (Email-only, single role) */}
      <Dialog open={userDialogOpen} onOpenChange={setUserDialogOpen}>
        <DialogContent className="max-w-md rounded-2xl border-[#DCE6F7]">
          <form onSubmit={handleSaveUser}>
            <DialogHeader>
              <DialogTitle className="text-lg font-bold text-[#172B4D]">
                {editingUser ? 'Edit Admin User' : 'Invite Admin User'}
              </DialogTitle>
              <DialogDescription className="text-[13px] text-[#718096]">
                {editingUser
                  ? 'Update administrator name, email, or assigned role.'
                  : 'Enter the administrator’s name, email address, and role. They will receive an email link to set their password and activate their account.'}
              </DialogDescription>
            </DialogHeader>

            <div className="my-5 space-y-4">
              {userFormError && (
                <div
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
                  role="alert"
                  data-testid="status-user-form-error"
                >
                  {userFormError}
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="admin-user-name" className="text-[13px] font-semibold text-[#172B4D]">
                  Full name <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="admin-user-name"
                  required
                  value={userName}
                  onChange={(e) => setUserName(e.target.value)}
                  placeholder="e.g. Priya Nair"
                  className="h-10 rounded-xl border-[#D8E2F2]"
                  data-testid="input-admin-user-name"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="admin-user-email" className="text-[13px] font-semibold text-[#172B4D]">
                  Email address <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="admin-user-email"
                  type="email"
                  required
                  value={userEmail}
                  onChange={(e) => setUserEmail(e.target.value)}
                  placeholder="priya.nair@digi-q.in"
                  className="h-10 rounded-xl border-[#D8E2F2]"
                  data-testid="input-admin-user-email"
                />
              </div>

              {(!editingUser || editingUser.roleId !== 1) && (
                <div className="space-y-1.5">
                  <Label htmlFor="admin-user-role" className="text-[13px] font-semibold text-[#172B4D]">
                    Assigned role <span className="text-rose-500">*</span>
                  </Label>
                  {assignableRoles.length === 0 ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                      No active custom roles available yet. Create a role in the{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setUserDialogOpen(false);
                          setTab('roles');
                        }}
                        className="font-semibold underline"
                      >
                        Role Master
                      </button>{' '}
                      tab first.
                    </div>
                  ) : (
                    <Select
                      value={userRoleId}
                      onValueChange={setUserRoleId}
                      disabled={editingUser?.id === currentAdmin?.user.id}
                    >
                      <SelectTrigger
                        id="admin-user-role"
                        className="h-10 rounded-xl border-[#D8E2F2]"
                        data-testid="select-admin-user-role"
                      >
                        <SelectValue placeholder="Select a role" />
                      </SelectTrigger>
                      <SelectContent>
                        {assignableRoles.map((r) => (
                          <SelectItem key={r.id} value={String(r.id)}>
                            {r.roleName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  <p className="text-[11px] text-[#718096]">
                    Each admin user is assigned a single role. Super Admin (Role ID 1) cannot be assigned.
                  </p>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setUserDialogOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  createUserMut.isPending ||
                  updateUserMut.isPending ||
                  (!editingUser && assignableRoles.length === 0)
                }
                className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white hover:opacity-95"
                data-testid="button-submit-admin-user"
              >
                {(createUserMut.isPending || updateUserMut.isPending) && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {editingUser ? 'Save changes' : 'Send email invite'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create / Edit Role Dialog */}
      <RoleEditorDialog
        open={roleDialogOpen}
        onOpenChange={setRoleDialogOpen}
        role={editingRole}
        meta={meta}
        pending={createRoleMut.isPending || updateRoleMut.isPending}
        error={roleFormError}
        onSave={handleSaveRole}
      />
    </div>
  );
}
