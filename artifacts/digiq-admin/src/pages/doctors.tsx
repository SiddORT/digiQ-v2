import { useState } from 'react';
import { useLocation } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Stethoscope,
  Search,
  RotateCw,
  Plus,
  Pencil,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  X,
  Phone,
  Mail,
  Clock,
  Building2,
  ChevronLeft,
  ChevronRight,
  Award,
  Send,
  Loader2,
} from 'lucide-react';
import {
  DoctorInviteResultDialog,
  DoctorPortalStatusBadge,
  type DoctorInviteDialogData,
} from '@/components/doctor-invite-dialog';
import type { PortalLinkStatus } from '@/lib/doctor-api';
import { formatDoctorName } from '@/lib/doctor-name';
import type {
  CrossClinicScheduleOverlap,
  DoctorSlot,
} from '@/lib/clinic-api';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import {
  adminFetchJson,
  errorMessage,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import type { SpecializationItem } from '@/pages/specializations';
import type { ClinicRegistrationItem } from '@/pages/clinics';

import { useAdminPermission } from '@/components/app-shell';

export type DoctorStatus = 'active' | 'inactive';
export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export interface AdminDoctorBranchMapping {
  id: string;
  branchId: string;
  branchName: string;
  branchCode: string | null;
  city: string | null;
  status: 'active' | 'inactive';
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots: DoctorSlot[];
}

export interface AdminDoctorItem {
  id: string;
  salutation?: string | null;
  fullName: string;
  displayName?: string;
  tokenPrefix?: string | null;
  effectiveTokenPrefix?: string | null;
  email: string | null;
  phoneCountryCode: string;
  phone: string | null;
  specializationId: string | null;
  specialization: string;
  specializationStatus: 'active' | 'inactive' | null;
  clinicId: string | null;
  clinicName: string | null;
  clinicType?: 'individual' | 'group' | null;
  branchId: string | null;
  branchName: string | null;
  branchMappings?: AdminDoctorBranchMapping[];
  scheduleOverlaps?: CrossClinicScheduleOverlap[];
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
  slots?: DoctorSlot[];
  qualification?: string | null;
  registrationNumber?: string | null;
  experienceYears?: number | null;
  consultationFee?: number | null;
  avgConsultationMinutes?: number | null;
  bio?: string | null;
  status: DoctorStatus;
  doctorAccountId?: string | null;
  portalLinkStatus?: PortalLinkStatus;
  portalAccountStatus?: 'pending' | 'active' | 'suspended' | null;
  invitedAt?: string | null;
  inviteRespondedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DoctorListResponse {
  items: AdminDoctorItem[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    total: number;
    active: number;
    inactive: number;
    assignedToClinic: number;
    unassignedClinic: number;
  };
}

const DOCTORS_API = `${import.meta.env.BASE_URL}api/doctors`;
const SPECIALIZATIONS_API = `${import.meta.env.BASE_URL}api/specializations`;
const CLINICS_API = `${import.meta.env.BASE_URL}api/clinics`;

async function fetchDoctors(params: {
  status: string;
  specializationId: string;
  clinicId: string;
  search: string;
  page: number;
  pageSize: number;
}): Promise<DoctorListResponse> {
  const qs = new URLSearchParams();
  qs.set('status', params.status);
  qs.set('page', String(params.page));
  qs.set('pageSize', String(params.pageSize));
  if (params.specializationId && params.specializationId !== 'all') {
    qs.set('specializationId', params.specializationId);
  }
  if (params.clinicId && params.clinicId !== 'all') {
    qs.set('clinicId', params.clinicId);
  }
  if (params.search.trim()) qs.set('search', params.search.trim());

  return adminFetchJson<DoctorListResponse>(
    `${DOCTORS_API}?${qs.toString()}`,
    {},
    'Failed to load doctors.',
  );
}

async function fetchSpecializationOptions(status: 'all' | 'active'): Promise<SpecializationItem[]> {
  const data = await adminFetchJson<{ items?: SpecializationItem[] }>(
    `${SPECIALIZATIONS_API}?status=${status}&pageSize=200`,
    {},
    'Failed to load specialization options.',
  );
  return data.items ?? [];
}

async function fetchClinicOptions(): Promise<ClinicRegistrationItem[]> {
  const data = await adminFetchJson<{ items?: ClinicRegistrationItem[] }>(
    `${CLINICS_API}?status=all&pageSize=100`,
    {},
    'Failed to load clinic options.',
  );
  return data.items ?? [];
}

async function patchDoctorStatus(
  id: string,
  status: DoctorStatus,
): Promise<{ doctor: AdminDoctorItem; message: string }> {
  return adminFetchJson<{ doctor: AdminDoctorItem; message: string }>(
    `${DOCTORS_API}/${id}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    },
    'Failed to update doctor status.',
  );
}

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function inviteAdminDoctor(id: string): Promise<{
  doctor: AdminDoctorItem;
  portalLinkStatus: PortalLinkStatus;
  accountExists: boolean;
  alreadyAccepted: boolean;
  phone: string;
  setupUrl: string | null;
  loginUrl: string;
  message: string;
  delivery?: DoctorInviteDialogData['delivery'];
}> {
  const csrf = readCsrfCookie();
  const res = await fetch(`${DOCTORS_API}/${id}/invite`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || 'Failed to send Doctor Portal invite.');
  }
  return body;
}

function statusTone(status: DoctorStatus): Tone {
  return status === 'active' ? 'active' : 'expired';
}

function formatTime12h(time24: string | null): string {
  if (!time24 || !time24.includes(':')) return '';
  const [hStr, mStr] = time24.split(':');
  const h = Number(hStr);
  if (Number.isNaN(h)) return time24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${mStr} ${suffix}`;
}

function formatDaysSummary(days: DayOfWeek[]): string {
  if (!days || days.length === 0) return 'Not set';
  if (days.length === 7) return 'Daily (Mon–Sun)';
  const monFri: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const monSat: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (days.length === 5 && monFri.every((d, i) => days[i] === d)) return 'Mon–Fri';
  if (days.length === 6 && monSat.every((d, i) => days[i] === d)) return 'Mon–Sat';
  return days.join(', ');
}

export default function DoctorsPage() {
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canAddDoctor = can('doctors', 'add');
  const canEditDoctor = can('doctors', 'edit');
  const canChangeDoctorStatus = can('doctors', 'status');

  const [statusFilter, setStatusFilter] = useState<'all' | DoctorStatus>('all');
  const [specializationFilter, setSpecializationFilter] = useState<string>('all');
  const [clinicFilter, setClinicFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [inviteDialog, setInviteDialog] = useState<DoctorInviteDialogData | null>(null);
  const [invitingDoctorId, setInvitingDoctorId] = useState<string | null>(null);

  const queryParams = {
    status: statusFilter,
    specializationId: specializationFilter,
    clinicId: clinicFilter,
    search,
    page,
    pageSize,
  };

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ['superadmin-doctors', queryParams],
    queryFn: () => fetchDoctors(queryParams),
  });

  const { data: allSpecializations = [] } = useQuery({
    queryKey: ['superadmin-specializations-options', 'all'],
    queryFn: () => fetchSpecializationOptions('all'),
  });

  const { data: clinics = [] } = useQuery({
    queryKey: ['superadmin-clinics-options'],
    queryFn: fetchClinicOptions,
  });

  const inviteMutation = useMutation({
    mutationFn: (doc: AdminDoctorItem) => {
      setInvitingDoctorId(doc.id);
      return inviteAdminDoctor(doc.id);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      setInviteDialog({
        doctorName: formatDoctorName(res.doctor),
        phone: res.phone,
        portalLinkStatus: res.portalLinkStatus,
        accountExists: res.accountExists,
        alreadyAccepted: res.alreadyAccepted,
        setupUrl: res.setupUrl,
        loginUrl: res.loginUrl,
        message: res.message,
        delivery: res.delivery,
      });
    },
    onError: (e: Error) => {
      toast({
        title: 'Could not send invite',
        description: e.message,
        variant: 'destructive',
      });
    },
    onSettled: () => setInvitingDoctorId(null),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, nextStatus }: { id: string; nextStatus: DoctorStatus }) =>
      patchDoctorStatus(id, nextStatus),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      toast({
        title: 'Doctor status updated',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not update doctor status',
        description: errorMessage(e, 'Failed to update doctor status.'),
        variant: 'destructive',
      });
    },
  });

  const hasFilters =
    statusFilter !== 'all' ||
    specializationFilter !== 'all' ||
    clinicFilter !== 'all' ||
    search.trim() !== '';

  const resetFilters = () => {
    setStatusFilter('all');
    setSpecializationFilter('all');
    setClinicFilter('all');
    setSearch('');
    setPage(1);
  };

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const summary = data?.summary;

  return (
    <div>
      <PageHeader
        eyebrow="Operations"
        title="Doctors"
        description="Add and manage doctors across DigiQ with verified contact details, master specializations, and weekly clinic schedules."
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => refetch()}
              disabled={isFetching}
              className="rounded-xl"
              data-testid="button-refresh-doctors"
            >
              <RotateCw className={`mr-1.5 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canAddDoctor && (
              <Button
                type="button"
                onClick={() => setLocation('/doctors/new')}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                data-testid="button-add-doctor"
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Add Doctor
              </Button>
            )}
          </>
        }
      />

      {/* Summary metrics */}
      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Doctors"
          value={summary?.total ?? 0}
          hint="Registered across DigiQ"
          icon={<Stethoscope className="h-4 w-4" />}
          accent="linear-gradient(135deg,#172C83,#315CEB)"
          loading={isLoading}
          testId="stat-doctors-total"
        />
        <StatCard
          label="Active Doctors"
          value={summary?.active ?? 0}
          hint="Enabled for consultations"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#0D9488,#10B981)"
          loading={isLoading}
          testId="stat-doctors-active"
        />
        <StatCard
          label="Inactive Doctors"
          value={summary?.inactive ?? 0}
          hint="Currently paused"
          icon={<PauseCircle className="h-4 w-4" />}
          accent="linear-gradient(135deg,#64748B,#94A3B8)"
          loading={isLoading}
          testId="stat-doctors-inactive"
        />
        <StatCard
          label="Assigned to Clinic"
          value={summary?.assignedToClinic ?? 0}
          hint={`${summary?.unassignedClinic ?? 0} unassigned`}
          icon={<Building2 className="h-4 w-4" />}
          accent="linear-gradient(135deg,#087DE5,#12BFD0)"
          loading={isLoading}
          testId="stat-doctors-assigned"
        />
      </div>

      {/* Filters Panel */}
      <Panel
        title="Filters"
        subtitle="Search by doctor name, email, phone, specialization, or clinic"
        bodyClass="p-5"
        className="mb-5"
      >
        <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-12">
          <div className="space-y-1.5 sm:col-span-2 xl:col-span-4">
            <Label htmlFor="doctors-search" className="text-xs font-semibold text-[#455E87]">
              Search Doctors
            </Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="doctors-search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search name, email, phone, or specialization…"
                className="h-10 rounded-xl pl-9"
                data-testid="input-doctors-search"
              />
            </div>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="doctors-status" className="text-xs font-semibold text-[#455E87]">
              Status
            </Label>
            <Select
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v as typeof statusFilter);
                setPage(1);
              }}
            >
              <SelectTrigger id="doctors-status" className="h-10 rounded-xl" data-testid="select-doctors-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 xl:col-span-3">
            <Label htmlFor="doctors-spec" className="text-xs font-semibold text-[#455E87]">
              Specialization
            </Label>
            <Select
              value={specializationFilter}
              onValueChange={(v) => {
                setSpecializationFilter(v);
                setPage(1);
              }}
            >
              <SelectTrigger id="doctors-spec" className="h-10 rounded-xl" data-testid="select-doctors-specialization">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Specializations</SelectItem>
                {allSpecializations.map((spec) => (
                  <SelectItem key={spec.id} value={spec.id}>
                    {spec.name}
                    {spec.status === 'inactive' ? ' (Inactive)' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5 xl:col-span-2">
            <Label htmlFor="doctors-clinic" className="text-xs font-semibold text-[#455E87]">
              Clinic
            </Label>
            <Select
              value={clinicFilter}
              onValueChange={(v) => {
                setClinicFilter(v);
                setPage(1);
              }}
            >
              <SelectTrigger id="doctors-clinic" className="h-10 rounded-xl" data-testid="select-doctors-clinic">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Clinics</SelectItem>
                <SelectItem value="unassigned">Unassigned</SelectItem>
                {clinics.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.clinicName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end xl:col-span-1">
            {hasFilters && (
              <Button
                type="button"
                variant="outline"
                onClick={resetFilters}
                className="h-10 w-full rounded-xl px-2 text-xs"
                data-testid="button-clear-doctors-filters"
                title="Clear Filters"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      </Panel>

      {/* Doctors Table */}
      <Panel
        title="Doctor Directory"
        subtitle={`Showing ${data?.items.length ?? 0} of ${total} matching doctors`}
      >
        {isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : isError ? (
          <ErrorState
            message={errorMessage(error, 'Failed to load doctors.')}
            onRetry={() => refetch()}
          />
        ) : !data || data.items.length === 0 ? (
          <EmptyState
            icon={<Stethoscope className="h-5 w-5" />}
            title="No doctors found"
            description={
              hasFilters
                ? 'Try clearing or adjusting your search and filters to see more doctors.'
                : 'Add your first doctor using the Add Doctor button above.'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[#E6ECF7] bg-[#F8FAFE] text-[11px] font-bold uppercase tracking-wider text-[#5A6B89]">
                    <th className="px-4 py-3">Doctor</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Specialization</th>
                    <th className="px-4 py-3">Clinic Days & Time</th>
                    <th className="px-4 py-3">Clinic</th>
                    <th className="px-4 py-3">Portal Access</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2FA]">
                  {data.items.map((doc) => (
                    <tr
                      key={doc.id}
                      className="transition-colors hover:bg-[#F7FAFF]"
                      data-testid={`row-doctor-${doc.id}`}
                    >
                      <td className="px-4 py-3.5">
                        <div className="font-semibold text-[#172B4D]" data-testid={`text-doctor-name-${doc.id}`}>
                          {formatDoctorName(doc)}
                        </div>
                        {doc.email && (
                          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#718096]">
                            <Mail className="h-3 w-3 shrink-0" />
                            <span>{doc.email}</span>
                          </div>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        {doc.phone ? (
                          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#172B4D]">
                            <Phone className="h-3.5 w-3.5 text-[#315CEB]" />
                            {doc.phoneCountryCode} {doc.phone}
                          </span>
                        ) : (
                          <span className="text-xs text-[#94A3B8]">—</span>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <StatusPill tone="info" dot={false}>
                          <Award className="h-3 w-3" />
                          {doc.specialization}
                        </StatusPill>
                      </td>

                      <td className="px-4 py-3.5">
                        {doc.clinicDays && doc.clinicDays.length > 0 ? (
                          <div>
                            <div className="text-xs font-semibold text-[#172B4D]">
                              {formatDaysSummary(doc.clinicDays)}
                            </div>
                            {doc.clinicStartTime && doc.clinicEndTime && (
                              <div className="mt-0.5 flex items-center gap-1 text-[11.5px] text-[#526B94]">
                                <Clock className="h-3 w-3 shrink-0 text-[#087DE5]" />
                                {formatTime12h(doc.clinicStartTime)} – {formatTime12h(doc.clinicEndTime)}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-[#94A3B8]">Schedule not set</span>
                        )}
                      </td>

                      <td className="px-4 py-3.5">
                        {doc.clinicName ? (
                          <div className="flex items-center gap-1.5 text-xs font-medium text-[#172B4D]">
                            <Building2 className="h-3.5 w-3.5 shrink-0 text-[#526B94]" />
                            <span>{doc.clinicName}</span>
                          </div>
                        ) : (
                          <span className="text-xs text-[#94A3B8]">Unassigned</span>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <DoctorPortalStatusBadge
                          status={doc.portalLinkStatus}
                          testId={`badge-admin-doctor-portal-${doc.id}`}
                        />
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5">
                        <StatusPill tone={statusTone(doc.status)} testId={`pill-doctor-status-${doc.id}`}>
                          {doc.status}
                        </StatusPill>
                      </td>

                      <td className="whitespace-nowrap px-4 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canEditDoctor && doc.portalLinkStatus !== 'accepted' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!doc.phone || invitingDoctorId === doc.id}
                              onClick={() => inviteMutation.mutate(doc)}
                              className="h-8 rounded-lg border-[#B5CEFA] bg-[#F0F6FF] px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#E2EEFF]"
                              data-testid={`button-admin-invite-doctor-${doc.id}`}
                            >
                              {invitingDoctorId === doc.id ? (
                                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="mr-1 h-3.5 w-3.5" />
                              )}
                              {doc.portalLinkStatus && doc.portalLinkStatus !== 'not_invited'
                                ? 'Resend'
                                : 'Invite'}
                            </Button>
                          )}
                          {canEditDoctor && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setLocation(`/doctors/${encodeURIComponent(doc.id)}/edit`)}
                              className="h-8 rounded-lg px-2.5 text-xs"
                              data-testid={`button-edit-doctor-${doc.id}`}
                            >
                              <Pencil className="mr-1 h-3.5 w-3.5" />
                              Edit
                            </Button>
                          )}
                          {canChangeDoctorStatus && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={toggleStatusMutation.isPending}
                              onClick={() =>
                                toggleStatusMutation.mutate({
                                  id: doc.id,
                                  nextStatus: doc.status === 'active' ? 'inactive' : 'active',
                                })
                              }
                              className={`h-8 rounded-lg px-2.5 text-xs ${
                                doc.status === 'active'
                                  ? 'text-amber-700 hover:bg-amber-50 hover:text-amber-800'
                                  : 'text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800'
                              }`}
                              data-testid={`button-toggle-doctor-${doc.id}`}
                            >
                              {doc.status === 'active' ? (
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

      <DoctorInviteResultDialog
        data={inviteDialog}
        onClose={() => setInviteDialog(null)}
      />
    </div>
  );
}
