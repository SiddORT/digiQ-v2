import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useRoute } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Check,
  Globe2,
  Layers,
  Loader2,
  Lock,
  MapPin,
  Plus,
  Search,
  Shield,
  ShieldOff,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState, PageHeader, Panel } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { errorMessage } from '@/lib/auth';
import {
  createAdminRole,
  fetchAdminRbacMeta,
  fetchAdminRoles,
  updateAdminRole,
  type AdminActionKey,
  type AdminClinicScope,
  type AdminModuleMeta,
  type AdminPermissionMatrix,
  type ClinicScopeType,
  type RoleSavePayload,
} from '@/lib/admin-rbac';

const ACTION_COLUMNS: Array<{ key: AdminActionKey; label: string }> = [
  { key: 'view', label: 'View' },
  { key: 'add', label: 'Add' },
  { key: 'edit', label: 'Edit' },
  { key: 'status', label: 'Status' },
  { key: 'download', label: 'Download' },
];

const GROUP_LABELS: Record<string, string> = {
  operations: 'Operations',
  communications: 'Communications',
  governance: 'Security & Governance',
};

function buildInitialPermissions(
  modules: AdminModuleMeta[],
  existing?: AdminPermissionMatrix,
): AdminPermissionMatrix {
  const out: AdminPermissionMatrix = {};
  for (const mod of modules) {
    const src = existing?.[mod.key];
    out[mod.key] = {
      view: Boolean(src?.view),
      add: Boolean(src?.add),
      edit: Boolean(src?.edit),
      status: Boolean(src?.status),
      download: Boolean(src?.download),
    };
  }
  return out;
}

export default function RoleEditorPage() {
  const [, setLocation] = useLocation();
  const [isEditRoute, editParams] = useRoute('/role-master/:roleId/edit');
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();

  const isEditMode = Boolean(isEditRoute);
  const parsedRoleId = isEditMode ? Number(editParams?.roleId) : null;
  const hasValidRoleId =
    !isEditMode || (Number.isInteger(parsedRoleId) && (parsedRoleId as number) > 0);

  const canPerformAction = isEditMode
    ? can('role_master', 'edit')
    : can('role_master', 'add');

  const metaQuery = useQuery({
    queryKey: ['admin-rbac-meta'],
    queryFn: fetchAdminRbacMeta,
    enabled: canPerformAction && hasValidRoleId,
  });

  const rolesQuery = useQuery({
    queryKey: ['admin-roles'],
    queryFn: fetchAdminRoles,
    enabled: isEditMode && canPerformAction && hasValidRoleId,
  });

  const existingRole = useMemo(() => {
    if (!isEditMode || !hasValidRoleId) return null;
    return rolesQuery.data?.roles.find((r) => r.id === parsedRoleId) ?? null;
  }, [isEditMode, hasValidRoleId, parsedRoleId, rolesQuery.data?.roles]);

  const meta = metaQuery.data;
  const modules = meta?.modules ?? [];

  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive'>('active');
  const [scopeType, setScopeType] = useState<ClinicScopeType>('all');
  const [scopeValues, setScopeValues] = useState<string[]>([]);
  const [customValueInput, setCustomValueInput] = useState('');
  const [selectedClinicIds, setSelectedClinicIds] = useState<string[]>([]);
  const [clinicSearch, setClinicSearch] = useState('');
  const [permissions, setPermissions] = useState<AdminPermissionMatrix>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const initializedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!meta) return;
    if (isEditMode && !existingRole) return;

    const targetKey = isEditMode ? `edit-${existingRole!.id}` : 'create';
    if (initializedKeyRef.current === targetKey) return;
    initializedKeyRef.current = targetKey;

    setLocalError(null);
    setServerError(null);
    setCustomValueInput('');
    setClinicSearch('');

    if (isEditMode && existingRole) {
      setRoleName(existingRole.roleName);
      setDescription(existingRole.description ?? '');
      setStatus(existingRole.status === 'inactive' ? 'inactive' : 'active');
      setScopeType(existingRole.clinicScope?.scopeType ?? 'all');
      setScopeValues(existingRole.clinicScope?.values ?? []);
      setSelectedClinicIds(existingRole.clinicScope?.clinicIds ?? []);
      setPermissions(buildInitialPermissions(meta.modules, existingRole.permissions));
    } else {
      setRoleName('');
      setDescription('');
      setStatus('active');
      setScopeType('all');
      setScopeValues([]);
      setSelectedClinicIds([]);
      setPermissions(buildInitialPermissions(meta.modules));
    }
  }, [meta, isEditMode, existingRole]);

  const invalidateAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['admin-users-and-roles'] }),
      qc.invalidateQueries({ queryKey: ['admin-roles'] }),
    ]);
  };

  const createRoleMut = useMutation({
    mutationFn: createAdminRole,
    onSuccess: async (res) => {
      await invalidateAll();
      toast({ title: 'Role created', description: res.message });
      setLocation('/role-master');
    },
    onError: (err) => setServerError(errorMessage(err)),
  });

  const updateRoleMut = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: RoleSavePayload }) =>
      updateAdminRole(id, payload),
    onSuccess: async (res) => {
      await invalidateAll();
      toast({ title: 'Role updated', description: res.message });
      setLocation('/role-master');
    },
    onError: (err) => setServerError(errorMessage(err)),
  });

  const groupedModules = useMemo(() => {
    const groups: Array<{ id: string; label: string; items: AdminModuleMeta[] }> = [];
    for (const id of ['operations', 'communications', 'governance']) {
      const items = modules.filter((m) => m.group === id);
      if (items.length > 0) {
        groups.push({ id, label: GROUP_LABELS[id] ?? id, items });
      }
    }
    return groups;
  }, [modules]);

  const filteredClinics = useMemo(() => {
    const list = meta?.clinics ?? [];
    const q = clinicSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.clinicName.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.pincode.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q),
    );
  }, [meta?.clinics, clinicSearch]);

  const togglePermission = (mod: AdminModuleMeta, action: AdminActionKey, checked: boolean) => {
    setPermissions((prev) => {
      const current = prev[mod.key] ?? {
        view: false,
        add: false,
        edit: false,
        status: false,
        download: false,
      };
      const next = { ...current, [action]: checked };
      if (action === 'view' && !checked) {
        next.add = false;
        next.edit = false;
        next.status = false;
        next.download = false;
      } else if (action !== 'view' && checked) {
        next.view = true;
      }
      return { ...prev, [mod.key]: next };
    });
  };

  const setAllPermissions = (enabled: boolean) => {
    const next: AdminPermissionMatrix = {};
    for (const mod of modules) {
      const applicable = new Set(mod.actions);
      next[mod.key] = {
        view: enabled && applicable.has('view'),
        add: enabled && applicable.has('add'),
        edit: enabled && applicable.has('edit'),
        status: enabled && applicable.has('status'),
        download: enabled && applicable.has('download'),
      };
    }
    setPermissions(next);
  };

  const toggleScopeValue = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    setScopeValues((prev) =>
      prev.some((v) => v.toLowerCase() === clean.toLowerCase())
        ? prev.filter((v) => v.toLowerCase() !== clean.toLowerCase())
        : [...prev, clean],
    );
  };

  const addCustomScopeValue = () => {
    const clean = customValueInput.trim();
    if (!clean) return;
    if (!scopeValues.some((v) => v.toLowerCase() === clean.toLowerCase())) {
      setScopeValues((prev) => [...prev, clean]);
    }
    setCustomValueInput('');
  };

  const toggleClinicId = (clinicId: string) => {
    setSelectedClinicIds((prev) =>
      prev.includes(clinicId) ? prev.filter((id) => id !== clinicId) : [...prev, clinicId],
    );
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setServerError(null);

    const trimmedName = roleName.trim();
    if (trimmedName.length < 2) {
      setLocalError('Role name must be at least 2 characters.');
      return;
    }
    if ((scopeType === 'pincode' || scopeType === 'city') && scopeValues.length === 0) {
      setLocalError(
        `Please select or enter at least one ${scopeType === 'pincode' ? 'pincode' : 'city'}.`,
      );
      return;
    }
    if (scopeType === 'custom' && selectedClinicIds.length === 0) {
      setLocalError('Please select at least one clinic or clinic group.');
      return;
    }

    const clinicScope: AdminClinicScope = {
      scopeType,
      values: scopeType === 'pincode' || scopeType === 'city' ? scopeValues : [],
      clinicIds: scopeType === 'custom' ? selectedClinicIds : [],
    };

    const payload: RoleSavePayload = {
      roleName: trimmedName,
      description: description.trim() || null,
      status,
      clinicScope,
      permissions,
    };

    if (isEditMode && existingRole) {
      updateRoleMut.mutate({ id: existingRole.id, payload });
    } else {
      createRoleMut.mutate(payload);
    }
  };

  const backButton = (
    <div className="mb-4">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setLocation('/role-master')}
        className="h-8 rounded-lg text-xs"
        data-testid="button-back-role-master"
      >
        <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
        Back to Role Master
      </Button>
    </div>
  );

  // Permission guard for add/edit
  if (!canPerformAction) {
    return (
      <div>
        {backButton}
        <Panel>
          <EmptyState
            icon={<ShieldOff className="h-5 w-5 text-rose-600" />}
            title="Permission required"
            description={
              isEditMode
                ? 'Your role does not have permission to edit roles in Role Master.'
                : 'Your role does not have permission to create new roles in Role Master.'
            }
          />
        </Panel>
      </div>
    );
  }

  // Loading state
  if (metaQuery.isLoading || (isEditMode && rolesQuery.isLoading)) {
    return (
      <div>
        {backButton}
        <div className="space-y-4" data-testid="role-editor-loading">
          <Skeleton className="h-10 w-64 rounded-xl" />
          <Panel>
            <div className="space-y-4 p-5">
              <div className="grid gap-4 sm:grid-cols-3">
                <Skeleton className="h-10 sm:col-span-2 rounded-xl" />
                <Skeleton className="h-10 rounded-xl" />
              </div>
              <Skeleton className="h-20 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-2xl" />
              <Skeleton className="h-64 w-full rounded-2xl" />
            </div>
          </Panel>
        </div>
      </div>
    );
  }

  // Error state
  if (metaQuery.isError || (isEditMode && rolesQuery.isError)) {
    const err = metaQuery.error || rolesQuery.error;
    return (
      <div>
        {backButton}
        <Panel>
          <ErrorState
            message={errorMessage(err, 'Failed to load role configuration.')}
            onRetry={() => {
              metaQuery.refetch();
              if (isEditMode) rolesQuery.refetch();
            }}
          />
        </Panel>
      </div>
    );
  }

  // Not found state in edit mode
  if (isEditMode && (!hasValidRoleId || !existingRole)) {
    return (
      <div>
        {backButton}
        <Panel>
          <EmptyState
            icon={<Shield className="h-5 w-5" />}
            title="Role not found"
            description="The role you are trying to edit does not exist or could not be found."
          />
        </Panel>
      </div>
    );
  }

  // Protected system role guard
  if (isEditMode && existingRole && (existingRole.id === 1 || existingRole.isSystem)) {
    return (
      <div>
        {backButton}
        <Panel>
          <EmptyState
            icon={<Lock className="h-5 w-5 text-[#172C83]" />}
            title="System-protected role"
            description="Role ID 1 (Super Admin) is system-protected and cannot be modified."
          />
        </Panel>
      </div>
    );
  }

  const availableSuggestions =
    scopeType === 'pincode' ? meta?.pincodes ?? [] : scopeType === 'city' ? meta?.cities ?? [] : [];
  const pending = createRoleMut.isPending || updateRoleMut.isPending;

  return (
    <div>
      {backButton}

      <PageHeader
        eyebrow="Access Control · Role Master"
        title={isEditMode ? `Edit Role — ${existingRole?.roleName}` : 'Create Custom Role'}
        description="Configure clinic scope and granular page permissions. Role ID 1 (Super Admin) remains system-protected."
      />

      <form onSubmit={handleSubmit} className="space-y-6">
        {(localError || serverError) && (
          <div
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            role="alert"
            data-testid="status-role-form-error"
          >
            {localError || serverError}
          </div>
        )}

        {/* Basic Details */}
        <Panel
          title="Role Details"
          subtitle="Name, active status, and a short summary of responsibilities for this role"
          bodyClass="p-5"
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="role-name" className="text-[13px] font-semibold text-[#172B4D]">
                Role name <span className="text-rose-500">*</span>
              </Label>
              <Input
                id="role-name"
                required
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder="e.g. Clinic Manager, Regional Support"
                className="h-10 rounded-xl border-[#D8E2F2]"
                data-testid="input-role-name"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="role-status" className="text-[13px] font-semibold text-[#172B4D]">
                Status
              </Label>
              <Select
                value={status}
                onValueChange={(v) => setStatus(v as 'active' | 'inactive')}
              >
                <SelectTrigger
                  id="role-status"
                  className="h-10 rounded-xl border-[#D8E2F2]"
                  data-testid="select-role-status"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="role-desc" className="text-[13px] font-semibold text-[#172B4D]">
                Description
              </Label>
              <Textarea
                id="role-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Briefly describe what administrators with this role manage."
                className="rounded-xl border-[#D8E2F2]"
                data-testid="input-role-description"
              />
            </div>
          </div>
        </Panel>

        {/* Clinic Scope Section */}
        <Panel
          title="Clinic Scope"
          subtitle="Restrict which clinics, doctors, and support tickets users with this role can view or manage"
          bodyClass="p-5"
        >
          <div className="grid gap-2.5 sm:grid-cols-4">
            {(
              [
                { value: 'all', label: 'All Clinics', icon: Globe2, hint: 'Full visibility' },
                { value: 'pincode', label: 'By Pincode', icon: MapPin, hint: 'Match pincodes' },
                { value: 'city', label: 'By City', icon: Building2, hint: 'Match cities' },
                { value: 'custom', label: 'Custom Selection', icon: Layers, hint: 'Pick clinics/groups' },
              ] as const
            ).map((opt) => {
              const active = scopeType === opt.value;
              const Icon = opt.icon;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setScopeType(opt.value);
                    if (opt.value !== scopeType) {
                      setScopeValues([]);
                    }
                  }}
                  data-testid={`button-scope-${opt.value}`}
                  className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition-all ${
                    active
                      ? 'border-[#315CEB] bg-[#F8FAFE] shadow-sm ring-1 ring-[#315CEB]/30'
                      : 'border-[#DCE6F7] bg-white hover:bg-[#F8FAFE]'
                  }`}
                >
                  <Icon
                    className={`mb-1.5 h-4 w-4 ${active ? 'text-[#315CEB]' : 'text-[#718096]'}`}
                  />
                  <span className="text-[13px] font-semibold text-[#172B4D]">{opt.label}</span>
                  <span className="text-[11px] text-[#718096]">{opt.hint}</span>
                </button>
              );
            })}
          </div>

          {(scopeType === 'pincode' || scopeType === 'city') && (
            <div className="mt-4 space-y-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-4">
              <div className="flex gap-2">
                <Input
                  value={customValueInput}
                  onChange={(e) => setCustomValueInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomScopeValue();
                    }
                  }}
                  placeholder={
                    scopeType === 'pincode'
                      ? 'Type a pincode (e.g. 560038) and click Add'
                      : 'Type a city name (e.g. Bengaluru) and click Add'
                  }
                  className="h-9 rounded-lg border-[#D8E2F2] bg-white text-sm"
                  data-testid="input-scope-value"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={addCustomScopeValue}
                  className="h-9 rounded-lg bg-white"
                  data-testid="button-add-scope-value"
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add
                </Button>
              </div>

              {scopeValues.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {scopeValues.map((val) => (
                    <span
                      key={val}
                      className="inline-flex items-center gap-1 rounded-full border border-[#C8DDF8] bg-[#EAF3FF] px-2.5 py-1 text-[12px] font-semibold text-[#172C83]"
                    >
                      {val}
                      <button
                        type="button"
                        onClick={() => toggleScopeValue(val)}
                        aria-label={`Remove ${val}`}
                        className="rounded-full p-0.5 hover:bg-white/70"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {availableSuggestions.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">
                    Available from registered clinics
                  </div>
                  <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                    {availableSuggestions.map((val) => {
                      const selected = scopeValues.some(
                        (v) => v.toLowerCase() === val.toLowerCase(),
                      );
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => toggleScopeValue(val)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                            selected
                              ? 'border-[#315CEB] bg-[#315CEB] text-white'
                              : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#EEF4FC]'
                          }`}
                        >
                          {selected && <Check className="h-3 w-3" />}
                          {val}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {scopeType === 'custom' && (
            <div className="mt-4 space-y-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/70 p-4">
              <div className="rounded-lg border border-[#C8DDF8] bg-[#F0F6FF] px-3 py-2 text-[12px] text-[#172C83]">
                <strong>Whole-group rule:</strong> Group clinics are always assigned as a complete group (all branches included) rather than split by branch.
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                <Input
                  value={clinicSearch}
                  onChange={(e) => setClinicSearch(e.target.value)}
                  placeholder="Search clinics or groups by name, city, or pincode…"
                  className="h-9 rounded-lg border-[#D8E2F2] bg-white pl-9 text-sm"
                  data-testid="input-search-scope-clinics"
                />
              </div>
              <div className="max-h-72 divide-y divide-[#EEF2FA] overflow-y-auto rounded-xl border border-[#E6ECF7] bg-white">
                {filteredClinics.length === 0 ? (
                  <div className="p-4 text-center text-xs text-[#718096]">
                    No matching clinics found.
                  </div>
                ) : (
                  filteredClinics.map((clinic) => {
                    const checked = selectedClinicIds.includes(clinic.id);
                    return (
                      <label
                        key={clinic.id}
                        className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[#F8FAFE]"
                        data-testid={`scope-clinic-row-${clinic.id}`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleClinicId(clinic.id)}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[13px] font-semibold text-[#172B4D]">
                              {clinic.clinicName}
                            </div>
                            <div className="truncate text-[11px] text-[#718096]">
                              {[clinic.city, clinic.state, clinic.pincode]
                                .filter(Boolean)
                                .join(' · ') || clinic.slug}
                            </div>
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                            clinic.clinicType === 'group'
                              ? 'bg-[#EAF3FF] text-[#172C83]'
                              : 'bg-[#F1F5F9] text-[#475569]'
                          }`}
                        >
                          {clinic.clinicType === 'group'
                            ? `Group${clinic.branchCount > 0 ? ` · ${clinic.branchCount} branches` : ' (all branches)'}`
                            : 'Individual'}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
              <div className="text-[12px] font-medium text-[#4A5975]">
                {selectedClinicIds.length} clinic(s) / group(s) selected
              </div>
            </div>
          )}
        </Panel>

        {/* Permission Matrix Section */}
        <Panel
          title="Page & Action Permissions"
          subtitle="Select which admin pages and actions this role can access. Enabling Add, Edit, Status, or Download automatically enables View."
          actions={
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setAllPermissions(true)}
                className="h-8 rounded-lg text-xs"
                data-testid="button-perms-select-all"
              >
                Select all
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setAllPermissions(false)}
                className="h-8 rounded-lg text-xs"
                data-testid="button-perms-clear-all"
              >
                Clear all
              </Button>
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[600px] text-left">
              <thead className="bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#718096]">
                <tr>
                  <th className="px-5 py-3">Module / Page</th>
                  {ACTION_COLUMNS.map((col) => (
                    <th key={col.key} className="px-3 py-3 text-center">
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2FA] text-[13px]">
                {groupedModules.map((grp) => (
                  <Fragment key={grp.id}>
                    <tr className="bg-[#F4F8FF]/70">
                      <td
                        colSpan={6}
                        className="px-5 py-2 text-[10px] font-bold uppercase tracking-[0.14em] text-[#455E87]"
                      >
                        {grp.label}
                      </td>
                    </tr>
                    {grp.items.map((mod) => {
                      const applicable = new Set(mod.actions);
                      const modPerms = permissions[mod.key];
                      return (
                        <tr
                          key={mod.key}
                          className="hover:bg-[#F8FAFE]"
                          data-testid={`perm-row-${mod.key}`}
                        >
                          <td className="px-5 py-2.5 font-medium text-[#172B4D]">
                            {mod.label}
                          </td>
                          {ACTION_COLUMNS.map((col) => {
                            const supported = applicable.has(col.key);
                            return (
                              <td key={col.key} className="px-3 py-2.5 text-center">
                                {supported ? (
                                  <div className="inline-flex justify-center">
                                    <Checkbox
                                      checked={Boolean(modPerms?.[col.key])}
                                      onCheckedChange={(v) =>
                                        togglePermission(mod, col.key, v === true)
                                      }
                                      data-testid={`perm-${mod.key}-${col.key}`}
                                    />
                                  </div>
                                ) : (
                                  <span className="text-xs text-[#CBD5E1]">—</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        {/* Bottom Action Bar */}
        <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2.5 rounded-2xl border border-[#DCE6F7] bg-white/95 px-5 py-3.5 shadow-sm backdrop-blur-md">
          <Button
            type="button"
            variant="outline"
            onClick={() => setLocation('/role-master')}
            disabled={pending}
            className="rounded-xl"
            data-testid="button-cancel-role"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={pending}
            className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-white hover:opacity-95"
            data-testid="button-save-role"
          >
            {pending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {isEditMode ? 'Save role changes' : 'Create role'}
          </Button>
        </div>
      </form>
    </div>
  );
}
