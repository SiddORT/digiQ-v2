import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  History,
  Loader2,
  Mail,
  Phone,
  RefreshCw,
  Search,
  Stethoscope,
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
  td,
  th,
  type Tone,
} from '@/components/kit';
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
  clinicApi,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicMeResponse,
  type QueueTokenStatus,
} from '@/lib/clinic-api';
import { formatDoctorName } from '@/lib/doctor-name';
import { cn } from '@/lib/utils';

interface ClinicPatientsViewProps {
  me: ClinicMeResponse;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
}

const PAGE_SIZE = 25;

const TOKEN_STATUS_META: Record<QueueTokenStatus, { label: string; tone: Tone }> = {
  booked: { label: 'Booked', tone: 'info' },
  checked_in: { label: 'Arrived', tone: 'teal' },
  in_consultation: { label: 'In Consult', tone: 'navy' },
  completed: { label: 'Completed', tone: 'active' },
  missed: { label: 'Missed', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'failure' },
  no_show: { label: 'No Show', tone: 'failure' },
};

function formatDateTimeIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

function formatDateShort(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatSlotWindow(start: string | null, end: string | null): string {
  if (!start || !end) return '';
  const fmt = (hhmm: string) => {
    const [hStr, mStr] = hhmm.split(':');
    const h = Number(hStr);
    const m = Number(mStr);
    if (Number.isNaN(h) || Number.isNaN(m)) return hhmm;
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 || 12;
    return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
  };
  return `${fmt(start)} – ${fmt(end)}`;
}

export function ClinicPatientsView({ me, branches, doctors }: ClinicPatientsViewProps) {
  const { toast } = useToast();
  const isGroup = me.clinic.clinicType === 'group';
  const isBranchSession = me.sessionScope === 'branch';
  const scopedBranch = me.branch;
  const canFilterByBranch = isGroup && !isBranchSession && branches.length > 0;

  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [doctorFilter, setDoctorFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [selectedPatientKey, setSelectedPatientKey] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const filteredDoctors = useMemo(() => {
    if (!canFilterByBranch || branchFilter === 'all') return doctors;
    return doctors.filter((doc) => {
      if (doc.branchId === branchFilter) return true;
      return (doc.branchMappings || []).some((m) => m.branchId === branchFilter);
    });
  }, [doctors, canFilterByBranch, branchFilter]);

  useEffect(() => {
    if (doctorFilter !== 'all' && !filteredDoctors.some((d) => d.id === doctorFilter)) {
      setDoctorFilter('all');
    }
  }, [filteredDoctors, doctorFilter]);

  const effectiveBranchId = isBranchSession
    ? scopedBranch?.id ?? null
    : branchFilter !== 'all'
      ? branchFilter
      : null;
  const effectiveDoctorId = doctorFilter !== 'all' ? doctorFilter : null;

  const patientsQuery = useQuery({
    queryKey: [
      'clinic-portal-patients',
      me.clinic.id,
      effectiveBranchId ?? 'all',
      effectiveDoctorId ?? 'all',
      debouncedSearch,
      page,
    ],
    queryFn: () =>
      clinicApi.listPatients({
        branchId: effectiveBranchId,
        doctorId: effectiveDoctorId,
        search: debouncedSearch || undefined,
        page,
        pageSize: PAGE_SIZE,
      }),
  });

  const patientDetailQuery = useQuery({
    queryKey: [
      'clinic-portal-patient-detail',
      me.clinic.id,
      selectedPatientKey,
      effectiveBranchId ?? 'all',
      effectiveDoctorId ?? 'all',
    ],
    queryFn: () =>
      clinicApi.getPatientDetail(selectedPatientKey!, {
        branchId: effectiveBranchId,
        doctorId: effectiveDoctorId,
      }),
    enabled: Boolean(selectedPatientKey),
  });

  const totalPatients = patientsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalPatients / PAGE_SIZE));
  const hasActiveFilters =
    Boolean(debouncedSearch) ||
    (canFilterByBranch && branchFilter !== 'all') ||
    doctorFilter !== 'all';

  const handleResetFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setBranchFilter('all');
    setDoctorFilter('all');
    setPage(1);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const filename = await clinicApi.exportPatientsCsv(
        {
          branchId: effectiveBranchId,
          doctorId: effectiveDoctorId,
          search: debouncedSearch || undefined,
        },
        `${me.clinic.slug || 'clinic'}-patients.csv`,
      );
      toast({
        title: 'Patient records exported',
        description: `Downloaded ${filename}`,
      });
    } catch (err) {
      toast({
        title: 'Export failed',
        description:
          err instanceof Error
            ? err.message
            : 'Unable to export patient records right now.',
        variant: 'destructive',
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5" data-testid="clinic-patients-workspace">
      <Panel
        title="Patient Directory"
        subtitle={
          isBranchSession && scopedBranch
            ? `Showing patients who booked tokens at ${scopedBranch.branchName}`
            : isGroup
              ? 'Search and filter patients across your clinics and doctors'
              : 'Search patients who booked tokens at your clinic'
        }
        bodyClass="p-0"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => patientsQuery.refetch()}
              disabled={patientsQuery.isFetching}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172B4D] hover:bg-[#EEF4FF]"
              data-testid="button-refresh-patients"
            >
              <RefreshCw
                className={cn('mr-1.5 h-3.5 w-3.5', patientsQuery.isFetching && 'animate-spin')}
              />
              Refresh
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleExportCsv}
              disabled={exporting || patientsQuery.isLoading || totalPatients === 0}
              className="h-8 rounded-lg border-[#DCE6F7] px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#EEF4FF]"
              data-testid="button-export-clinic-patients-csv"
            >
              {exporting ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="mr-1.5 h-3.5 w-3.5" />
              )}
              Export CSV
            </Button>
          </div>
        }
      >
        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2.5 border-b border-[#E6ECF7] bg-[#F8FAFE]/80 px-4 py-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#718096]" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name, phone, or email..."
              className="h-8.5 rounded-lg border-[#DCE6F7] bg-white pl-8 pr-7 text-xs"
              data-testid="input-clinic-portal-patient-search"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setDebouncedSearch('');
                  setPage(1);
                }}
                aria-label="Clear search"
                className="absolute right-2 top-2.5 text-[#718096] hover:text-[#172B4D]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {canFilterByBranch && (
            <Select
              value={branchFilter}
              onValueChange={(value) => {
                setBranchFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8.5 w-[190px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                data-testid="select-clinic-patients-branch"
              >
                <Building2 className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                <SelectValue placeholder="All Branches" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Branches</SelectItem>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.branchName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {isBranchSession && scopedBranch && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-1.5 text-xs font-medium text-[#172C83]">
              <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
              <span>{scopedBranch.branchName}</span>
            </div>
          )}

          {filteredDoctors.length > 0 && (
            <Select
              value={doctorFilter}
              onValueChange={(value) => {
                setDoctorFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8.5 w-[210px] rounded-lg border-[#DCE6F7] bg-white text-xs"
                data-testid="select-clinic-patients-doctor"
              >
                <Stethoscope className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#5F6F86]" />
                <SelectValue placeholder="All Doctors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Doctors</SelectItem>
                {filteredDoctors.map((doc) => (
                  <SelectItem key={doc.id} value={doc.id}>
                    {formatDoctorName(doc)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleResetFilters}
              className="h-8 rounded-lg px-2.5 text-xs font-semibold text-[#5F6F86] hover:text-[#172B4D]"
              data-testid="button-reset-patient-filters"
            >
              Reset Filters
            </Button>
          )}

          <div className="ml-auto text-xs font-medium text-[#5F6F86]">
            {patientsQuery.isLoading
              ? 'Loading...'
              : `${totalPatients} ${totalPatients === 1 ? 'patient' : 'patients'}`}
          </div>
        </div>

        {/* Table / States */}
        {patientsQuery.isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : patientsQuery.isError ? (
          <ErrorState
            message={
              patientsQuery.error instanceof Error
                ? patientsQuery.error.message
                : 'Failed to load patient records.'
            }
            onRetry={() => patientsQuery.refetch()}
          />
        ) : !patientsQuery.data || patientsQuery.data.items.length === 0 ? (
          <EmptyState
            icon={<Users className="h-5 w-5" />}
            title={hasActiveFilters ? 'No matching patients' : 'No patient records yet'}
            description={
              hasActiveFilters
                ? 'Try adjusting your search term, branch, or doctor filter.'
                : 'Patients will appear here automatically once they book an OPD token at your clinic.'
            }
            action={
              hasActiveFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleResetFilters}
                  className="rounded-lg border-[#DCE6F7] text-xs font-semibold text-[#172C83]"
                >
                  Clear Filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left" data-testid="table-clinic-portal-patients">
                <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                  <tr>
                    <th className={th}>Patient</th>
                    <th className={th}>Status</th>
                    <th className={th}>Bookings</th>
                    <th className={th}>Doctors Visited</th>
                    <th className={th}>Last Visit</th>
                    <th className={cn(th, 'text-right')}>History</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF2F8]">
                  {patientsQuery.data.items.map((patient) => (
                    <tr
                      key={patient.patientKey}
                      onClick={() => setSelectedPatientKey(patient.patientKey)}
                      className="cursor-pointer transition-colors hover:bg-[#F8FAFE]"
                      data-testid={`clinic-portal-patient-row-${patient.patientKey}`}
                    >
                      <td className={td}>
                        <div className="text-xs font-bold text-[#172B4D]">
                          {patient.fullName}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#5F6F86]">
                          <span className="font-mono">{patient.phone}</span>
                          {patient.email && (
                            <span className="truncate max-w-[180px]">{patient.email}</span>
                          )}
                          {patient.age !== null && <span>· {patient.age}y</span>}
                          {patient.gender && (
                            <span className="capitalize">· {patient.gender}</span>
                          )}
                        </div>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <StatusPill
                          tone={patient.hasAccount ? 'teal' : 'expired'}
                          dot={false}
                        >
                          {patient.hasAccount ? 'Registered' : 'Guest'}
                        </StatusPill>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <div className="font-mono text-xs font-bold text-[#172B4D]">
                          {patient.totalBookings}{' '}
                          {patient.totalBookings === 1 ? 'token' : 'tokens'}
                        </div>
                        <div className="text-[11px] text-[#5F6F86]">
                          {patient.completedBookings} done · {patient.activeBookings} active
                          {patient.missedBookings > 0
                            ? ` · ${patient.missedBookings} missed`
                            : ''}
                          {patient.cancelledBookings > 0
                            ? ` · ${patient.cancelledBookings} cancelled`
                            : ''}
                        </div>
                      </td>
                      <td className={td}>
                        <div className="max-w-[240px] truncate text-xs text-[#172B4D]">
                          {patient.doctorsVisited.length > 0
                            ? patient.doctorsVisited.join(', ')
                            : '—'}
                        </div>
                        {canFilterByBranch && patient.branchesVisited.length > 0 && (
                          <div className="mt-0.5 max-w-[240px] truncate text-[11px] text-[#718096]">
                            {patient.branchesVisited.join(', ')}
                          </div>
                        )}
                      </td>
                      <td className={cn(td, 'whitespace-nowrap')}>
                        <div className="text-xs font-semibold text-[#172B4D]">
                          {formatDateShort(patient.lastBookingDate)}
                        </div>
                        <div className="text-[11px] text-[#718096]">
                          {formatDateTimeIst(patient.lastBookedAt)}
                        </div>
                      </td>
                      <td className={cn(td, 'whitespace-nowrap text-right')}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedPatientKey(patient.patientKey);
                          }}
                          className="h-7 rounded-lg border-[#DCE6F7] px-2.5 text-[11px] font-semibold text-[#315CEB] hover:bg-[#EEF4FF]"
                          data-testid={`button-view-patient-history-${patient.patientKey}`}
                        >
                          <History className="mr-1 h-3 w-3" />
                          View History
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-[#E6ECF7] px-4 py-2.5 text-xs text-[#5F6F86]">
                <span>
                  Page {page} of {totalPages} ({totalPatients} patients)
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-7 rounded-lg px-2 text-xs"
                    data-testid="button-patients-prev-page"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="h-7 rounded-lg px-2 text-xs"
                    data-testid="button-patients-next-page"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Panel>

      {/* Patient Detail & Visit History Dialog */}
      <Dialog
        open={Boolean(selectedPatientKey)}
        onOpenChange={(open) => {
          if (!open) setSelectedPatientKey(null);
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
          data-testid="dialog-clinic-patient-detail"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
              <UserCheck className="h-4 w-4 text-[#315CEB]" />
              Patient Profile &amp; Visit History
            </DialogTitle>
          </DialogHeader>

          {patientDetailQuery.isLoading ? (
            <TableSkeleton rows={4} cols={4} />
          ) : patientDetailQuery.isError || !patientDetailQuery.data ? (
            <ErrorState
              message={
                patientDetailQuery.error instanceof Error
                  ? patientDetailQuery.error.message
                  : 'Unable to load patient visit history.'
              }
              onRetry={() => patientDetailQuery.refetch()}
            />
          ) : (
            <div className="space-y-4">
              {/* Patient summary card */}
              <div className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-extrabold text-[#172B4D]">
                        {patientDetailQuery.data.patient.fullName}
                      </h3>
                      <StatusPill
                        tone={patientDetailQuery.data.patient.hasAccount ? 'teal' : 'expired'}
                        dot={false}
                      >
                        {patientDetailQuery.data.patient.hasAccount
                          ? 'Registered Account'
                          : 'Guest'}
                      </StatusPill>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[#5F6F86]">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Phone className="h-3 w-3 text-[#718096]" />
                        {patientDetailQuery.data.patient.phone}
                      </span>
                      {patientDetailQuery.data.patient.email && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="h-3 w-3 text-[#718096]" />
                          {patientDetailQuery.data.patient.email}
                        </span>
                      )}
                      {patientDetailQuery.data.patient.age !== null && (
                        <span>{patientDetailQuery.data.patient.age} yrs</span>
                      )}
                      {patientDetailQuery.data.patient.gender && (
                        <span className="capitalize">
                          {patientDetailQuery.data.patient.gender}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 border-t border-[#DCE6F7] pt-3 sm:grid-cols-3">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      First Booked
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {formatDateTimeIst(patientDetailQuery.data.patient.firstBookedAt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      Last Booked
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {formatDateTimeIst(patientDetailQuery.data.patient.lastBookedAt)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                      Doctors Consulted
                    </div>
                    <div className="mt-0.5 text-xs font-semibold text-[#172B4D]">
                      {patientDetailQuery.data.summary.uniqueDoctors}
                      {isGroup && !isBranchSession && patientDetailQuery.data.summary.uniqueBranches > 0
                        ? ` across ${patientDetailQuery.data.summary.uniqueBranches} ${
                            patientDetailQuery.data.summary.uniqueBranches === 1
                              ? 'branch'
                              : 'branches'
                          }`
                        : ''}
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-[#DCE6F7] pt-2.5 text-xs text-[#4A5975]">
                  <span>
                    Total Tokens:{' '}
                    <strong className="font-mono text-[#172B4D]">
                      {patientDetailQuery.data.summary.totalBookings}
                    </strong>
                  </span>
                  <span>
                    Completed:{' '}
                    <strong className="font-mono text-emerald-700">
                      {patientDetailQuery.data.summary.completed}
                    </strong>
                  </span>
                  <span>
                    Active:{' '}
                    <strong className="font-mono text-[#315CEB]">
                      {patientDetailQuery.data.summary.active}
                    </strong>
                  </span>
                  <span>
                    Missed:{' '}
                    <strong className="font-mono text-amber-700">
                      {patientDetailQuery.data.summary.missed}
                    </strong>
                  </span>
                  <span>
                    Cancelled:{' '}
                    <strong className="font-mono text-rose-700">
                      {patientDetailQuery.data.summary.cancelled}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Appointments & Tokens Table */}
              <div>
                <h4 className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#5F6F86]">
                  <Calendar className="h-3.5 w-3.5 text-[#315CEB]" />
                  Appointment &amp; Token History ({patientDetailQuery.data.appointments.length})
                </h4>
                <div className="overflow-x-auto rounded-xl border border-[#E6ECF7]">
                  <table
                    className="w-full text-left"
                    data-testid="table-clinic-patient-appointments"
                  >
                    <thead className="border-b border-[#E6ECF7] bg-[#F8FAFE]">
                      <tr>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Date
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Token
                        </th>
                        <th className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#718096]">
                          Doctor &amp; Slot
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
                      {patientDetailQuery.data.appointments.map((appt) => {
                        const statusMeta = TOKEN_STATUS_META[appt.status] ?? {
                          label: appt.status,
                          tone: 'info' as Tone,
                        };
                        const slotWindow = formatSlotWindow(
                          appt.slotStartTime,
                          appt.slotEndTime,
                        );
                        return (
                          <tr key={appt.id} className="text-xs">
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#172B4D]">
                              {formatDateShort(appt.bookingDate)}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span className="font-mono font-bold text-[#172C83]">
                                {appt.tokenCode}
                              </span>
                              {appt.isOverbooked && (
                                <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[9px] font-bold text-amber-800">
                                  OB
                                </span>
                              )}
                              {appt.isRescheduled && (
                                <span className="ml-1 rounded bg-sky-100 px-1 py-0.5 text-[9px] font-bold text-sky-800">
                                  Rescheduled
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[#172B4D]">
                                {appt.doctorName}
                              </div>
                              <div className="text-[11px] text-[#5F6F86]">
                                {slotWindow || appt.slotLabel || '—'}
                                {appt.branchName && isGroup ? ` · ${appt.branchName}` : ''}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[11px] text-[#4A5975]">
                              {appt.bookingSourceLabel}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <StatusPill tone={statusMeta.tone} dot={false}>
                                {statusMeta.label}
                              </StatusPill>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[11px] text-[#5F6F86]">
                              {appt.completedAt
                                ? `Done ${formatDateTimeIst(appt.completedAt)}`
                                : appt.cancelledAt
                                  ? `Cancelled ${formatDateTimeIst(appt.cancelledAt)}`
                                  : appt.checkedInAt
                                    ? `Arrived ${formatDateTimeIst(appt.checkedInAt)}`
                                    : appt.tentativeTimeDisplay
                                      ? `Est. ${appt.tentativeTimeDisplay}`
                                      : formatDateTimeIst(appt.createdAt)}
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
