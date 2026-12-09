import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Stethoscope,
  Search,
  RotateCw,
  X,
  Eye,
  CheckCircle2,
  Clock,
  Ban,
  ShieldCheck,
  Phone,
  Mail,
  MapPin,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  PauseCircle,
  PlayCircle,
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

export type ClinicStatus = 'active' | 'pending' | 'suspended';
export type ClinicType = 'individual' | 'group';

export interface ClinicRegistrationItem {
  id: string;
  clinicName: string;
  slug: string;
  clinicType: ClinicType;
  phone: string;
  email: string | null;
  pincode: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  status: ClinicStatus;
  phoneVerifiedAt: string | null;
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ClinicListResponse {
  items: ClinicRegistrationItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    active: number;
    pending: number;
    suspended: number;
    individual: number;
    group: number;
  };
}

const API_BASE = `${import.meta.env.BASE_URL}api/clinics`;

async function fetchClinics(params: {
  clinicType: string;
  status: string;
  search: string;
  page: number;
  pageSize: number;
}): Promise<ClinicListResponse> {
  const qs = new URLSearchParams();
  qs.set('clinicType', params.clinicType);
  qs.set('status', params.status);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  if (params.search.trim()) qs.set('search', params.search.trim());

  return adminFetchJson<ClinicListResponse>(
    `${API_BASE}?${qs.toString()}`,
    {},
    'Failed to load registered clinics.',
  );
}

async function patchClinicStatus(
  clinicId: string,
  payload: { status: ClinicStatus; reason?: string },
): Promise<{ clinic: ClinicRegistrationItem; message: string }> {
  return adminFetchJson<{ clinic: ClinicRegistrationItem; message: string }>(
    `${API_BASE}/${clinicId}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
    'Failed to update clinic status.',
  );
}

function statusTone(status: ClinicStatus): Tone {
  if (status === 'active') return 'active';
  if (status === 'suspended') return 'failure';
  return 'warning';
}

function typeTone(clinicType: ClinicType): Tone {
  return clinicType === 'group' ? 'navy' : 'teal';
}

function formatLocationShort(c: ClinicRegistrationItem): { primary: string; secondary?: string } {
  const parts = [c.city, c.state].filter(Boolean);
  if (parts.length > 0) {
    return {
      primary: parts.join(', '),
      secondary: c.pincode ? `PIN ${c.pincode}` : c.country || undefined,
    };
  }
  if (c.pincode) {
    return { primary: `PIN ${c.pincode}`, secondary: c.country || undefined };
  }
  if (c.country) {
    return { primary: c.country };
  }
  return {
    primary: c.clinicType === 'group' ? 'Multi-branch group' : 'Not provided',
  };
}

function formatFullAddress(c: ClinicRegistrationItem): string | null {
  const lines = [
    c.addressLine1,
    c.addressLine2,
    [c.city, c.state, c.pincode].filter(Boolean).join(', '),
    c.country,
  ].filter((v) => v && v.trim().length > 0);
  return lines.length > 0 ? lines.join('\n') : null;
}

export default function ClinicsPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canChangeClinicStatus = can('clinics', 'status');

  const [clinicType, setClinicType] = useState<'all' | ClinicType>('all');
  const [status, setStatus] = useState<'all' | ClinicStatus>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [selectedClinic, setSelectedClinic] = useState<ClinicRegistrationItem | null>(null);
  const [statusDialog, setStatusDialog] = useState<{
    clinic: ClinicRegistrationItem;
    targetStatus: ClinicStatus;
  } | null>(null);
  const [statusReason, setStatusReason] = useState('');
  const [copiedSlugId, setCopiedSlugId] = useState<string | null>(null);

  const queryParams = { clinicType, status, search, page, pageSize };

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['superadmin-clinics', queryParams],
    queryFn: () => fetchClinics(queryParams),
  });

  const statusMutation = useMutation({
    mutationFn: ({
      clinicId,
      targetStatus,
      reason,
    }: {
      clinicId: string;
      targetStatus: ClinicStatus;
      reason?: string;
    }) => patchClinicStatus(clinicId, { status: targetStatus, reason }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-clinics'] });
      if (selectedClinic && selectedClinic.id === res.clinic.id) {
        setSelectedClinic(res.clinic);
      }
      setStatusDialog(null);
      setStatusReason('');
      toast({
        title: 'Clinic status updated',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not update clinic status',
        description: errorMessage(e, 'Failed to update clinic status.'),
        variant: 'destructive',
      });
    },
  });

  const hasFilters = clinicType !== 'all' || status !== 'all' || search.trim() !== '';

  const resetFilters = () => {
    setClinicType('all');
    setStatus('all');
    setSearch('');
    setPage(1);
  };

  const handleCopySlug = async (clinic: ClinicRegistrationItem) => {
    try {
      await navigator.clipboard.writeText(clinic.slug);
      setCopiedSlugId(clinic.id);
      setTimeout(() => setCopiedSlugId((prev) => (prev === clinic.id ? null : prev)), 1500);
    } catch {
      toast({ title: 'Copy failed', description: 'Could not copy slug to clipboard.', variant: 'destructive' });
    }
  };

  const openStatusChange = (clinic: ClinicRegistrationItem, targetStatus: ClinicStatus) => {
    setStatusReason('');
    setStatusDialog({ clinic, targetStatus });
  };

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;

  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Registered Clinics"
        description="Inspect registered clinic accounts, review Individual vs. Group profiles, and activate or suspend clinic access."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => refetch()}
            disabled={isFetching}
            className="rounded-xl"
            data-testid="button-refresh-clinics"
          >
            <RotateCw className={`mr-1.5 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      {/* Summary metrics */}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Clinics"
          value={summary?.total ?? 0}
          hint={`${summary?.individual ?? 0} Individual · ${summary?.group ?? 0} Group`}
          icon={<Building2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-clinics-total"
        />
        <StatCard
          label="Active Clinics"
          value={summary?.active ?? 0}
          hint="Operational & enabled"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-clinics-active"
        />
        <StatCard
          label="Pending Review"
          value={summary?.pending ?? 0}
          hint="Awaiting activation"
          icon={<Clock className="h-4 w-4" />}
          accent="linear-gradient(135deg,#D97706,#F59E0B)"
          loading={isLoading}
          testId="stat-clinics-pending"
        />
        <StatCard
          label="Suspended"
          value={summary?.suspended ?? 0}
          hint="Access restricted"
          icon={<Ban className="h-4 w-4" />}
          accent="linear-gradient(135deg,#E11D48,#F43F5E)"
          loading={isLoading}
          testId="stat-clinics-suspended"
        />
      </div>

      {/* Filters Panel */}
      <Panel
        title="Filters"
        subtitle="Search by clinic name, slug, phone, email, city, state, or pincode"
        bodyClass="p-5"
        className="mb-5"
      >
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-6">
          <div className="space-y-1.5 sm:col-span-2 xl:col-span-3">
            <Label htmlFor="clinics-search" className="text-xs font-semibold text-[#455E87]">
              Search Clinics
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="clinics-search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search clinic name, slug, phone, email, or city…"
                className="h-10 rounded-xl pl-9"
                data-testid="input-clinics-search"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="clinics-type" className="text-xs font-semibold text-[#455E87]">
              Account Type
            </Label>
            <Select
              value={clinicType}
              onValueChange={(v) => {
                setClinicType(v as typeof clinicType);
                setPage(1);
              }}
            >
              <SelectTrigger id="clinics-type" className="h-10 rounded-xl" data-testid="select-clinics-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="individual">Individual</SelectItem>
                <SelectItem value="group">Group</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="clinics-status" className="text-xs font-semibold text-[#455E87]">
              Status
            </Label>
            <Select
              value={status}
              onValueChange={(v) => {
                setStatus(v as typeof status);
                setPage(1);
              }}
            >
              <SelectTrigger id="clinics-status" className="h-10 rounded-xl" data-testid="select-clinics-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="suspended">Suspended</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end">
            {hasFilters && (
              <Button
                type="button"
                variant="outline"
                onClick={resetFilters}
                className="h-10 w-full rounded-xl text-xs"
                data-testid="button-clear-clinics-filters"
              >
                <X className="mr-1 h-3.5 w-3.5" />
                Clear Filters
              </Button>
            )}
          </div>
        </div>
      </Panel>

      {/* Registered Clinics Table */}
      <Panel
        title="Clinic Directory"
        subtitle={`Showing ${data?.items.length ?? 0} of ${total} matching clinics`}
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : isError ? (
          <ErrorState
            message={errorMessage(error, 'Failed to load registered clinics.')}
            onRetry={() => refetch()}
          />
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            icon={<Building2 className="h-5 w-5" />}
            title="No registered clinics found"
            description={
              hasFilters
                ? 'Try clearing or adjusting your search and filters to see more clinics.'
                : 'Clinics that complete registration will appear here for review and status management.'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                    <th className="px-4 py-3">Clinic & Slug</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Contact Details</th>
                    <th className="px-4 py-3">Location</th>
                    <th className="px-4 py-3">Registered</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {data.items.map((clinic) => {
                    const loc = formatLocationShort(clinic);
                    return (
                      <tr
                        key={clinic.id}
                        className="transition-colors hover:bg-[#F7FAFF]"
                        data-testid={`row-clinic-${clinic.id}`}
                      >
                        <td className="px-4 py-3.5">
                          <div className="font-semibold text-[#172B4D]" data-testid={`text-clinic-name-${clinic.id}`}>
                            {clinic.clinicName}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span
                              className="rounded-md bg-[#F1F5FB] px-1.5 py-0.5 font-mono text-[11.5px] text-[#315CEB]"
                              data-testid={`text-clinic-slug-${clinic.id}`}
                            >
                              /{clinic.slug}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopySlug(clinic)}
                              title="Copy slug"
                              className="rounded p-0.5 text-[#718096] transition-colors hover:bg-[#EAF0FE] hover:text-[#172C83]"
                              data-testid={`button-copy-slug-${clinic.id}`}
                            >
                              {copiedSlugId === clinic.id ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                          </div>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <StatusPill tone={typeTone(clinic.clinicType)} dot={false} testId={`pill-type-${clinic.id}`}>
                            {clinic.clinicType === 'group' ? (
                              <Building2 className="h-3 w-3" />
                            ) : (
                              <Stethoscope className="h-3 w-3" />
                            )}
                            {clinic.clinicType === 'group' ? 'Group' : 'Individual'}
                          </StatusPill>
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-1.5 font-mono text-[12.5px] font-medium text-[#172B4D]">
                            <Phone className="h-3.5 w-3.5 shrink-0 text-[#718096]" />
                            <span>{clinic.phone}</span>
                            {clinic.phoneVerifiedAt && (
                              <span title={`Phone verified ${fmtDateTime(clinic.phoneVerifiedAt)}`}>
                                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#5A6B89]">
                            <Mail className="h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                            <span className="max-w-[200px] truncate">{clinic.email || 'No email'}</span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5">
                          <div className="flex items-start gap-1.5">
                            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#94A3B8]" />
                            <div>
                              <div className="text-[12.5px] font-medium text-[#172B4D]">{loc.primary}</div>
                              {loc.secondary && (
                                <div className="font-mono text-[11px] text-[#718096]">{loc.secondary}</div>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[12px] text-[#5A6B89]">
                          {fmtDateTime(clinic.createdAt)}
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5">
                          <StatusPill tone={statusTone(clinic.status)} testId={`pill-status-${clinic.id}`}>
                            {clinic.status}
                          </StatusPill>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canChangeClinicStatus && (
                              clinic.status === 'active' ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openStatusChange(clinic, 'suspended')}
                                  className="h-8 rounded-lg border-rose-200 px-2.5 text-xs text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                                  data-testid={`button-suspend-clinic-${clinic.id}`}
                                >
                                  <PauseCircle className="mr-1 h-3.5 w-3.5" />
                                  Suspend
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => openStatusChange(clinic, 'active')}
                                  className="h-8 rounded-lg border-emerald-200 px-2.5 text-xs text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"
                                  data-testid={`button-activate-clinic-${clinic.id}`}
                                >
                                  <PlayCircle className="mr-1 h-3.5 w-3.5" />
                                  Activate
                                </Button>
                              )
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setLocation(`/clinics/${clinic.id}`)}
                              className="h-8 rounded-lg px-2.5 text-xs text-[#315CEB] hover:bg-[#EAF3FF]"
                              data-testid={`button-view-clinic-${clinic.id}`}
                            >
                              <Eye className="mr-1 h-3.5 w-3.5" />
                              Details
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-5 py-3 text-xs text-[#5A6B89]">
                <span>
                  Page {page} of {totalPages} ({total} total)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-8 rounded-lg"
                    data-testid="button-clinics-prev-page"
                  >
                    <ChevronLeft className="mr-1 h-3.5 w-3.5" /> Prev
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-8 rounded-lg"
                    data-testid="button-clinics-next-page"
                  >
                    Next <ChevronRight className="ml-1 h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Clinic Detail Dialog */}
      <Dialog open={Boolean(selectedClinic)} onOpenChange={(o) => !o && setSelectedClinic(null)}>
        <DialogContent className="max-w-xl rounded-2xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 text-[#172B4D]">
              <span>{selectedClinic?.clinicName}</span>
              {selectedClinic && (
                <StatusPill tone={statusTone(selectedClinic.status)}>{selectedClinic.status}</StatusPill>
              )}
              {selectedClinic && (
                <StatusPill tone={typeTone(selectedClinic.clinicType)} dot={false}>
                  {selectedClinic.clinicType === 'group' ? 'Group' : 'Individual'}
                </StatusPill>
              )}
            </DialogTitle>
            <DialogDescription>
              {selectedClinic ? `Slug: /${selectedClinic.slug} · Registered ${fmtDateTime(selectedClinic.createdAt)}` : ''}
            </DialogDescription>
          </DialogHeader>

          {selectedClinic && (
            <div className="space-y-4 text-[13px]">
              <div className="grid gap-3 rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-4 sm:grid-cols-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Mobile Number</div>
                  <div className="mt-0.5 flex items-center gap-1.5 font-mono font-semibold text-[#172B4D]">
                    {selectedClinic.phone}
                    {selectedClinic.phoneVerifiedAt && (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#718096]">
                    {selectedClinic.phoneVerifiedAt
                      ? `Verified ${fmtDateTime(selectedClinic.phoneVerifiedAt)}`
                      : 'Not verified'}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Email Address</div>
                  <div className="mt-0.5 break-all font-medium text-[#172B4D]">
                    {selectedClinic.email || 'Not provided'}
                  </div>
                  {selectedClinic.email && (
                    <div className="mt-0.5 text-[11px] text-[#718096]">
                      {selectedClinic.emailVerifiedAt
                        ? `Verified ${fmtDateTime(selectedClinic.emailVerifiedAt)}`
                        : 'Not verified'}
                    </div>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Location / Address</div>
                  <div className="mt-0.5 whitespace-pre-line text-[#172B4D]">
                    {formatFullAddress(selectedClinic) ||
                      (selectedClinic.clinicType === 'group'
                        ? 'Group account — branch addresses are managed separately.'
                        : 'No address recorded.')}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Created At</div>
                  <div className="mt-0.5 font-mono text-[12px] text-[#172B4D]">
                    {fmtDateTime(selectedClinic.createdAt)}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Last Updated</div>
                  <div className="mt-0.5 font-mono text-[12px] text-[#172B4D]">
                    {fmtDateTime(selectedClinic.updatedAt)}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#E2EAF6] bg-white p-3.5">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#718096]">
                  Status Controls
                </div>
                <div className="flex flex-wrap gap-2">
                  {canChangeClinicStatus && selectedClinic.status !== 'active' && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => openStatusChange(selectedClinic, 'active')}
                      className="rounded-lg bg-emerald-600 text-white hover:bg-emerald-700"
                      data-testid="button-detail-activate"
                    >
                      <PlayCircle className="mr-1.5 h-3.5 w-3.5" />
                      Activate Clinic
                    </Button>
                  )}
                  {canChangeClinicStatus && selectedClinic.status !== 'pending' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openStatusChange(selectedClinic, 'pending')}
                      className="rounded-lg border-amber-300 text-amber-800 hover:bg-amber-50"
                      data-testid="button-detail-pending"
                    >
                      <Clock className="mr-1.5 h-3.5 w-3.5" />
                      Mark Pending
                    </Button>
                  )}
                  {canChangeClinicStatus && selectedClinic.status !== 'suspended' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => openStatusChange(selectedClinic, 'suspended')}
                      className="rounded-lg border-rose-300 text-rose-700 hover:bg-rose-50"
                      data-testid="button-detail-suspend"
                    >
                      <PauseCircle className="mr-1.5 h-3.5 w-3.5" />
                      Suspend Clinic
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Confirm Status Update Dialog */}
      <Dialog open={Boolean(statusDialog)} onOpenChange={(o) => !o && !statusMutation.isPending && setStatusDialog(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-[#172B4D]">
              {statusDialog?.targetStatus === 'suspended'
                ? 'Suspend clinic account?'
                : statusDialog?.targetStatus === 'active'
                  ? 'Activate clinic account?'
                  : 'Mark clinic as pending?'}
            </DialogTitle>
            <DialogDescription>
              {statusDialog
                ? `Change "${statusDialog.clinic.clinicName}" (/${statusDialog.clinic.slug}) from ${statusDialog.clinic.status} to ${statusDialog.targetStatus}. This change is recorded in the Super Admin audit log.`
                : ''}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="clinic-status-reason" className="text-xs font-semibold text-[#455E87]">
              Audit Note (Optional)
            </Label>
            <Textarea
              id="clinic-status-reason"
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="Add an optional reason for the audit log…"
              maxLength={300}
              rows={3}
              className="rounded-xl text-sm"
              data-testid="input-clinic-status-reason"
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              disabled={statusMutation.isPending}
              onClick={() => setStatusDialog(null)}
              className="rounded-xl"
              data-testid="button-cancel-clinic-status"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={statusMutation.isPending || !statusDialog}
              onClick={() => {
                if (!statusDialog) return;
                statusMutation.mutate({
                  clinicId: statusDialog.clinic.id,
                  targetStatus: statusDialog.targetStatus,
                  reason: statusReason.trim() || undefined,
                });
              }}
              className={
                statusDialog?.targetStatus === 'suspended'
                  ? 'rounded-xl bg-rose-600 text-white hover:bg-rose-700'
                  : statusDialog?.targetStatus === 'active'
                    ? 'rounded-xl bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'rounded-xl bg-amber-600 text-white hover:bg-amber-700'
              }
              data-testid="button-confirm-clinic-status"
            >
              {statusMutation.isPending
                ? 'Updating…'
                : statusDialog?.targetStatus === 'suspended'
                  ? 'Suspend Clinic'
                  : statusDialog?.targetStatus === 'active'
                    ? 'Activate Clinic'
                    : 'Set Pending'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
