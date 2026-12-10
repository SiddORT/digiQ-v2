import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award,
  Search,
  RotateCw,
  Plus,
  Pencil,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  X,
  ChevronLeft,
  ChevronRight,
  Stethoscope,
  Sparkles,
  Loader2,
} from 'lucide-react';
import {
  PageHeader,
  Panel,
  StatCard,
  StatusPill,
  ErrorState,
  EmptyState,
  TableSkeleton,
  type Tone,
} from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import {
  adminFetchJson,
  errorMessage,
  fmtDateTime,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';

import { useAdminPermission } from '@/components/app-shell';

export type SpecializationStatus = 'active' | 'inactive';

export interface SpecializationItem {
  id: string;
  name: string;
  description: string | null;
  status: SpecializationStatus;
  doctorCount: number;
  createdAt: string;
  updatedAt: string;
}

interface SpecializationListResponse {
  items: SpecializationItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    active: number;
    inactive: number;
  };
}

interface SeedSpecializationsResponse {
  inserted: number;
  skipped: number;
  total: number;
  message: string;
}

const API_BASE = `${import.meta.env.BASE_URL}api/specializations`;

async function seedDefaultSpecializations(): Promise<SeedSpecializationsResponse> {
  return adminFetchJson<SeedSpecializationsResponse>(
    `${API_BASE}/seed`,
    { method: 'POST' },
    'Failed to seed default specializations.',
  );
}

async function fetchSpecializations(params: {
  status: string;
  search: string;
  page: number;
  pageSize: number;
}): Promise<SpecializationListResponse> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  if (params.search.trim()) qs.set('search', params.search.trim());

  return adminFetchJson<SpecializationListResponse>(
    `${API_BASE}?${qs.toString()}`,
    {},
    'Failed to load specializations.',
  );
}

async function saveSpecialization(
  id: string | null,
  payload: { name: string; description: string; status: SpecializationStatus },
): Promise<{ specialization: SpecializationItem; message: string }> {
  const url = id ? `${API_BASE}/${id}` : API_BASE;
  return adminFetchJson<{ specialization: SpecializationItem; message: string }>(
    url,
    {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({
        name: payload.name.trim(),
        description: payload.description.trim() || null,
        status: payload.status,
      }),
    },
    'Failed to save specialization.',
  );
}

async function patchSpecializationStatus(
  id: string,
  status: SpecializationStatus,
): Promise<{ specialization: SpecializationItem; message: string }> {
  return adminFetchJson<{ specialization: SpecializationItem; message: string }>(
    `${API_BASE}/${id}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    },
    'Failed to update specialization status.',
  );
}

function statusTone(status: SpecializationStatus): Tone {
  return status === 'active' ? 'active' : 'expired';
}

export default function SpecializationsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canAddSpec = can('specializations', 'add');
  const canEditSpec = can('specializations', 'edit');
  const canStatusSpec = can('specializations', 'status');

  const [statusFilter, setStatusFilter] = useState<'all' | SpecializationStatus>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SpecializationItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formStatus, setFormStatus] = useState<SpecializationStatus>('active');
  const [formError, setFormError] = useState<string | null>(null);

  const queryParams = { status: statusFilter, search, page, pageSize };

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['superadmin-specializations', queryParams],
    queryFn: () => fetchSpecializations(queryParams),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      saveSpecialization(editing ? editing.id : null, {
        name: formName,
        description: formDescription,
        status: formStatus,
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-specializations'] });
      qc.invalidateQueries({ queryKey: ['superadmin-specializations-options'] });
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      setModalOpen(false);
      setEditing(null);
      setFormError(null);
      toast({
        title: editing ? 'Specialization updated' : 'Specialization added',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      setFormError(errorMessage(e, 'Failed to save specialization.'));
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, nextStatus }: { id: string; nextStatus: SpecializationStatus }) =>
      patchSpecializationStatus(id, nextStatus),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-specializations'] });
      qc.invalidateQueries({ queryKey: ['superadmin-specializations-options'] });
      toast({
        title: 'Status updated',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not update status',
        description: errorMessage(e, 'Failed to update specialization status.'),
        variant: 'destructive',
      });
    },
  });

  const seedMutation = useMutation({
    mutationFn: () => seedDefaultSpecializations(),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-specializations'] });
      qc.invalidateQueries({ queryKey: ['superadmin-specializations-options'] });
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      toast({
        title:
          res.inserted > 0
            ? 'Default specializations seeded'
            : 'Specializations already up to date',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not seed specializations',
        description: errorMessage(e, 'Failed to seed default specializations.'),
        variant: 'destructive',
      });
    },
  });

  const openCreateModal = () => {
    setEditing(null);
    setFormName('');
    setFormDescription('');
    setFormStatus('active');
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (spec: SpecializationItem) => {
    setEditing(spec);
    setFormName(spec.name);
    setFormDescription(spec.description ?? '');
    setFormStatus(spec.status);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (formName.trim().length < 2) {
      setFormError('Specialization name must be at least 2 characters.');
      return;
    }
    setFormError(null);
    saveMutation.mutate();
  };

  const hasFilters = statusFilter !== 'all' || search.trim() !== '';
  const resetFilters = () => {
    setStatusFilter('all');
    setSearch('');
    setPage(1);
  };

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;

  return (
    <div>
      <PageHeader
        eyebrow="Master Data"
        title="Specializations"
        description="Maintain standard medical specializations used across doctors in DigiQ. Only active specializations appear when adding new doctors."
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => refetch()}
              disabled={isFetching}
              className="rounded-xl"
              data-testid="button-refresh-specializations"
            >
              <RotateCw className={`mr-1.5 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canAddSpec && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => seedMutation.mutate()}
                  disabled={seedMutation.isPending}
                  className="rounded-xl"
                  data-testid="button-seed-specializations"
                >
                  {seedMutation.isPending ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 h-4 w-4 text-[#315CEB]" />
                  )}
                  {seedMutation.isPending ? 'Seeding…' : 'Seed Defaults'}
                </Button>
                <Button
                  type="button"
                  onClick={openCreateModal}
                  className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                  data-testid="button-add-specialization"
                >
                  <Plus className="mr-1.5 h-4 w-4" />
                  Add Specialization
                </Button>
              </>
            )}
          </>
        }
      />

      {/* Summary metrics */}
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Total Specializations"
          value={summary?.total ?? 0}
          hint="Standard master catalog"
          icon={<Award className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-specializations-total"
        />
        <StatCard
          label="Active"
          value={summary?.active ?? 0}
          hint="Available in doctor forms"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-specializations-active"
        />
        <StatCard
          label="Inactive"
          value={summary?.inactive ?? 0}
          hint="Hidden from new doctor selection"
          icon={<PauseCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#64748B,#94A3B8)"
          loading={isLoading}
          testId="stat-specializations-inactive"
        />
      </div>

      {/* Filters Panel */}
      <Panel
        title="Filters"
        subtitle="Search by specialization name or description, and filter by status"
        bodyClass="p-5"
        className="mb-5"
      >
        <div className="flex flex-col gap-3.5 lg:flex-row lg:items-end">
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="specializations-search" className="text-xs font-semibold text-[#455E87]">
              Search Specializations
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="specializations-search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search Dermatology, Cardiology, Pediatrics…"
                className="h-10 rounded-xl pl-9"
                data-testid="input-specializations-search"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-[#455E87]">Status</Label>
            <div
              className="inline-flex h-10 items-center rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-1"
              role="group"
              aria-label="Filter by status"
            >
              {(['all', 'active', 'inactive'] as const).map((st) => {
                const active = statusFilter === st;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      setStatusFilter(st);
                      setPage(1);
                    }}
                    data-testid={`filter-specialization-status-${st}`}
                    className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold capitalize transition-all ${
                      active
                        ? 'bg-[#172C83] text-white shadow-sm'
                        : 'text-[#455E87] hover:bg-white hover:text-[#172C83]'
                    }`}
                  >
                    {st}
                  </button>
                );
              })}
            </div>
          </div>

          {hasFilters && (
            <Button
              type="button"
              variant="outline"
              onClick={resetFilters}
              className="h-10 rounded-xl text-xs"
              data-testid="button-clear-specializations-filters"
            >
              <X className="mr-1 h-3.5 w-3.5" />
              Clear Filters
            </Button>
          )}
        </div>
      </Panel>

      {/* Specializations Table */}
      <Panel
        title="Specialization Master"
        subtitle={`Showing ${data?.items.length ?? 0} of ${total} matching specializations`}
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={5} />
        ) : isError ? (
          <ErrorState
            message={errorMessage(error, 'Failed to load specializations.')}
            onRetry={() => refetch()}
          />
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            icon={<Award className="h-5 w-5" />}
            title="No specializations found"
            description={
              hasFilters
                ? 'Try clearing or adjusting your search and status filter.'
                : canAddSpec
                  ? 'Seed the 20 standard medical specializations or add your first specialization manually.'
                  : 'Add your first medical specialization to start assigning specialties to doctors.'
            }
            action={
              !hasFilters && canAddSpec ? (
                <Button
                  type="button"
                  onClick={() => seedMutation.mutate()}
                  disabled={seedMutation.isPending}
                  className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                  data-testid="button-seed-specializations-empty"
                >
                  {seedMutation.isPending ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="mr-1.5 h-4 w-4" />
                  )}
                  {seedMutation.isPending ? 'Seeding…' : 'Seed Defaults'}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                    <th className="px-4 py-3">Specialization</th>
                    <th className="px-4 py-3">Description</th>
                    <th className="px-4 py-3">Doctors</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Last Updated</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {data.items.map((spec) => (
                    <tr
                      key={spec.id}
                      className="transition-colors hover:bg-[#F7FAFF]"
                      data-testid={`row-specialization-${spec.id}`}
                    >
                      <td className="px-4 py-3.5 font-semibold text-[#172B4D]">
                        {spec.name}
                      </td>
                      <td className="max-w-md px-4 py-3.5 text-[#526B94]">
                        {spec.description || <span className="text-[#94A3B8]">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#F1F5FB] px-2.5 py-1 text-xs font-semibold text-[#172C83]">
                          <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
                          {spec.doctorCount}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <StatusPill tone={statusTone(spec.status)} testId={`pill-spec-status-${spec.id}`}>
                          {spec.status}
                        </StatusPill>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-xs text-[#718096]">
                        {fmtDateTime(spec.updatedAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canEditSpec && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openEditModal(spec)}
                              className="h-8 rounded-lg px-2.5 text-xs"
                              data-testid={`button-edit-specialization-${spec.id}`}
                            >
                              <Pencil className="mr-1 h-3.5 w-3.5" />
                              Edit
                            </Button>
                          )}
                          {canStatusSpec && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={toggleStatusMutation.isPending}
                              onClick={() =>
                                toggleStatusMutation.mutate({
                                  id: spec.id,
                                  nextStatus: spec.status === 'active' ? 'inactive' : 'active',
                                })
                              }
                              className={`h-8 rounded-lg px-2.5 text-xs ${
                                spec.status === 'active'
                                  ? 'text-amber-700 hover:bg-amber-50 hover:text-amber-800'
                                  : 'text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800'
                              }`}
                              data-testid={`button-toggle-specialization-${spec.id}`}
                            >
                              {spec.status === 'active' ? (
                                <>
                                  <PauseCircle className="mr-1 h-3.5 w-3.5" />
                                  Deactivate
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="mr-1 h-3.5 w-3.5" />
                                  Activate
                                </>
                              )}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-5 py-3.5 text-xs text-[#5A6B89]">
                <span>
                  Page {page} of {totalPages} ({total} total)
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 rounded-lg px-2.5"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    Prev
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 rounded-lg px-2.5"
                  >
                    Next
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Add / Edit Specialization Modal */}
      <Dialog
        open={modalOpen}
        onOpenChange={(open) => {
          setModalOpen(open);
          if (!open) setFormError(null);
        }}
      >
        <DialogContent className="rounded-2xl sm:max-w-[480px]" data-testid="dialog-specialization-form">
          <DialogHeader>
            <DialogTitle className="text-[#172B4D]">
              {editing ? 'Edit Specialization' : 'Add Specialization'}
            </DialogTitle>
            <DialogDescription>
              {editing
                ? 'Update the specialization details or switch its availability status.'
                : 'Create a new medical specialization for the master catalog.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <div
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
                data-testid="text-specialization-form-error"
              >
                {formError}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="spec-name" className="text-xs font-semibold text-[#455E87]">
                Specialization Name <span className="text-rose-500">*</span>
              </Label>
              <Input
                id="spec-name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Dermatology"
                maxLength={120}
                required
                className="h-10 rounded-xl"
                data-testid="input-specialization-name"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="spec-description" className="text-xs font-semibold text-[#455E87]">
                Description <span className="font-normal text-[#94A3B8]">(optional)</span>
              </Label>
              <Textarea
                id="spec-description"
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Short summary of clinical scope…"
                rows={3}
                maxLength={500}
                className="rounded-xl"
                data-testid="input-specialization-description"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="spec-status" className="text-xs font-semibold text-[#455E87]">
                Status
              </Label>
              <Select value={formStatus} onValueChange={(v) => setFormStatus(v as SpecializationStatus)}>
                <SelectTrigger id="spec-status" className="h-10 rounded-xl" data-testid="select-specialization-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setModalOpen(false)}
                className="rounded-xl"
                data-testid="button-cancel-specialization"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={saveMutation.isPending}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                data-testid="button-submit-specialization"
              >
                {saveMutation.isPending
                  ? 'Saving…'
                  : editing
                    ? 'Save Changes'
                    : 'Add Specialization'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
