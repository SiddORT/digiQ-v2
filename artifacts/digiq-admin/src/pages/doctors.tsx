import { useState } from 'react';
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
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import type { SpecializationItem } from '@/pages/specializations';
import type { ClinicRegistrationItem } from '@/pages/clinics';

import { useAdminPermission } from '@/components/app-shell';

export type DoctorStatus = 'active' | 'inactive';
export type DayOfWeek = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

const ALL_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const COUNTRY_CODES = [
  { code: '+91', label: 'India (+91)' },
  { code: '+1', label: 'US / Canada (+1)' },
  { code: '+44', label: 'United Kingdom (+44)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+65', label: 'Singapore (+65)' },
  { code: '+61', label: 'Australia (+61)' },
  { code: '+49', label: 'Germany (+49)' },
  { code: '+33', label: 'France (+33)' },
  { code: '+966', label: 'Saudi Arabia (+966)' },
  { code: '+81', label: 'Japan (+81)' },
];

export interface AdminDoctorItem {
  id: string;
  fullName: string;
  email: string | null;
  phoneCountryCode: string;
  phone: string | null;
  specializationId: string | null;
  specialization: string;
  specializationStatus: 'active' | 'inactive' | null;
  clinicId: string | null;
  clinicName: string | null;
  branchId: string | null;
  branchName: string | null;
  clinicDays: DayOfWeek[];
  clinicStartTime: string | null;
  clinicEndTime: string | null;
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

interface DoctorFormPayload {
  fullName: string;
  email: string;
  phoneCountryCode: string;
  phone: string;
  specializationId: string;
  clinicDays: DayOfWeek[];
  clinicStartTime: string;
  clinicEndTime: string;
  clinicId: string | null;
  status: DoctorStatus;
}

async function saveDoctor(
  id: string | null,
  payload: DoctorFormPayload,
): Promise<{ doctor: AdminDoctorItem; message: string }> {
  const url = id ? `${DOCTORS_API}/${id}` : DOCTORS_API;
  return adminFetchJson<{ doctor: AdminDoctorItem; message: string }>(
    url,
    {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    },
    'Failed to save doctor.',
  );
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

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AdminDoctorItem | null>(null);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formCountryCode, setFormCountryCode] = useState('+91');
  const [formPhone, setFormPhone] = useState('');
  const [formSpecializationId, setFormSpecializationId] = useState('');
  const [formClinicDays, setFormClinicDays] = useState<DayOfWeek[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [formStartTime, setFormStartTime] = useState('09:00');
  const [formEndTime, setFormEndTime] = useState('17:00');
  const [formClinicId, setFormClinicId] = useState<string>('none');
  const [formStatus, setFormStatus] = useState<DoctorStatus>('active');
  const [formError, setFormError] = useState<string | null>(null);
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

  const { data: activeSpecializations = [] } = useQuery({
    queryKey: ['superadmin-specializations-options', 'active'],
    queryFn: () => fetchSpecializationOptions('active'),
  });

  const { data: allSpecializations = [] } = useQuery({
    queryKey: ['superadmin-specializations-options', 'all'],
    queryFn: () => fetchSpecializationOptions('all'),
  });

  const { data: clinics = [] } = useQuery({
    queryKey: ['superadmin-clinics-options'],
    queryFn: fetchClinicOptions,
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      saveDoctor(editing ? editing.id : null, {
        fullName: formName.trim(),
        email: formEmail.trim(),
        phoneCountryCode: formCountryCode,
        phone: formPhone.trim(),
        specializationId: formSpecializationId,
        clinicDays: formClinicDays,
        clinicStartTime: formStartTime,
        clinicEndTime: formEndTime,
        clinicId: formClinicId === 'none' ? null : formClinicId,
        status: formStatus,
      }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      qc.invalidateQueries({ queryKey: ['superadmin-specializations'] });
      setModalOpen(false);
      setEditing(null);
      setFormError(null);
      toast({
        title: editing ? 'Doctor updated' : 'Doctor added',
        description: res.message,
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      setFormError(errorMessage(e, 'Failed to save doctor.'));
    },
  });

  const inviteMutation = useMutation({
    mutationFn: (doc: AdminDoctorItem) => {
      setInvitingDoctorId(doc.id);
      return inviteAdminDoctor(doc.id);
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['superadmin-doctors'] });
      setInviteDialog({
        doctorName: res.doctor.fullName,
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

  const openCreateModal = () => {
    setEditing(null);
    setFormName('');
    setFormEmail('');
    setFormCountryCode('+91');
    setFormPhone('');
    setFormSpecializationId(activeSpecializations[0]?.id ?? '');
    setFormClinicDays(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    setFormStartTime('09:00');
    setFormEndTime('17:00');
    setFormClinicId('none');
    setFormStatus('active');
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (doc: AdminDoctorItem) => {
    setEditing(doc);
    setFormName(doc.fullName);
    setFormEmail(doc.email ?? '');
    setFormCountryCode(doc.phoneCountryCode || '+91');
    setFormPhone(doc.phone ?? '');
    const matchedSpecId =
      doc.specializationId ??
      allSpecializations.find((s) => s.name.toLowerCase() === doc.specialization.toLowerCase())?.id ??
      '';
    setFormSpecializationId(matchedSpecId);
    setFormClinicDays(doc.clinicDays && doc.clinicDays.length > 0 ? doc.clinicDays : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    setFormStartTime(doc.clinicStartTime ?? '09:00');
    setFormEndTime(doc.clinicEndTime ?? '17:00');
    setFormClinicId(doc.clinicId ?? 'none');
    setFormStatus(doc.status);
    setFormError(null);
    setModalOpen(true);
  };

  const toggleDay = (day: DayOfWeek) => {
    setFormClinicDays((prev) => {
      if (prev.includes(day)) {
        return prev.filter((d) => d !== day);
      }
      const next = [...prev, day];
      return ALL_DAYS.filter((d) => next.includes(d));
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (formName.trim().length < 2) {
      setFormError('Doctor name must be at least 2 characters.');
      return;
    }
    if (!formEmail.trim() || !formEmail.includes('@')) {
      setFormError('Please enter a valid email address.');
      return;
    }
    const digits = formPhone.replace(/\D/g, '');
    if (digits.length < 6 || digits.length > 15) {
      setFormError('Phone number must contain between 6 and 15 digits.');
      return;
    }
    if (!formSpecializationId) {
      setFormError('Please select a specialization from the master list.');
      return;
    }
    if (formClinicDays.length === 0) {
      setFormError('Select at least one clinic day.');
      return;
    }
    if (!formStartTime || !formEndTime) {
      setFormError('Please specify both clinic start and end time.');
      return;
    }
    if (formEndTime <= formStartTime) {
      setFormError('Clinic end time must be later than start time.');
      return;
    }
    setFormError(null);
    saveMutation.mutate();
  };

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

  // Build specialization options for the modal: all active specializations, plus
  // the doctor's current inactive specialization if editing one.
  const modalSpecializationOptions = (() => {
    const list = [...activeSpecializations];
    if (
      editing?.specializationId &&
      !list.some((s) => s.id === editing.specializationId)
    ) {
      const existingSpec = allSpecializations.find((s) => s.id === editing.specializationId);
      if (existingSpec) {
        list.unshift(existingSpec);
      }
    }
    return list;
  })();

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
                onClick={openCreateModal}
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
                          {doc.fullName}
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
                              onClick={() => openEditModal(doc)}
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

      {/* Add / Edit Doctor Modal */}
      <Dialog
        open={modalOpen}
        onOpenChange={(open) => {
          setModalOpen(open);
          if (!open) setFormError(null);
        }}
      >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-[580px]"
          data-testid="dialog-doctor-form"
        >
          <DialogHeader>
            <DialogTitle className="text-[#172B4D]">
              {editing ? 'Edit Doctor' : 'Add Doctor'}
            </DialogTitle>
            <DialogDescription>
              {editing
                ? 'Update doctor contact details, specialization, clinic schedule, or status.'
                : 'Register a doctor with contact details, active specialization, and clinic schedule.'}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            {formError && (
              <div
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
                data-testid="text-doctor-form-error"
              >
                {formError}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="doctor-name" className="text-xs font-semibold text-[#455E87]">
                  Doctor Name <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="doctor-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Dr. Ananya Sharma"
                  maxLength={160}
                  required
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-name"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="doctor-email" className="text-xs font-semibold text-[#455E87]">
                  Email <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="doctor-email"
                  type="email"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  placeholder="dr.ananya@clinic.in"
                  maxLength={255}
                  required
                  className="h-10 rounded-xl"
                  data-testid="input-doctor-email"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="doctor-phone" className="text-xs font-semibold text-[#455E87]">
                Phone Number <span className="text-rose-500">*</span>
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select value={formCountryCode} onValueChange={setFormCountryCode}>
                  <SelectTrigger
                    className="h-10 w-full shrink-0 rounded-xl sm:w-[160px]"
                    data-testid="select-doctor-country-code"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {COUNTRY_CODES.map((c) => (
                      <SelectItem key={c.code} value={c.code}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  id="doctor-phone"
                  type="tel"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="9876543210"
                  maxLength={20}
                  required
                  className="h-10 flex-1 rounded-xl"
                  data-testid="input-doctor-phone"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="doctor-specialization" className="text-xs font-semibold text-[#455E87]">
                  Specialization <span className="text-rose-500">*</span>
                </Label>
                <Select
                  value={formSpecializationId}
                  onValueChange={setFormSpecializationId}
                >
                  <SelectTrigger
                    id="doctor-specialization"
                    className="h-10 rounded-xl"
                    data-testid="select-doctor-specialization"
                  >
                    <SelectValue placeholder="Select specialization" />
                  </SelectTrigger>
                  <SelectContent>
                    {modalSpecializationOptions.map((spec) => (
                      <SelectItem key={spec.id} value={spec.id}>
                        {spec.name}
                        {spec.status === 'inactive' ? ' (Inactive)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="doctor-clinic" className="text-xs font-semibold text-[#455E87]">
                  Clinic <span className="font-normal text-[#94A3B8]">(optional)</span>
                </Label>
                <Select value={formClinicId} onValueChange={setFormClinicId}>
                  <SelectTrigger
                    id="doctor-clinic"
                    className="h-10 rounded-xl"
                    data-testid="select-doctor-clinic"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No clinic assigned</SelectItem>
                    {clinics.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.clinicName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Clinic Days & Time */}
            <div className="rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs font-semibold text-[#172B4D]">
                  Clinic Days <span className="text-rose-500">*</span>
                </Label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFormClinicDays(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])}
                    className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-[#315CEB] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]"
                  >
                    Mon–Fri
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormClinicDays(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])}
                    className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-[#315CEB] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]"
                  >
                    Mon–Sat
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormClinicDays([...ALL_DAYS])}
                    className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-[#315CEB] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE]"
                  >
                    All Days
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
                {ALL_DAYS.map((day) => {
                  const selected = formClinicDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => toggleDay(day)}
                      data-testid={`toggle-day-${day.toLowerCase()}`}
                      className={`h-9 rounded-lg text-[11px] font-semibold transition-all sm:text-xs ${
                        selected
                          ? 'bg-[#172C83] text-white shadow-sm'
                          : 'bg-white text-[#526B94] ring-1 ring-[#DCE6F7] hover:bg-[#EAF0FE] hover:text-[#172C83]'
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-start-time" className="text-xs font-semibold text-[#455E87]">
                    Start Time <span className="text-rose-500">*</span>
                  </Label>
                  <Input
                    id="doctor-start-time"
                    type="time"
                    value={formStartTime}
                    onChange={(e) => setFormStartTime(e.target.value)}
                    required
                    className="h-10 rounded-xl bg-white"
                    data-testid="input-doctor-start-time"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="doctor-end-time" className="text-xs font-semibold text-[#455E87]">
                    End Time <span className="text-rose-500">*</span>
                  </Label>
                  <Input
                    id="doctor-end-time"
                    type="time"
                    value={formEndTime}
                    onChange={(e) => setFormEndTime(e.target.value)}
                    required
                    className="h-10 rounded-xl bg-white"
                    data-testid="input-doctor-end-time"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="doctor-status" className="text-xs font-semibold text-[#455E87]">
                Status
              </Label>
              <Select value={formStatus} onValueChange={(v) => setFormStatus(v as DoctorStatus)}>
                <SelectTrigger id="doctor-status" className="h-10 rounded-xl" data-testid="select-doctor-status">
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
                data-testid="button-cancel-doctor"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={saveMutation.isPending}
                className="rounded-xl bg-[#172C83] text-white hover:bg-[#10235D]"
                data-testid="button-submit-doctor"
              >
                {saveMutation.isPending
                  ? 'Saving…'
                  : editing
                    ? 'Save Changes'
                    : 'Add Doctor'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DoctorInviteResultDialog
        data={inviteDialog}
        onClose={() => setInviteDialog(null)}
      />
    </div>
  );
}
