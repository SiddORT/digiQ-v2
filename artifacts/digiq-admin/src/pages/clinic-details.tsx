import { useEffect, useMemo, useState } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import { useLocation, useRoute, useSearch } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  Calendar,
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Gauge,
  History,
  ListOrdered,
  Loader2,
  Mail,
  MapPin,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  Stethoscope,
  Ticket,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  EmptyState,
  ErrorState,
  Panel,
  StatusPill,
  TableSkeleton,
  th,
  td,
  type Tone,
} from '@/components/kit';
import { ClinicQrCard } from '@/components/clinic-qr-card';
import {
  ClinicQueueWorkspace,
  type QueueWorkspaceInitialSelection,
} from '@/components/clinic-queue-workspace';
import { DoctorUnavailabilityDialog } from '@/components/doctor-unavailability-dialog';
import {
  QuotaAlertBanner,
  QuotaUsageSection,
  type AssignablePlanOption,
} from '@/components/quota-usage-card';
import { useAdminPermission } from '@/components/app-shell';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import {
  adminClinicDetailsApi,
  createAdminClinicQueueApi,
  createAdminDoctorUnavailabilityApi,
  type AdminClinicDetailsResponse,
} from '@/lib/admin-clinic-details-api';
import { fmtDateTime } from '@/lib/auth';
import type {
  ClinicBranch,
  ClinicDoctor,
  ClinicMeResponse,
  DoctorSlot,
  QueueTokenStatus,
} from '@/lib/clinic-api';
import {
  addDaysIso,
  formatIsoDateShort,
  formatSlotRange,
  getTodayIsoLocal,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

type ActiveTab = 'doctors' | 'queue' | 'history' | 'patients' | 'quota' | 'branches';

const TAB_QUERY_ALIASES: Record<string, ActiveTab> = {
  doctors: 'doctors',
  queue: 'queue',
  history: 'history',
  patients: 'patients',
  quota: 'quota',
  'plan-quota': 'quota',
  branches: 'branches',
};

function parseClinicDetailsTab(search: string): ActiveTab | null {
  const raw = new URLSearchParams(search).get('tab')?.trim().toLowerCase();
  if (!raw) return null;
  return TAB_QUERY_ALIASES[raw] ?? null;
}

const CLINIC_STATUS_TONE: Record<string, Tone> = {
  active: 'active',
  pending: 'warning',
  suspended: 'revoked',
};

const TOKEN_STATUS_TONE: Record<QueueTokenStatus, { label: string; tone: Tone }> = {
  booked: { label: 'Booked', tone: 'info' },
  checked_in: { label: 'Arrived', tone: 'teal' },
  in_consultation: { label: 'In Consult', tone: 'navy' },
  completed: { label: 'Completed', tone: 'success' },
  missed: { label: 'Missed', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'failure' },
  no_show: { label: 'No Show', tone: 'failure' },
};

function fmtTimeShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

function getDoctorBranchSlots(doctor: ClinicDoctor, branchId: string | null): DoctorSlot[] {
  if (branchId && doctor.branchMappings.length > 0) {
    const mapping = doctor.branchMappings.find((m) => m.branchId === branchId);
    if (mapping) return mapping.slots;
  }
  return doctor.slots;
}

function getDoctorBranchUnavailabilities(doctor: ClinicDoctor, branchId: string | null) {
  if (branchId && doctor.branchMappings.length > 0) {
    const mapping = doctor.branchMappings.find((m) => m.branchId === branchId);
    if (mapping) return mapping.upcomingUnavailabilities;
  }
  return doctor.upcomingUnavailabilities;
}

function getDoctorBranchTodayAvailability(doctor: ClinicDoctor, branchId: string | null) {
  if (branchId && doctor.branchMappings.length > 0) {
    const mapping = doctor.branchMappings.find((m) => m.branchId === branchId);
    if (mapping) return mapping.todayAvailability;
  }
  return doctor.todayAvailability;
}

export default function ClinicDetailsPage() {
  const [, params] = useRoute('/clinics/:clinicId');
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canEditClinic = can('clinics', 'edit');
  const canDownloadClinic = can('clinics', 'download');
  const clinicId = params?.clinicId ?? '';

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    () => parseClinicDetailsTab(search) ?? 'doctors',
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [quotaMonth, setQuotaMonth] = useState<string>(() => getTodayIsoLocal().slice(0, 7));

  // Doctor modals
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrDoctor, setQrDoctor] = useState<ClinicDoctor | null>(null);
  const [qrBranch, setQrBranch] = useState<ClinicBranch | null>(null);
  const [unavailDoctor, setUnavailDoctor] = useState<ClinicDoctor | null>(null);

  // Live Queue initial deep-link selection
  const [queueSelection, setQueueSelection] = useState<QueueWorkspaceInitialSelection | null>(null);

  // Token History filters
  const todayIso = useMemo(() => getTodayIsoLocal(), []);
  const [historyDoctorId, setHistoryDoctorId] = useState<string>('all');
  const [historySlotId, setHistorySlotId] = useState<string>('all');
  const [historyStartDate, setHistoryStartDate] = useState<string>(() => addDaysIso(getTodayIsoLocal(), -6));
  const [historyEndDate, setHistoryEndDate] = useState<string>(() => getTodayIsoLocal());
  const [historyStatus, setHistoryStatus] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyPage, setHistoryPage] = useState<number>(1);

  // Patients tab filters + 360 dialog
  const [patientSearch, setPatientSearch] = useState<string>('');
  const [patientPage, setPatientPage] = useState<number>(1);
  const [selectedPatientKey, setSelectedPatientKey] = useState<string | null>(null);
  const [exportingHistory, setExportingHistory] = useState<boolean>(false);
  const [exportingPatients, setExportingPatients] = useState<boolean>(false);

  const queueApi = useMemo(() => createAdminClinicQueueApi(clinicId), [clinicId]);
  const unavailabilityApi = useMemo(() => createAdminDoctorUnavailabilityApi(clinicId), [clinicId]);

  const detailsQuery = useQuery({
    queryKey: ['admin-clinic-details', clinicId],
    queryFn: () => adminClinicDetailsApi.getClinicDetails(clinicId),
    enabled: Boolean(clinicId),
  });

  const clinic = detailsQuery.data?.clinic ?? null;
  const branches = detailsQuery.data?.branches ?? [];
  const doctors = detailsQuery.data?.doctors ?? [];
  const stats = detailsQuery.data?.stats ?? null;
  const isGroup = clinic?.clinicType === 'group';

  const activeBranchId = selectedBranchId === 'all' ? null : selectedBranchId;
  const selectedBranchObj = useMemo(
    () => (activeBranchId ? branches.find((b) => b.id === activeBranchId) ?? null : null),
    [branches, activeBranchId],
  );

  // Sync tab with ?tab= query parameter (e.g. ?tab=plan-quota)
  useEffect(() => {
    const requestedTab = parseClinicDetailsTab(search);
    if (requestedTab) {
      setActiveTab(requestedTab);
    }
  }, [search]);

  // Fall back to doctors if ?tab=branches is requested for an individual clinic
  useEffect(() => {
    if (clinic && !isGroup && activeTab === 'branches') {
      setActiveTab('doctors');
    }
  }, [clinic, isGroup, activeTab]);

  // Reset branch/doctor filters if clinic changes
  useEffect(() => {
    setSelectedBranchId('all');
    setHistoryDoctorId('all');
    setHistorySlotId('all');
    setHistoryPage(1);
    setPatientPage(1);
    setSelectedPatientKey(null);
  }, [clinicId]);

  // Scoped doctors for the active branch
  const scopedDoctors = useMemo(() => {
    if (!isGroup || !activeBranchId) return doctors;
    return doctors.filter((doc) => {
      const mappedIds = doc.branchMappings.map((m) => m.branchId);
      return mappedIds.includes(activeBranchId) || doc.branchId === activeBranchId;
    });
  }, [doctors, isGroup, activeBranchId]);

  // Available slots for the selected doctor in Token History
  const historyDoctorSlots = useMemo(() => {
    if (historyDoctorId === 'all') return [];
    const doc = scopedDoctors.find((d) => d.id === historyDoctorId);
    if (!doc) return [];
    return getDoctorBranchSlots(doc, activeBranchId);
  }, [scopedDoctors, historyDoctorId, activeBranchId]);

  // Token history query
  const historyQuery = useQuery({
    queryKey: [
      'admin-clinic-token-history',
      clinicId,
      activeBranchId,
      historyDoctorId,
      historySlotId,
      historyStartDate,
      historyEndDate,
      historyStatus,
      historySearch,
      historyPage,
    ],
    queryFn: () =>
      adminClinicDetailsApi.getTokenHistory(clinicId, {
        branchId: activeBranchId,
        doctorId: historyDoctorId === 'all' ? null : historyDoctorId,
        slotId: historySlotId === 'all' ? null : historySlotId,
        startDate: historyStartDate,
        endDate: historyEndDate,
        status: historyStatus,
        search: historySearch,
        page: historyPage,
        pageSize: 25,
      }),
    enabled: Boolean(clinicId) && activeTab === 'history',
  });

  // Patients list query
  const patientsQuery = useQuery({
    queryKey: ['admin-clinic-patients', clinicId, activeBranchId, patientSearch, patientPage],
    queryFn: () =>
      adminClinicDetailsApi.listPatients(clinicId, {
        branchId: activeBranchId,
        search: patientSearch,
        page: patientPage,
        pageSize: 25,
      }),
    enabled: Boolean(clinicId) && activeTab === 'patients',
  });

  // Patient 360 query
  const patient360Query = useQuery({
    queryKey: ['admin-clinic-patient-360', clinicId, selectedPatientKey, activeBranchId],
    queryFn: () =>
      adminClinicDetailsApi.getPatient360(clinicId, selectedPatientKey!, activeBranchId),
    enabled: Boolean(clinicId && selectedPatientKey),
  });

  // Monthly SMS/Email quota usage query
  const quotaUsageQuery = useQuery({
    queryKey: ['admin-clinic-quota-usage', clinicId, quotaMonth],
    queryFn: () => adminClinicDetailsApi.getQuotaUsage(clinicId, quotaMonth),
    enabled: Boolean(clinicId) && activeTab === 'quota',
  });

  // Available subscription plans (for Super Admin plan assignment)
  const plansListQuery = useQuery({
    queryKey: ['admin-assignable-plans'],
    queryFn: async (): Promise<AssignablePlanOption[]> => {
      const res = await fetch(`${import.meta.env.BASE_URL}api/plans`, {
        credentials: 'include',
      });
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data?.items) ? data.items : [];
    },
    enabled: Boolean(clinicId) && activeTab === 'quota' && canEditClinic,
  });

  const activeQuotaUsage =
    activeTab === 'quota'
      ? quotaUsageQuery.data ?? detailsQuery.data?.quotaUsage
      : detailsQuery.data?.quotaUsage;

  // Synthetic ClinicMeResponse for ClinicQueueWorkspace
  const syntheticClinicMe: ClinicMeResponse | null = useMemo(() => {
    if (!clinic || !stats) return null;
    return {
      clinic,
      sessionScope: 'clinic',
      branch: null,
      csrfToken: '',
      sessionExpiresAt: null,
      shareUrl: detailsQuery.data?.shareUrl ?? '',
      stats: {
        doctorCount: stats.doctorCount,
        activeDoctorCount: stats.activeDoctorCount,
        branchCount: stats.branchCount,
        activeBranchCount: stats.activeBranchCount,
      },
    };
  }, [clinic, stats, detailsQuery.data?.shareUrl]);

  function handleBranchSelect(nextBranchId: string) {
    setSelectedBranchId(nextBranchId);
    setHistoryDoctorId('all');
    setHistorySlotId('all');
    setHistoryPage(1);
    setPatientPage(1);
    if (nextBranchId !== 'all') {
      setQueueSelection((prev) => ({
        branchId: nextBranchId,
        doctorId: prev?.doctorId ?? null,
        date: prev?.date ?? todayIso,
        slotId: null,
        selectionKey: Date.now(),
      }));
    }
  }

  function handleDoctorUpdated(updated: ClinicDoctor) {
    queryClient.setQueryData<AdminClinicDetailsResponse>(
      ['admin-clinic-details', clinicId],
      (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          doctors: prev.doctors.map((d) => (d.id === updated.id ? updated : d)),
        };
      },
    );
    setUnavailDoctor((prev) => (prev && prev.id === updated.id ? updated : prev));
  }

  function openDoctorQr(doctor: ClinicDoctor | null, branchOverride?: ClinicBranch | null) {
    setQrDoctor(doctor);
    setQrBranch(branchOverride ?? selectedBranchObj);
    setQrModalOpen(true);
  }

  function jumpToSlotHistory(doctorId: string, slotId?: string) {
    setHistoryDoctorId(doctorId);
    setHistorySlotId(slotId ?? 'all');
    setHistoryPage(1);
    setActiveTab('history');
  }

  function jumpToLiveQueue(doctorId: string, slotId?: string | null) {
    setQueueSelection({
      branchId: activeBranchId,
      doctorId,
      date: todayIso,
      slotId: slotId ?? null,
      selectionKey: Date.now(),
    });
    setActiveTab('queue');
  }

  function applyHistoryDatePreset(daysBack: number) {
    const end = getTodayIsoLocal();
    const start = daysBack === 0 ? end : addDaysIso(end, -daysBack);
    setHistoryStartDate(start);
    setHistoryEndDate(end);
    setHistoryPage(1);
  }

  async function handleExportTokenHistory() {
    if (!clinicId || exportingHistory) return;
    setExportingHistory(true);
    try {
      const filename = await adminClinicDetailsApi.exportTokenHistoryCsv(
        clinicId,
        {
          branchId: activeBranchId,
          doctorId: historyDoctorId === 'all' ? null : historyDoctorId,
          slotId: historySlotId === 'all' ? null : historySlotId,
          startDate: historyStartDate,
          endDate: historyEndDate,
          status: historyStatus,
          search: historySearch,
        },
        `${clinic?.slug || 'clinic'}-token-history-${historyStartDate}-to-${historyEndDate}.csv`,
      );
      toast({
        title: 'Token history exported',
        description: `Downloaded ${filename}.`,
      });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err instanceof Error ? err.message : 'Unable to export token history CSV.',
        variant: 'destructive',
      });
    } finally {
      setExportingHistory(false);
    }
  }

  async function handleExportPatients() {
    if (!clinicId || exportingPatients) return;
    setExportingPatients(true);
    try {
      const filename = await adminClinicDetailsApi.exportPatientsCsv(
        clinicId,
        {
          branchId: activeBranchId,
          search: patientSearch,
        },
        `${clinic?.slug || 'clinic'}-patients-${todayIso}.csv`,
      );
      toast({
        title: 'Patients exported',
        description: `Downloaded ${filename}.`,
      });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err instanceof Error ? err.message : 'Unable to export patients CSV.',
        variant: 'destructive',
      });
    } finally {
      setExportingPatients(false);
    }
  }

  if (detailsQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setLocation('/clinics')}
            className="h-8 rounded-lg text-xs"
          >
            <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
            Clinics
          </Button>
        </div>
        <Panel>
          <TableSkeleton rows={6} cols={4} />
        </Panel>
      </div>
    );
  }

  if (detailsQuery.isError || !clinic || !stats) {
    return (
      <div className="space-y-4">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setLocation('/clinics')}
          className="h-8 rounded-lg text-xs"
        >
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
          Back to Clinics
        </Button>
        <Panel>
          <ErrorState
            message={
              detailsQuery.error instanceof Error
                ? detailsQuery.error.message
                : 'Unable to load clinic details.'
            }
            onRetry={() => detailsQuery.refetch()}
          />
        </Panel>
      </div>
    );
  }

  const locationLine = [clinic.city, clinic.state, clinic.pincode].filter(Boolean).join(', ');
  const historyTotalPages = historyQuery.data
    ? Math.max(1, Math.ceil(historyQuery.data.total / historyQuery.data.pageSize))
    : 1;
  const patientsTotalPages = patientsQuery.data
    ? Math.max(1, Math.ceil(patientsQuery.data.total / patientsQuery.data.pageSize))
    : 1;

  const quotaAlertCount = detailsQuery.data?.quotaUsage?.activeAlerts?.length ?? 0;

  const tabs: { id: ActiveTab; label: string; count?: number; icon: typeof Stethoscope }[] = [
    { id: 'doctors', label: 'Doctors & Slots', count: scopedDoctors.length, icon: Stethoscope },
    { id: 'queue', label: 'Live Queue', icon: ListOrdered },
    { id: 'history', label: 'Token History', icon: History },
    { id: 'patients', label: 'Patients', count: stats.uniquePatients, icon: Users },
    {
      id: 'quota',
      label: 'Plan & Quota',
      count: quotaAlertCount > 0 ? quotaAlertCount : undefined,
      icon: Gauge,
    },
    ...(isGroup
      ? [{ id: 'branches' as const, label: 'Branches', count: branches.length, icon: Building2 }]
      : []),
  ];

  return (
    <div className="space-y-4" data-testid="page-clinic-details">
      {/* Compact Header */}
      <div className="glass-card px-4 py-3.5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLocation('/clinics')}
              className="mt-0.5 h-8 shrink-0 rounded-lg border-[#DCE6F7] px-2.5 text-xs text-[#4A5975]"
              data-testid="button-back-clinics"
            >
              <ArrowLeft className="mr-1 h-3.5 w-3.5" />
              Clinics
            </Button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  className="truncate text-lg font-extrabold tracking-tight text-[#172B4D] sm:text-xl"
                  data-testid="text-clinic-details-title"
                >
                  {clinic.clinicName}
                </h1>
                <StatusPill tone={CLINIC_STATUS_TONE[clinic.status] ?? 'info'}>
                  {clinic.status}
                </StatusPill>
                <StatusPill tone={isGroup ? 'navy' : 'teal'} dot={false}>
                  {isGroup ? 'Group Clinic' : 'Individual'}
                </StatusPill>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                <span className="font-mono text-[11px] text-[#315CEB]">/c/{clinic.slug}</span>
                {locationLine && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3 w-3 text-[#718096]" />
                    {locationLine}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 font-mono">
                  <Phone className="h-3 w-3 text-[#718096]" />
                  {clinic.phone}
                </span>
                {clinic.email && (
                  <span className="inline-flex items-center gap-1">
                    <Mail className="h-3 w-3 text-[#718096]" />
                    {clinic.email}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openDoctorQr(null)}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172C83]"
              data-testid="button-clinic-qr"
            >
              <QrCode className="mr-1.5 h-3.5 w-3.5" />
              Clinic QR
            </Button>
            {detailsQuery.data?.shareUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                asChild
                className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#4A5975]"
              >
                <a
                  href={`/c/${clinic.slug}${activeBranchId ? `?branch=${activeBranchId}` : ''}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Public Page
                </a>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                detailsQuery.refetch();
                if (activeTab === 'history') historyQuery.refetch();
                if (activeTab === 'patients') patientsQuery.refetch();
              }}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs text-[#4A5975]"
              data-testid="button-refresh-clinic-details"
            >
              <RefreshCw
                className={cn(
                  'h-3.5 w-3.5',
                  (detailsQuery.isFetching || historyQuery.isFetching || patientsQuery.isFetching) &&
                    'animate-spin',
                )}
              />
            </Button>
          </div>
        </div>

        {/* Compact KPI strip */}
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#E6ECF7] pt-3 sm:grid-cols-3 lg:grid-cols-6">
          {isGroup && (
            <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
              <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                Branches
              </div>
              <div className="mt-0.5 font-mono text-base font-bold text-[#172B4D]">
                {stats.activeBranchCount}
                <span className="text-xs font-normal text-[#718096]">/{stats.branchCount}</span>
              </div>
            </div>
          )}
          <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
              Doctors
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-[#172B4D]">
              {stats.activeDoctorCount}
              <span className="text-xs font-normal text-[#718096]">/{stats.doctorCount}</span>
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
              Weekly Slots
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-[#172B4D]">
              {stats.totalSlots}
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
              Today Tokens
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-[#315CEB]">
              {stats.todayBookings}
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
              Total Tokens
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-[#172B4D]">
              {stats.totalBookings}
            </div>
          </div>
          <div className="rounded-lg bg-[#F8FAFE] px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
              Patients
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-[#0B8E9B]">
              {stats.uniquePatients}
            </div>
          </div>
        </div>
      </div>

      {/* Group Branch Scope Bar */}
      {isGroup && branches.length > 0 && (
        <div
          className="glass-card flex flex-wrap items-center gap-1.5 px-3.5 py-2.5"
          data-testid="branch-scope-bar"
        >
          <span className="mr-1 inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
            <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
            Branch:
          </span>
          <button
            type="button"
            onClick={() => handleBranchSelect('all')}
            className={cn(
              'rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors',
              selectedBranchId === 'all'
                ? 'bg-[#172C83] text-white'
                : 'bg-[#F1F5FB] text-[#4A5975] hover:bg-[#E4ECF9]',
            )}
            data-testid="branch-chip-all"
          >
            All Branches ({branches.length})
          </button>
          {branches.map((branch) => {
            const active = selectedBranchId === branch.id;
            return (
              <button
                key={branch.id}
                type="button"
                onClick={() => handleBranchSelect(branch.id)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors',
                  active
                    ? 'bg-[#315CEB] text-white'
                    : 'bg-[#F1F5FB] text-[#172B4D] hover:bg-[#E4ECF9]',
                )}
                data-testid={`branch-chip-${branch.id}`}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    branch.status === 'active'
                      ? active
                        ? 'bg-emerald-300'
                        : 'bg-emerald-500'
                      : 'bg-slate-400',
                  )}
                />
                <span>{branch.branchName}</span>
                {branch.city && (
                  <span className={cn('text-[11px]', active ? 'text-white/80' : 'text-[#718096]')}>
                    · {branch.city}
                  </span>
                )}
                <span
                  className={cn(
                    'rounded px-1 text-[10px] font-mono',
                    active ? 'bg-white/20 text-white' : 'bg-white text-[#5F6F86]',
                  )}
                >
                  {branch.doctorCount}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Compact Tab Navigation */}
      {activeTab !== 'quota' && (
        <QuotaAlertBanner
          quotaUsage={detailsQuery.data?.quotaUsage}
          onOpenDetails={() => setActiveTab('quota')}
        />
      )}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#DCE6F7] pb-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-all',
                active
                  ? 'bg-[#172C83] text-white shadow-sm'
                  : 'bg-white/80 text-[#4A5975] ring-1 ring-[#DCE6F7] hover:bg-[#EEF4FF] hover:text-[#172C83]',
              )}
              data-testid={`tab-clinic-${tab.id}`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 font-mono text-[10px]',
                    active ? 'bg-white/20 text-white' : 'bg-[#EEF4FF] text-[#315CEB]',
                  )}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Doctors & Slots */}
      {activeTab === 'doctors' && (
        <div className="space-y-3" data-testid="section-clinic-doctors">
          {scopedDoctors.length === 0 ? (
            <Panel>
              <EmptyState
                icon={<Stethoscope className="h-5 w-5" />}
                title="No doctors found"
                description={
                  selectedBranchObj
                    ? `No doctors are mapped to ${selectedBranchObj.branchName}.`
                    : 'This clinic has not added any doctors yet.'
                }
              />
            </Panel>
          ) : (
            <div className="grid gap-3">
              {scopedDoctors.map((doctor) => {
                const slots = getDoctorBranchSlots(doctor, activeBranchId);
                const unavails = getDoctorBranchUnavailabilities(doctor, activeBranchId);
                const todayAvail = getDoctorBranchTodayAvailability(doctor, activeBranchId);
                const slotsByDay = slots.reduce<Record<string, DoctorSlot[]>>((acc, s) => {
                  (acc[s.dayOfWeek] ||= []).push(s);
                  return acc;
                }, {});

                return (
                  <div
                    key={doctor.id}
                    className="glass-card p-4"
                    data-testid={`clinic-doctor-card-${doctor.id}`}
                  >
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-extrabold text-[#172B4D]">
                            {formatDoctorName(doctor)}
                          </h3>
                          <span className="rounded-md bg-[#EEF4FF] px-2 py-0.5 text-[11px] font-semibold text-[#315CEB]">
                            {doctor.specialization}
                          </span>
                          <StatusPill tone={doctor.status === 'active' ? 'active' : 'expired'}>
                            {doctor.status}
                          </StatusPill>
                          <StatusPill
                            tone={
                              todayAvail.status === 'available'
                                ? 'teal'
                                : todayAvail.status === 'off_today'
                                  ? 'expired'
                                  : 'warning'
                            }
                            dot={false}
                          >
                            {todayAvail.label}
                          </StatusPill>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                          {doctor.qualification && <span>{doctor.qualification}</span>}
                          {doctor.consultationFee !== null && (
                            <span className="font-mono">₹{doctor.consultationFee}</span>
                          )}
                          {doctor.avgConsultationMinutes && (
                            <span>{doctor.avgConsultationMinutes} min/patient</span>
                          )}
                          {doctor.phone && <span className="font-mono">{doctor.phone}</span>}
                          {isGroup && doctor.branchMappings.length > 0 && (
                            <span className="inline-flex flex-wrap items-center gap-1">
                              {doctor.branchMappings.map((m) => (
                                <span
                                  key={m.branchId}
                                  className="rounded bg-[#F1F5FB] px-1.5 py-0.5 text-[10px] font-semibold text-[#172C83]"
                                >
                                  {m.branchName}
                                </span>
                              ))}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Compact doctor actions */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openDoctorQr(doctor)}
                          className="h-7 rounded-lg border-[#DCE6F7] px-2 text-[11px] font-semibold text-[#172C83]"
                          data-testid={`button-doctor-qr-${doctor.id}`}
                        >
                          <QrCode className="mr-1 h-3 w-3" />
                          QR
                        </Button>
                        {canEditClinic && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setUnavailDoctor(doctor)}
                            className="h-7 rounded-lg border-rose-200 px-2 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                            data-testid={`button-doctor-unavail-${doctor.id}`}
                          >
                            <CalendarOff className="mr-1 h-3 w-3" />
                            Unavailability{unavails.length > 0 ? ` (${unavails.length})` : ''}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => jumpToSlotHistory(doctor.id)}
                          className="h-7 rounded-lg border-[#DCE6F7] px-2 text-[11px] font-semibold text-[#4A5975]"
                          data-testid={`button-doctor-history-${doctor.id}`}
                        >
                          <History className="mr-1 h-3 w-3" />
                          History
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => jumpToLiveQueue(doctor.id)}
                          className="h-7 rounded-lg bg-[#315CEB] px-2.5 text-[11px] font-semibold text-white hover:bg-[#172C83]"
                          data-testid={`button-doctor-queue-${doctor.id}`}
                        >
                          <ListOrdered className="mr-1 h-3 w-3" />
                          Live Queue
                        </Button>
                      </div>
                    </div>

                    {/* Slots compact grid */}
                    <div className="mt-3 border-t border-[#E6ECF7] pt-2.5">
                      {slots.length === 0 ? (
                        <div className="text-xs text-[#718096]">No consultation slots configured.</div>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(slotsByDay).map(([day, daySlots]) =>
                            daySlots.map((slot) => (
                              <div
                                key={slot.id}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#DCE6F7] bg-[#F8FAFE] px-2 py-1 text-[11px]"
                              >
                                <span className="font-bold text-[#172C83]">{day}</span>
                                <span className="font-mono text-[#172B4D]">
                                  {formatSlotRange(slot.startTime, slot.endTime)}
                                </span>
                                {slot.label && (
                                  <span className="text-[#718096]">· {slot.label}</span>
                                )}
                                <button
                                  type="button"
                                  title="Open slot token history"
                                  onClick={() => jumpToSlotHistory(doctor.id, slot.id)}
                                  className="ml-1 rounded px-1 py-0.5 text-[10px] font-semibold text-[#315CEB] hover:bg-[#EAF0FE]"
                                  data-testid={`button-slot-history-${slot.id}`}
                                >
                                  History
                                </button>
                                <button
                                  type="button"
                                  title="Open live queue for slot"
                                  onClick={() => jumpToLiveQueue(doctor.id, slot.id)}
                                  className="rounded px-1 py-0.5 text-[10px] font-semibold text-[#0B8E9B] hover:bg-[#E3F8FA]"
                                  data-testid={`button-slot-queue-${slot.id}`}
                                >
                                  Queue
                                </button>
                              </div>
                            )),
                          )}
                        </div>
                      )}

                      {unavails.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600">
                            Upcoming Off:
                          </span>
                          {unavails.slice(0, 5).map((u) => (
                            <span
                              key={u.id}
                              className="inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200"
                            >
                              {formatIsoDateShort(u.date)}
                              {u.isFullDay
                                ? ' · Full Day'
                                : u.slotStartTime && u.slotEndTime
                                  ? ` · ${formatSlotRange(u.slotStartTime, u.slotEndTime)}`
                                  : ''}
                              {u.reason ? ` (${u.reason})` : ''}
                            </span>
                          ))}
                          {unavails.length > 5 && canEditClinic && (
                            <button
                              type="button"
                              onClick={() => setUnavailDoctor(doctor)}
                              className="text-[11px] font-semibold text-rose-700 underline"
                            >
                              +{unavails.length - 5} more
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Live Queue (reuses ClinicQueueWorkspace with Super Admin API adapter) */}
      {activeTab === 'queue' && syntheticClinicMe && (
        <div data-testid="section-clinic-live-queue">
          <ClinicQueueWorkspace
            me={syntheticClinicMe}
            doctors={doctors}
            branches={branches}
            initialSelection={queueSelection}
            api={queueApi}
            canEdit={canEditClinic}
          />
        </div>
      )}

      {/* TAB 3: Per-Slot Token History */}
      {activeTab === 'history' && (
        <Panel
          title="Per-Slot Token History"
          bodyClass="p-0"
          actions={
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyHistoryDatePreset(0)}
                  className="h-7 rounded-lg px-2 text-[11px]"
                >
                  Today
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyHistoryDatePreset(6)}
                  className="h-7 rounded-lg px-2 text-[11px]"
                >
                  7D
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => applyHistoryDatePreset(29)}
                  className="h-7 rounded-lg px-2 text-[11px]"
                >
                  30D
                </Button>
              </div>
              {canDownloadClinic && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleExportTokenHistory}
                  disabled={
                    exportingHistory ||
                    historyQuery.isLoading ||
                    (historyQuery.data?.total ?? 0) === 0
                  }
                  className="h-7 rounded-lg border-[#DCE6F7] px-2.5 text-[11px] font-semibold text-[#172C83] hover:bg-[#EEF4FF]"
                  data-testid="button-export-token-history-csv"
                >
                  {exportingHistory ? (
                    <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="mr-1.5 h-3 w-3" />
                  )}
                  Export CSV
                </Button>
              )}
            </div>
          }
        >
          {/* Compact Filters */}
          <div className="grid gap-2 border-b border-[#E6ECF7] bg-[#F8FAFE]/70 p-3 sm:grid-cols-2 lg:grid-cols-6">
            <Select
              value={historyDoctorId}
              onValueChange={(v) => {
                setHistoryDoctorId(v);
                setHistorySlotId('all');
                setHistoryPage(1);
              }}
            >
              <SelectTrigger className="h-8 rounded-lg bg-white text-xs" data-testid="select-history-doctor">
                <SelectValue placeholder="All Doctors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Doctors</SelectItem>
                {scopedDoctors.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={historySlotId}
              onValueChange={(v) => {
                setHistorySlotId(v);
                setHistoryPage(1);
              }}
              disabled={historyDoctorId === 'all' || historyDoctorSlots.length === 0}
            >
              <SelectTrigger className="h-8 rounded-lg bg-white text-xs" data-testid="select-history-slot">
                <SelectValue placeholder="All Slots" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Slots</SelectItem>
                {historyDoctorSlots.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.dayOfWeek} · {formatSlotRange(s.startTime, s.endTime)}
                    {s.label ? ` (${s.label})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              type="date"
              value={historyStartDate}
              onChange={(e) => {
                setHistoryStartDate(e.target.value);
                setHistoryPage(1);
              }}
              className="h-8 rounded-lg bg-white text-xs"
              data-testid="input-history-start-date"
            />

            <Input
              type="date"
              value={historyEndDate}
              min={historyStartDate}
              onChange={(e) => {
                setHistoryEndDate(e.target.value);
                setHistoryPage(1);
              }}
              className="h-8 rounded-lg bg-white text-xs"
              data-testid="input-history-end-date"
            />

            <Select
              value={historyStatus}
              onValueChange={(v) => {
                setHistoryStatus(v);
                setHistoryPage(1);
              }}
            >
              <SelectTrigger className="h-8 rounded-lg bg-white text-xs" data-testid="select-history-status">
                <SelectValue placeholder="All Statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="booked">Booked</SelectItem>
                <SelectItem value="checked_in">Arrived</SelectItem>
                <SelectItem value="in_consultation">In Consultation</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="missed">Missed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#718096]" />
              <Input
                value={historySearch}
                onChange={(e) => {
                  setHistorySearch(e.target.value);
                  setHistoryPage(1);
                }}
                placeholder="Token, name, phone..."
                className="h-8 rounded-lg bg-white pl-8 text-xs"
                data-testid="input-history-search"
              />
            </div>
          </div>

          {/* Summary Bar */}
          {historyQuery.data && (
            <div className="flex flex-wrap items-center gap-3 border-b border-[#E6ECF7] px-4 py-2 text-xs text-[#4A5975]">
              <span>
                Total: <strong className="font-mono text-[#172B4D]">{historyQuery.data.summary.total}</strong>
              </span>
              <span>
                Completed: <strong className="font-mono text-emerald-700">{historyQuery.data.summary.completed}</strong>
              </span>
              <span>
                Waiting: <strong className="font-mono text-[#315CEB]">{historyQuery.data.summary.waiting}</strong>
              </span>
              <span>
                In Consult: <strong className="font-mono text-[#172C83]">{historyQuery.data.summary.inConsultation}</strong>
              </span>
              <span>
                Missed: <strong className="font-mono text-amber-700">{historyQuery.data.summary.missed}</strong>
              </span>
              <span>
                Cancelled: <strong className="font-mono text-rose-700">{historyQuery.data.summary.cancelled}</strong>
              </span>
            </div>
          )}

          {historyQuery.isLoading ? (
            <TableSkeleton rows={5} cols={7} />
          ) : historyQuery.isError ? (
            <ErrorState
              message={
                historyQuery.error instanceof Error
                  ? historyQuery.error.message
                  : 'Failed to load token history.'
              }
              onRetry={() => historyQuery.refetch()}
            />
          ) : !historyQuery.data || historyQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Ticket className="h-5 w-5" />}
              title="No tokens in this range"
              description="Try widening the date range or clearing filters."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left" data-testid="table-token-history">
                  <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                    <tr>
                      <th className={th}>Date</th>
                      <th className={th}>Token</th>
                      <th className={th}>Doctor & Slot</th>
                      {isGroup && <th className={th}>Branch</th>}
                      <th className={th}>Patient</th>
                      <th className={th}>Source</th>
                      <th className={th}>Status</th>
                      <th className={th}>Timestamps</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2F8]">
                    {historyQuery.data.items.map((row) => {
                      const statusMeta = TOKEN_STATUS_TONE[row.status] ?? {
                        label: row.status,
                        tone: 'info' as Tone,
                      };
                      const patientKey = row.patientId ?? `phone:${row.patientPhone}`;
                      return (
                        <tr key={row.id} className="hover:bg-[#F8FAFE]/70">
                          <td className={cn(td, 'whitespace-nowrap font-mono text-xs')}>
                            {formatIsoDateShort(row.bookingDate)}
                          </td>
                          <td className={cn(td, 'whitespace-nowrap')}>
                            <div className="font-mono text-xs font-bold text-[#172C83]">
                              #{row.tokenNumber} · {row.tokenCode}
                            </div>
                            <div className="text-[11px] text-[#718096]">
                              Est. {row.tentativeTimeDisplay}
                            </div>
                          </td>
                          <td className={td}>
                            <div className="text-xs font-semibold text-[#172B4D]">
                              {row.doctorName}
                            </div>
                            <div className="font-mono text-[11px] text-[#5F6F86]">
                              {formatSlotRange(row.slotStartTime, row.slotEndTime)}
                              {row.slotLabel ? ` · ${row.slotLabel}` : ''}
                            </div>
                          </td>
                          {isGroup && (
                            <td className={cn(td, 'text-xs text-[#4A5975]')}>
                              {row.branchName || '—'}
                            </td>
                          )}
                          <td className={td}>
                            <button
                              type="button"
                              onClick={() => setSelectedPatientKey(patientKey)}
                              className="text-left hover:underline"
                            >
                              <div className="text-xs font-semibold text-[#315CEB]">
                                {row.patientName}
                              </div>
                              <div className="font-mono text-[11px] text-[#5F6F86]">
                                {row.patientPhone}
                              </div>
                            </button>
                          </td>
                          <td className={cn(td, 'whitespace-nowrap text-xs text-[#4A5975]')}>
                            {row.bookingSourceLabel}
                          </td>
                          <td className={cn(td, 'whitespace-nowrap')}>
                            <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
                          </td>
                          <td className={cn(td, 'whitespace-nowrap text-[11px] text-[#5F6F86]')}>
                            <div>Booked: {fmtTimeShort(row.createdAt)}</div>
                            {row.checkedInAt && <div>Arrived: {fmtTimeShort(row.checkedInAt)}</div>}
                            {row.consultationStartedAt && (
                              <div>Started: {fmtTimeShort(row.consultationStartedAt)}</div>
                            )}
                            {row.completedAt && (
                              <div className="text-emerald-700">
                                Done: {fmtTimeShort(row.completedAt)}
                              </div>
                            )}
                            {row.cancelledAt && (
                              <div className="text-rose-700">
                                Cancelled: {fmtTimeShort(row.cancelledAt)}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {historyTotalPages > 1 && (
                <div className="flex items-center justify-between border-t border-[#E6ECF7] px-4 py-2.5 text-xs text-[#5F6F86]">
                  <span>
                    Page {historyPage} of {historyTotalPages} ({historyQuery.data.total} tokens)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={historyPage <= 1}
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      className="h-7 rounded-lg px-2 text-xs"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={historyPage >= historyTotalPages}
                      onClick={() => setHistoryPage((p) => p + 1)}
                      className="h-7 rounded-lg px-2 text-xs"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </Panel>
      )}

      {/* TAB 4: Patients List + 360 View */}
      {activeTab === 'patients' && (
        <Panel
          title="Clinic Patients"
          bodyClass="p-0"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-64">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#718096]" />
                <Input
                  value={patientSearch}
                  onChange={(e) => {
                    setPatientSearch(e.target.value);
                    setPatientPage(1);
                  }}
                  placeholder="Search name, phone, email..."
                  className="h-8 rounded-lg bg-white pl-8 pr-7 text-xs"
                  data-testid="input-clinic-patient-search"
                />
                {patientSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setPatientSearch('');
                      setPatientPage(1);
                    }}
                    className="absolute right-2 top-2 text-[#718096] hover:text-[#172B4D]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {canDownloadClinic && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleExportPatients}
                  disabled={
                    exportingPatients ||
                    patientsQuery.isLoading ||
                    (patientsQuery.data?.total ?? 0) === 0
                  }
                  className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#EEF4FF]"
                  data-testid="button-export-patients-csv"
                >
                  {exportingPatients ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Export CSV
                </Button>
              )}
            </div>
          }
        >
          {patientsQuery.isLoading ? (
            <TableSkeleton rows={5} cols={6} />
          ) : patientsQuery.isError ? (
            <ErrorState
              message={
                patientsQuery.error instanceof Error
                  ? patientsQuery.error.message
                  : 'Failed to load clinic patients.'
              }
              onRetry={() => patientsQuery.refetch()}
            />
          ) : !patientsQuery.data || patientsQuery.data.items.length === 0 ? (
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title="No patients found"
              description="Patients appear here once they book a token at this clinic."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left" data-testid="table-clinic-patients">
                  <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                    <tr>
                      <th className={th}>Patient</th>
                      <th className={th}>Account</th>
                      <th className={th}>First Booked</th>
                      <th className={th}>Last Login</th>
                      <th className={th}>Tokens</th>
                      <th className={th}>Doctors</th>
                      <th className={cn(th, 'text-right')}>Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EEF2F8]">
                    {patientsQuery.data.items.map((p) => (
                      <tr
                        key={p.patientKey}
                        className="cursor-pointer hover:bg-[#F8FAFE]/70"
                        onClick={() => setSelectedPatientKey(p.patientKey)}
                        data-testid={`clinic-patient-row-${p.patientKey}`}
                      >
                        <td className={td}>
                          <div className="text-xs font-bold text-[#172B4D]">{p.fullName}</div>
                          <div className="font-mono text-[11px] text-[#5F6F86]">
                            {p.phone}
                            {p.age ? ` · ${p.age}y` : ''}
                            {p.gender ? ` · ${p.gender}` : ''}
                          </div>
                        </td>
                        <td className={cn(td, 'whitespace-nowrap')}>
                          <StatusPill tone={p.hasAccount ? 'teal' : 'expired'} dot={false}>
                            {p.hasAccount ? 'Registered' : 'Guest'}
                          </StatusPill>
                        </td>
                        <td className={cn(td, 'whitespace-nowrap text-xs text-[#4A5975]')}>
                          {fmtDateTime(p.firstBookedAt)}
                        </td>
                        <td className={cn(td, 'whitespace-nowrap text-xs text-[#4A5975]')}>
                          {p.lastLoginAt ? fmtDateTime(p.lastLoginAt) : '—'}
                        </td>
                        <td className={cn(td, 'whitespace-nowrap')}>
                          <div className="font-mono text-xs font-bold text-[#172B4D]">
                            {p.totalBookings} total
                          </div>
                          <div className="text-[11px] text-[#5F6F86]">
                            {p.completedBookings} done · {p.activeBookings} active
                            {p.cancelledBookings > 0 ? ` · ${p.cancelledBookings} cancelled` : ''}
                          </div>
                        </td>
                        <td className={cn(td, 'max-w-[200px] truncate text-xs text-[#4A5975]')}>
                          {p.doctorsVisited.join(', ') || '—'}
                        </td>
                        <td className={cn(td, 'whitespace-nowrap text-right')}>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedPatientKey(p.patientKey);
                            }}
                            className="h-7 rounded-lg border-[#DCE6F7] px-2.5 text-[11px] font-semibold text-[#315CEB]"
                            data-testid={`button-patient-360-${p.patientKey}`}
                          >
                            360° View
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {patientsTotalPages > 1 && (
                <div className="flex items-center justify-between border-t border-[#E6ECF7] px-4 py-2.5 text-xs text-[#5F6F86]">
                  <span>
                    Page {patientPage} of {patientsTotalPages} ({patientsQuery.data.total} patients)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={patientPage <= 1}
                      onClick={() => setPatientPage((p) => Math.max(1, p - 1))}
                      className="h-7 rounded-lg px-2 text-xs"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={patientPage >= patientsTotalPages}
                      onClick={() => setPatientPage((p) => p + 1)}
                      className="h-7 rounded-lg px-2 text-xs"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </Panel>
      )}

      {/* TAB 5: Branches (Group Clinics) */}
      {activeTab === 'branches' && isGroup && (
        <Panel title="Group Branches" bodyClass="p-0">
          {branches.length === 0 ? (
            <EmptyState
              icon={<Building2 className="h-5 w-5" />}
              title="No branches configured"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left" data-testid="table-clinic-branches">
                <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                  <tr>
                    <th className={th}>Branch</th>
                    <th className={th}>Location</th>
                    <th className={th}>Contact</th>
                    <th className={th}>Doctors</th>
                    <th className={th}>Portal Login</th>
                    <th className={th}>Status</th>
                    <th className={cn(th, 'text-right')}>Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F8]">
                  {branches.map((b) => (
                    <tr key={b.id} className="hover:bg-[#F8FAFE]/70">
                      <td className={td}>
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold text-[#172B4D]">{b.branchName}</span>
                          {b.isPrimary && (
                            <span className="rounded bg-[#EAF0FE] px-1.5 py-0.5 text-[10px] font-bold text-[#315CEB]">
                              Primary
                            </span>
                          )}
                        </div>
                        {b.branchCode && (
                          <div className="font-mono text-[11px] text-[#718096]">{b.branchCode}</div>
                        )}
                      </td>
                      <td className={td}>
                        <div className="text-xs text-[#172B4D]">
                          {[b.city, b.state].filter(Boolean).join(', ')}
                        </div>
                        <div className="text-[11px] text-[#718096]">
                          {b.addressLine1} {b.pincode ? `· ${b.pincode}` : ''}
                        </div>
                      </td>
                      <td className={td}>
                        <div className="font-mono text-xs text-[#172B4D]">{b.phone || '—'}</div>
                        {b.email && <div className="text-[11px] text-[#718096]">{b.email}</div>}
                      </td>
                      <td className={cn(td, 'font-mono text-xs font-bold text-[#172B4D]')}>
                        {b.doctorCount}
                      </td>
                      <td className={td}>
                        <div className="text-xs text-[#172B4D]">
                          {b.loginEnabled && b.loginId ? b.loginId : 'Disabled'}
                        </div>
                        {b.lastLoginAt && (
                          <div className="text-[11px] text-[#718096]">
                            Last: {fmtDateTime(b.lastLoginAt)}
                          </div>
                        )}
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <StatusPill tone={b.status === 'active' ? 'active' : 'expired'}>
                          {b.status}
                        </StatusPill>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap text-right')}>
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => openDoctorQr(null, b)}
                            className="h-7 rounded-lg border-[#DCE6F7] px-2 text-[11px]"
                          >
                            <QrCode className="mr-1 h-3 w-3" />
                            QR
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => {
                              handleBranchSelect(b.id);
                              setActiveTab('doctors');
                            }}
                            className="h-7 rounded-lg bg-[#315CEB] px-2.5 text-[11px] font-semibold text-white hover:bg-[#172C83]"
                          >
                            Scope
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {/* TAB: Plan & Monthly Messaging Quota */}
      {activeTab === 'quota' && (
        <div data-testid="section-clinic-quota">
          <QuotaUsageSection
            quotaUsage={activeQuotaUsage}
            loading={quotaUsageQuery.isLoading && !activeQuotaUsage}
            selectedMonth={quotaMonth}
            onMonthChange={setQuotaMonth}
            mode="superadmin"
            canManage={canEditClinic}
            availablePlans={plansListQuery.data ?? []}
            onAssignPlan={async (planId, options) => {
              try {
                const res = await adminClinicDetailsApi.assignPlan(clinicId, planId, options);
                toast({ title: 'Plan updated', description: res.message });
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: ['admin-clinic-details', clinicId] }),
                  queryClient.invalidateQueries({
                    queryKey: ['admin-clinic-quota-usage', clinicId],
                  }),
                ]);
              } catch (err) {
                toast({
                  title: 'Failed to assign plan',
                  description: err instanceof Error ? err.message : 'Unable to update plan.',
                  variant: 'destructive',
                });
              }
            }}
            onCreditTopup={async (payload) => {
              try {
                const res = await adminClinicDetailsApi.creditQuotaTopup(clinicId, payload);
                toast({ title: 'Top-up credited', description: res.message });
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: ['admin-clinic-details', clinicId] }),
                  queryClient.invalidateQueries({
                    queryKey: ['admin-clinic-quota-usage', clinicId],
                  }),
                ]);
              } catch (err) {
                toast({
                  title: 'Failed to credit top-up',
                  description: err instanceof Error ? err.message : 'Unable to credit top-up.',
                  variant: 'destructive',
                });
              }
            }}
          />
        </div>
      )}

      {/* QR Code Modal (reuses ClinicQrCard) */}
      <Dialog open={qrModalOpen} onOpenChange={setQrModalOpen}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
              <QrCode className="h-4 w-4 text-[#315CEB]" />
              {qrDoctor ? `Doctor QR — ${qrDoctor.fullName}` : `Clinic QR — ${clinic.clinicName}`}
            </DialogTitle>
          </DialogHeader>
          <ClinicQrCard
            clinic={clinic}
            branches={branches}
            doctors={doctors}
            activeDoctorCount={stats.activeDoctorCount}
            lockedDoctor={qrDoctor}
            lockedBranch={qrBranch}
          />
        </DialogContent>
      </Dialog>

      {/* Doctor Unavailability Modal (reuses DoctorUnavailabilityDialog with Super Admin API) */}
      <DoctorUnavailabilityDialog
        doctor={unavailDoctor}
        open={Boolean(unavailDoctor)}
        onOpenChange={(open) => {
          if (!open) setUnavailDoctor(null);
        }}
        onDoctorUpdated={handleDoctorUpdated}
        lockedBranchId={activeBranchId}
        lockedBranchName={selectedBranchObj?.branchName ?? null}
        api={unavailabilityApi}
      />

      {/* Patient 360° View Modal */}
      <Dialog
        open={Boolean(selectedPatientKey)}
        onOpenChange={(open) => {
          if (!open) setSelectedPatientKey(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
          data-testid="dialog-patient-360"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
              <UserCheck className="h-4 w-4 text-[#315CEB]" />
              Patient 360° View
            </DialogTitle>
          </DialogHeader>

          {patient360Query.isLoading ? (
            <TableSkeleton rows={4} cols={4} />
          ) : patient360Query.isError || !patient360Query.data ? (
            <ErrorState
              message={
                patient360Query.error instanceof Error
                  ? patient360Query.error.message
                  : 'Unable to load patient details.'
              }
              onRetry={() => patient360Query.refetch()}
            />
          ) : (
            <div className="space-y-4">
              {/* Patient header + lifecycle timestamps */}
              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-extrabold text-[#172B4D]">
                        {patient360Query.data.patient.fullName}
                      </h3>
                      <StatusPill
                        tone={patient360Query.data.patient.hasAccount ? 'teal' : 'expired'}
                        dot={false}
                      >
                        {patient360Query.data.patient.hasAccount ? 'Registered Account' : 'Guest'}
                      </StatusPill>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5F6F86]">
                      <span className="font-mono">{patient360Query.data.patient.phone}</span>
                      {patient360Query.data.patient.email && (
                        <span>{patient360Query.data.patient.email}</span>
                      )}
                      {patient360Query.data.patient.age !== null && (
                        <span>{patient360Query.data.patient.age} yrs</span>
                      )}
                      {patient360Query.data.patient.gender && (
                        <span className="capitalize">{patient360Query.data.patient.gender}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#DCE6F7] pt-3 sm:grid-cols-4">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      First Booked
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {fmtDateTime(patient360Query.data.patient.firstBookedAt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      Last Booked
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {fmtDateTime(patient360Query.data.patient.lastBookedAt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      First Login
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {patient360Query.data.patient.firstLoginAt
                        ? fmtDateTime(patient360Query.data.patient.firstLoginAt)
                        : patient360Query.data.patient.accountCreatedAt
                          ? fmtDateTime(patient360Query.data.patient.accountCreatedAt)
                          : 'Never logged in'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      Last Login
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {patient360Query.data.patient.lastLoginAt
                        ? fmtDateTime(patient360Query.data.patient.lastLoginAt)
                        : 'Never logged in'}
                    </div>
                  </div>
                </div>

                {/* Summary counters */}
                <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-[#DCE6F7] pt-2.5 text-xs text-[#4A5975]">
                  <span>
                    Total Tokens:{' '}
                    <strong className="font-mono text-[#172B4D]">
                      {patient360Query.data.summary.totalBookings}
                    </strong>
                  </span>
                  <span>
                    Completed:{' '}
                    <strong className="font-mono text-emerald-700">
                      {patient360Query.data.summary.completed}
                    </strong>
                  </span>
                  <span>
                    Active:{' '}
                    <strong className="font-mono text-[#315CEB]">
                      {patient360Query.data.summary.active}
                    </strong>
                  </span>
                  <span>
                    Missed:{' '}
                    <strong className="font-mono text-amber-700">
                      {patient360Query.data.summary.missed}
                    </strong>
                  </span>
                  <span>
                    Cancelled:{' '}
                    <strong className="font-mono text-rose-700">
                      {patient360Query.data.summary.cancelled}
                    </strong>
                  </span>
                  <span>
                    Doctors:{' '}
                    <strong className="font-mono text-[#172B4D]">
                      {patient360Query.data.summary.uniqueDoctors}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Recent Login Sessions (compact, if any) */}
              {patient360Query.data.patient.recentSessions.length > 0 && (
                <div>
                  <h4 className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                    Recent Login Sessions ({patient360Query.data.patient.sessionCount})
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {patient360Query.data.patient.recentSessions.slice(0, 4).map((s) => (
                      <div
                        key={s.id}
                        className="rounded-lg border border-[#E6ECF7] bg-white px-2.5 py-1.5 text-[11px] text-[#4A5975]"
                      >
                        <span className="font-semibold text-[#172B4D]">
                          {s.browser || s.deviceName || 'Web'}
                        </span>
                        {s.operatingSystem ? ` · ${s.operatingSystem}` : ''}
                        <span className="ml-1.5 text-[#718096]">{fmtDateTime(s.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Appointments & Tokens Table */}
              <div>
                <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  Appointments & Tokens ({patient360Query.data.appointments.length})
                </h4>
                <div className="overflow-x-auto rounded-xl border border-[#E6ECF7]">
                  <table className="w-full text-left" data-testid="table-patient-360-appointments">
                    <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                      <tr>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Date
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Token
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Doctor & Slot
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Source
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Status
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Timing
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EEF2F8]">
                      {patient360Query.data.appointments.map((appt) => {
                        const statusMeta = TOKEN_STATUS_TONE[appt.status] ?? {
                          label: appt.status,
                          tone: 'info' as Tone,
                        };
                        return (
                          <tr key={appt.id} className="text-xs">
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#172B4D]">
                              {formatIsoDateShort(appt.bookingDate)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <div className="font-mono font-bold text-[#172C83]">
                                #{appt.tokenNumber} · {appt.tokenCode}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[#172B4D]">{appt.doctorName}</div>
                              <div className="text-[11px] text-[#5F6F86]">
                                {formatSlotRange(appt.slotStartTime, appt.slotEndTime)}
                                {appt.branchName ? ` · ${appt.branchName}` : ''}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4A5975]">
                              {appt.bookingSourceLabel}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <StatusPill tone={statusMeta.tone}>{statusMeta.label}</StatusPill>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[11px] text-[#5F6F86]">
                              <div>Est: {appt.tentativeTimeDisplay}</div>
                              {appt.completedAt && (
                                <div className="text-emerald-700">
                                  Done: {fmtTimeShort(appt.completedAt)}
                                </div>
                              )}
                              {appt.cancelledAt && (
                                <div className="text-rose-700">
                                  Cancelled: {fmtTimeShort(appt.cancelledAt)}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
