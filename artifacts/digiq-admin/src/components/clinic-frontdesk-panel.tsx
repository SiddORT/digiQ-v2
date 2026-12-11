import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Headset,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  UserCheck,
  UserX,
} from 'lucide-react';
import { EmptyState, Panel, StatusPill } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import {
  ClinicApiError,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicMeResponse,
} from '@/lib/clinic-api';
import {
  clinicFrontDeskApi,
  type FrontDeskUser,
} from '@/lib/frontdesk-api';
import { formatDoctorName } from '@/lib/doctor-name';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';

interface ClinicFrontDeskPanelProps {
  me: ClinicMeResponse;
  doctors: ClinicDoctor[];
  branches: ClinicBranch[];
}

interface FrontDeskFormState {
  displayName: string;
  username: string;
  password: string;
  branchId: string;
  doctorIds: string[];
  status: 'active' | 'inactive';
}

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$!%*';
  const all = upper + lower + digits + symbols;
  const pick = (charset: string): string => {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    return charset[buf[0] % charset.length];
  };
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  for (let i = 0; i < 8; i++) {
    chars.push(pick(all));
  }
  const shuffleBuf = new Uint32Array(chars.length);
  window.crypto.getRandomValues(shuffleBuf);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleBuf[i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function formatDateTimeShort(iso: string | null): string {
  if (!iso) return 'Never signed in';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'Never signed in';
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ClinicFrontDeskPanel({
  me,
  doctors,
  branches,
}: ClinicFrontDeskPanelProps) {
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch' && Boolean(me.branch);
  const lockedBranchId = isBranchSession && me.branch ? me.branch.id : null;

  const [users, setUsers] = useState<FrontDeskUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loginUrl, setLoginUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? `${window.location.origin}/frontdesk-login` : '/frontdesk-login',
  );

  // Create / Edit modal state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<FrontDeskUser | null>(null);
  const [form, setForm] = useState<FrontDeskFormState>({
    displayName: '',
    username: '',
    password: '',
    branchId: lockedBranchId || 'none',
    doctorIds: [],
    status: 'active',
  });
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Reset Password dialog state
  const [resetUser, setResetUser] = useState<FrontDeskUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  // Status toggle state
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await clinicFrontDeskApi.list();
      setUsers(res.users || []);
      if (typeof window !== 'undefined') {
        const base = import.meta.env.BASE_URL.replace(/\/$/, '');
        setLoginUrl(`${window.location.origin}${base}${res.loginPath || '/frontdesk-login'}`);
      } else if (res.loginUrl) {
        setLoginUrl(res.loginUrl);
      }
    } catch (err) {
      setError(
        err instanceof ClinicApiError ? err.message : 'Unable to load Front Desk accounts.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  // Filter doctors available for selection based on selected branch
  const selectableDoctors = useMemo(() => {
    const effectiveBranchId = lockedBranchId || (form.branchId !== 'none' ? form.branchId : null);
    if (!isGroup || !effectiveBranchId) return doctors;
    return doctors.filter((doc) => {
      const mapped = (doc.branchMappings || []).some((m) => m.branchId === effectiveBranchId);
      return mapped || doc.branchId === effectiveBranchId;
    });
  }, [doctors, isGroup, lockedBranchId, form.branchId]);

  function openCreateDialog() {
    const initialBranch = lockedBranchId || 'none';
    const initialDoctors =
      isGroup && initialBranch !== 'none'
        ? doctors.filter(
            (d) =>
              d.branchId === initialBranch ||
              (d.branchMappings || []).some((m) => m.branchId === initialBranch),
          )
        : doctors;
    setEditingUser(null);
    setForm({
      displayName: '',
      username: '',
      password: '',
      branchId: initialBranch,
      doctorIds: initialDoctors.length === 1 ? [initialDoctors[0].id] : [],
      status: 'active',
    });
    setShowPassword(false);
    setFormError(null);
    setDialogOpen(true);
  }

  function openEditDialog(user: FrontDeskUser) {
    setEditingUser(user);
    setForm({
      displayName: user.displayName,
      username: user.username,
      password: '',
      branchId: lockedBranchId || user.branchId || 'none',
      doctorIds: [...user.assignedDoctorIds],
      status: user.status,
    });
    setShowPassword(false);
    setFormError(null);
    setDialogOpen(true);
  }

  function openResetDialog(user: FrontDeskUser) {
    setResetUser(user);
    setResetPassword('');
    setShowResetPassword(false);
    setResetError(null);
  }

  function handleBranchChange(nextBranchId: string) {
    setForm((prev) => {
      const nextSelectableIds = new Set(
        (isGroup && nextBranchId !== 'none'
          ? doctors.filter(
              (d) =>
                d.branchId === nextBranchId ||
                (d.branchMappings || []).some((m) => m.branchId === nextBranchId),
            )
          : doctors
        ).map((d) => d.id),
      );
      return {
        ...prev,
        branchId: nextBranchId,
        doctorIds: prev.doctorIds.filter((id) => nextSelectableIds.has(id)),
      };
    });
  }

  function toggleDoctor(doctorId: string) {
    setForm((prev) => {
      const exists = prev.doctorIds.includes(doctorId);
      return {
        ...prev,
        doctorIds: exists
          ? prev.doctorIds.filter((id) => id !== doctorId)
          : [...prev.doctorIds, doctorId],
      };
    });
  }

  async function handleCopyLoginLink() {
    try {
      await navigator.clipboard.writeText(loginUrl);
      toast({
        title: 'Front Desk login link copied',
        description: loginUrl,
      });
    } catch {
      toast({
        title: 'Copy failed',
        description: 'Copy the login link manually from the box.',
        variant: 'destructive',
      });
    }
  }

  async function handleSaveForm(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const displayName = form.displayName.trim();
    const username = form.username.trim().toLowerCase();

    if (displayName.length < 2) {
      setFormError('Display name must be at least 2 characters.');
      return;
    }
    if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username)) {
      setFormError(
        'Username must be 3–64 characters, start with a letter or number, and use only lowercase letters, numbers, dots, underscores, or hyphens.',
      );
      return;
    }
    if (form.doctorIds.length === 0) {
      setFormError('Select at least one doctor for this Front Desk login.');
      return;
    }

    if (!editingUser) {
      const rules = evaluateClinicPasswordRules(form.password);
      if (!rules.every((r) => r.met)) {
        setFormError('Please meet all password strength requirements.');
        return;
      }
    }

    setSaving(true);
    try {
      const branchPayload = lockedBranchId
        ? lockedBranchId
        : isGroup && form.branchId !== 'none'
          ? form.branchId
          : null;

      if (editingUser) {
        const res = await clinicFrontDeskApi.update(editingUser.id, {
          displayName,
          username,
          doctorIds: form.doctorIds,
          branchId: branchPayload,
          updateBranch: isGroup && !lockedBranchId,
          status: form.status,
        });
        toast({
          title: 'Front Desk account updated',
          description: res.message,
        });
      } else {
        const res = await clinicFrontDeskApi.create({
          displayName,
          username,
          password: form.password,
          doctorIds: form.doctorIds,
          branchId: branchPayload,
          status: form.status,
        });
        toast({
          title: 'Front Desk account created',
          description: res.message,
        });
      }
      setDialogOpen(false);
      await loadUsers();
    } catch (err) {
      setFormError(
        err instanceof ClinicApiError ? err.message : 'Unable to save Front Desk account.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleStatus(user: FrontDeskUser) {
    const nextStatus = user.status === 'active' ? 'inactive' : 'active';
    setTogglingUserId(user.id);
    try {
      const res = await clinicFrontDeskApi.update(user.id, { status: nextStatus });
      toast({
        title: nextStatus === 'active' ? 'Front Desk account activated' : 'Front Desk account deactivated',
        description:
          nextStatus === 'inactive' && res.revokedSessionsCount > 0
            ? `${user.displayName} was deactivated and signed out of ${res.revokedSessionsCount} active session(s).`
            : res.message,
      });
      await loadUsers();
    } catch (err) {
      toast({
        title: 'Status update failed',
        description: err instanceof ClinicApiError ? err.message : 'Could not update status.',
        variant: 'destructive',
      });
    } finally {
      setTogglingUserId(null);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    if (!resetUser) return;
    setResetError(null);
    const rules = evaluateClinicPasswordRules(resetPassword);
    if (!rules.every((r) => r.met)) {
      setResetError('Please meet all password strength requirements.');
      return;
    }
    setResetting(true);
    try {
      const res = await clinicFrontDeskApi.resetPassword(resetUser.id, resetPassword);
      toast({
        title: 'Password reset',
        description: res.message,
      });
      setResetUser(null);
      setResetPassword('');
      await loadUsers();
    } catch (err) {
      setResetError(
        err instanceof ClinicApiError ? err.message : 'Unable to reset password.',
      );
    } finally {
      setResetting(false);
    }
  }

  const activeCount = users.filter((u) => u.status === 'active').length;

  return (
    <div className="space-y-5" data-testid="panel-clinic-front-desk">
      {/* Shareable Front Desk Login Link Banner */}
      <Panel
        title="Shareable Front Desk Login Link"
        subtitle="Share this direct sign-in link with your reception or doctor-side front-desk staff."
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3.5 py-2.5">
            <Link2 className="h-4 w-4 shrink-0 text-[#315CEB]" />
            <span
              className="truncate font-mono text-xs font-semibold text-[#172B4D]"
              data-testid="text-frontdesk-login-url"
            >
              {loginUrl}
            </span>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopyLoginLink}
              className="rounded-xl border-[#D8E2F2] text-[#172C83]"
              data-testid="button-copy-frontdesk-login-link"
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" />
              Copy Link
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              asChild
              className="rounded-xl border-[#D8E2F2] text-[#172C83]"
              data-testid="link-open-frontdesk-login"
            >
              <a href={loginUrl} target="_blank" rel="noreferrer">
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                Open Login
              </a>
            </Button>
          </div>
        </div>
      </Panel>

      {/* Accounts List Panel */}
      <Panel
        title="Front Desk Accounts"
        subtitle={`${activeCount} active · ${users.length} total login${users.length === 1 ? '' : 's'} configured${isBranchSession && me.branch ? ` for ${me.branch.branchName}` : ''}`}
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={loadUsers}
              disabled={loading}
              className="rounded-xl border-[#D8E2F2]"
              data-testid="button-refresh-frontdesk"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={openCreateDialog}
              disabled={doctors.length === 0}
              className="rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-white shadow-sm hover:from-[#10235D] hover:to-[#172C83]"
              data-testid="button-create-frontdesk"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Create Front Desk Login
            </Button>
          </div>
        }
      >
        {doctors.length === 0 && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>Add at least one doctor to your clinic before creating a Front Desk account.</span>
          </div>
        )}

        {error && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12 text-sm text-[#718096]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#315CEB]" />
            Loading Front Desk accounts...
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            icon={<Headset className="h-6 w-6" />}
            title="No Front Desk accounts yet"
            description="Create username and password logins for reception or doctor-side assistants and assign them to specific doctors' live queues."
            action={
              doctors.length > 0 ? (
                <Button
                  type="button"
                  onClick={openCreateDialog}
                  className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                  data-testid="button-empty-create-frontdesk"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Create First Front Desk Login
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-3">
            {users.map((user) => (
              <div
                key={user.id}
                className="flex flex-col gap-3 rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE]/75 p-4 transition-colors hover:bg-white sm:flex-row sm:items-center sm:justify-between"
                data-testid={`card-frontdesk-user-${user.username}`}
              >
                <div className="min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-bold text-[#172B4D]">
                      {user.displayName}
                    </span>
                    <span className="rounded-lg border border-[#DCE6F7] bg-white px-2 py-0.5 font-mono text-xs font-semibold text-[#315CEB]">
                      @{user.username}
                    </span>
                    <StatusPill tone={user.status === 'active' ? 'active' : 'revoked'}>
                      {user.status === 'active' ? 'Active' : 'Inactive'}
                    </StatusPill>
                    {user.branchName && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800">
                        <Building2 className="h-3 w-3" />
                        {user.branchName}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {user.assignedDoctors.length === 0 ? (
                      <span className="text-xs italic text-amber-700">
                        No doctors assigned
                      </span>
                    ) : (
                      user.assignedDoctors.map((doc) => (
                        <span
                          key={doc.id}
                          className="inline-flex items-center gap-1 rounded-full border border-[#DCE6F7] bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-[#334155]"
                        >
                          <Stethoscope className="h-3 w-3 text-[#315CEB]" />
                          {doc.displayName}
                          {doc.status === 'inactive' && (
                            <span className="text-[10px] text-rose-600">(Inactive)</span>
                          )}
                        </span>
                      ))
                    )}
                  </div>

                  <div className="text-[11.5px] text-[#718096]">
                    Last sign-in: {formatDateTimeShort(user.lastLoginAt)}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openEditDialog(user)}
                    className="rounded-xl border-[#D8E2F2] text-xs"
                    data-testid={`button-edit-frontdesk-${user.username}`}
                  >
                    <Edit3 className="mr-1.5 h-3.5 w-3.5" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openResetDialog(user)}
                    className="rounded-xl border-[#D8E2F2] text-xs"
                    data-testid={`button-reset-pw-frontdesk-${user.username}`}
                  >
                    <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                    Reset Password
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={togglingUserId === user.id}
                    onClick={() => handleToggleStatus(user)}
                    className={`rounded-xl text-xs ${
                      user.status === 'active'
                        ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                        : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                    }`}
                    data-testid={`button-toggle-frontdesk-${user.username}`}
                  >
                    {togglingUserId === user.id ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : user.status === 'active' ? (
                      <UserX className="mr-1.5 h-3.5 w-3.5" />
                    ) : (
                      <UserCheck className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    {user.status === 'active' ? 'Deactivate' : 'Activate'}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* Create / Edit Modal */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingUser ? 'Edit Front Desk Account' : 'Create Front Desk Login'}
            </DialogTitle>
            <DialogDescription>
              {editingUser
                ? 'Update display name, username, assigned doctors, or account status.'
                : 'Set a unique username and strong password, then assign one or more doctors whose live queues this login can manage.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveForm} className="space-y-4">
            {formError && (
              <div
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                role="alert"
                data-testid="alert-frontdesk-form-error"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{formError}</span>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="fd-display-name" className="text-xs font-semibold">
                  Display Name *
                </Label>
                <Input
                  id="fd-display-name"
                  value={form.displayName}
                  onChange={(e) => setForm((p) => ({ ...p, displayName: e.target.value }))}
                  placeholder="e.g. Ground Floor Reception"
                  className="rounded-xl"
                  data-testid="input-frontdesk-display-name"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="fd-username" className="text-xs font-semibold">
                  Username *
                </Label>
                <Input
                  id="fd-username"
                  value={form.username}
                  onChange={(e) =>
                    setForm((p) => ({
                      ...p,
                      username: e.target.value.toLowerCase().replace(/\s+/g, ''),
                    }))
                  }
                  placeholder="e.g. sunrise.desk1"
                  autoComplete="off"
                  className="rounded-xl font-mono text-sm"
                  data-testid="input-frontdesk-username"
                />
                <p className="text-[11px] text-[#718096]">
                  Lowercase letters, numbers, dots, underscores, or hyphens.
                </p>
              </div>
            </div>

            {!editingUser && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="fd-password" className="text-xs font-semibold">
                    Password *
                  </Label>
                  <button
                    type="button"
                    onClick={() => {
                      const pw = generateStrongPassword();
                      setForm((p) => ({ ...p, password: pw }));
                      setShowPassword(true);
                    }}
                    className="text-xs font-semibold text-[#315CEB] hover:text-[#172C83] hover:underline"
                    data-testid="button-generate-frontdesk-password"
                  >
                    Generate strong password
                  </button>
                </div>
                <div className="relative">
                  <Input
                    id="fd-password"
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Enter a strong password"
                    autoComplete="new-password"
                    className="rounded-xl pr-10"
                    data-testid="input-frontdesk-password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <PasswordStrengthChecklist password={form.password} confirmPassword={form.password} />
              </div>
            )}

            {isGroup && !lockedBranchId && branches.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Branch Scope (Optional)</Label>
                <Select value={form.branchId} onValueChange={handleBranchChange}>
                  <SelectTrigger className="rounded-xl" data-testid="select-frontdesk-branch">
                    <SelectValue placeholder="All Clinic Branches" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">All Clinic Branches</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} {b.branchCode ? `(${b.branchCode})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">
                  Assigned Doctors * ({form.doctorIds.length} selected)
                </Label>
                {selectableDoctors.length > 1 && (
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        setForm((p) => ({ ...p, doctorIds: selectableDoctors.map((d) => d.id) }))
                      }
                      className="font-semibold text-[#315CEB] hover:underline"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => setForm((p) => ({ ...p, doctorIds: [] }))}
                      className="font-semibold text-[#718096] hover:text-[#172B4D]"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {selectableDoctors.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#DCE6F7] p-4 text-center text-xs text-[#718096]">
                  No doctors available for the selected branch.
                </div>
              ) : (
                <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-2.5">
                  {selectableDoctors.map((doc) => {
                    const checked = form.doctorIds.includes(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors ${
                          checked
                            ? 'border-[#315CEB]/45 bg-white shadow-2xs'
                            : 'border-transparent hover:bg-white/70'
                        }`}
                        data-testid={`checkbox-frontdesk-doctor-${doc.id}`}
                      >
                        <div className="flex items-center gap-2.5">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleDoctor(doc.id)}
                          />
                          <div>
                            <div className="font-semibold text-[#172B4D]">
                              {formatDoctorName(doc)}
                            </div>
                            <div className="text-[11px] text-[#718096]">{doc.specialization}</div>
                          </div>
                        </div>
                        {doc.status === 'inactive' && (
                          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                            Inactive
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3.5 py-2.5">
              <div>
                <div className="text-xs font-semibold text-[#172B4D]">Account Active</div>
                <div className="text-[11px] text-[#718096]">
                  Deactivating immediately signs out all active sessions for this login.
                </div>
              </div>
              <Switch
                checked={form.status === 'active'}
                onCheckedChange={(v) => setForm((p) => ({ ...p, status: v ? 'active' : 'inactive' }))}
                data-testid="switch-frontdesk-status"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                data-testid="button-save-frontdesk"
              >
                {saving ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Saving...
                  </>
                ) : editingUser ? (
                  'Save Changes'
                ) : (
                  'Create Account'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={Boolean(resetUser)} onOpenChange={(open) => !open && setResetUser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Front Desk Password</DialogTitle>
            <DialogDescription>
              Set a new password for{' '}
              <span className="font-semibold text-[#172B4D]">
                {resetUser?.displayName} (@{resetUser?.username})
              </span>
              . All active sessions will be signed out immediately.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleResetPassword} className="space-y-4">
            {resetError && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{resetError}</span>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="fd-reset-password" className="text-xs font-semibold">
                  New Password *
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    setResetPassword(generateStrongPassword());
                    setShowResetPassword(true);
                  }}
                  className="text-xs font-semibold text-[#315CEB] hover:underline"
                >
                  Generate strong password
                </button>
              </div>
              <div className="relative">
                <Input
                  id="fd-reset-password"
                  type={showResetPassword ? 'text' : 'password'}
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="Enter new strong password"
                  autoComplete="new-password"
                  className="rounded-xl pr-10"
                  data-testid="input-frontdesk-reset-password"
                />
                <button
                  type="button"
                  onClick={() => setShowResetPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
                >
                  {showResetPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <PasswordStrengthChecklist password={resetPassword} confirmPassword={resetPassword} />
            </div>

            <div className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11.5px] text-sky-900">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
              <span>
                Copy or note this password before saving so you can share it with the staff member.
              </span>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setResetUser(null)}
                className="rounded-xl"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={resetting}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                data-testid="button-confirm-reset-frontdesk-password"
              >
                {resetting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Resetting...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="mr-1.5 h-4 w-4" />
                    Reset Password
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
