import { useEffect, useMemo, useState } from 'react';
import { formatDoctorName } from '@/lib/doctor-name';
import { Link, useParams, useSearch } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  CalendarOff,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  Clock,
  Filter,
  IndianRupee,
  Loader2,
  MapPin,
  Phone,
  QrCode,
  RotateCcw,
  Search,
  Stethoscope,
  X,
} from 'lucide-react';
import { PublicBookingHero, PublicBookingShell } from '@/components/public-booking-shell';
import { Button } from '@/components/ui/button';
import {
  clinicApi,
  type PublicClinicResponse,
  type PublicDoctorSummary,
} from '@/lib/clinic-api';
import { patientApi, type PatientAccount } from '@/lib/patient-api';
import {
  formatIsoDateShort,
  formatSlotRange,
  summarizeUniqueSlotWindows,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

const CLINIC_BOOKING_HERO_BG = `${import.meta.env.BASE_URL}guest-booking-bg.jpg`;

function isDoctorAvailableToday(doc: PublicDoctorSummary): boolean {
  const status = doc.todayAvailability?.status;
  return status === 'available' || status === 'partial_unavailable';
}

export default function PublicClinicPage() {
  const params = useParams<{ slug: string }>();
  const search = useSearch();
  const initialBranch = new URLSearchParams(search).get('branch');

  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(initialBranch);
  const [data, setData] = useState<PublicClinicResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [patient, setPatient] = useState<PatientAccount | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSpecialization, setSelectedSpecialization] = useState<string>('all');
  const [availableTodayOnly, setAvailableTodayOnly] = useState(false);

  useEffect(() => {
    patientApi
      .me()
      .then((res) => setPatient(res.patient))
      .catch(() => setPatient(null));
  }, []);

  useEffect(() => {
    if (!params.slug) return;
    let active = true;
    setLoading(true);
    setError(null);
    clinicApi
      .getPublicClinic(params.slug, selectedBranchId)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Clinic not found.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [params.slug, selectedBranchId]);

  const isGroupClinic = data?.clinic.clinicType === 'group' && (data?.branches.length ?? 0) > 0;
  const activeBranch = data?.branches.find((b) => b.id === selectedBranchId) ?? null;
  const needsBranchSelection = isGroupClinic && !selectedBranchId;

  const specializations = useMemo(() => {
    if (!data?.doctors?.length) return [];
    const unique = new Set<string>();
    for (const doc of data.doctors) {
      const spec = doc.specialization?.trim();
      if (spec) unique.add(spec);
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [data?.doctors]);

  useEffect(() => {
    if (
      selectedSpecialization !== 'all' &&
      !specializations.some((spec) => spec.toLowerCase() === selectedSpecialization.toLowerCase())
    ) {
      setSelectedSpecialization('all');
    }
  }, [specializations, selectedSpecialization]);

  const availableTodayCount = useMemo(() => {
    if (!data?.doctors?.length) return 0;
    return data.doctors.filter(isDoctorAvailableToday).length;
  }, [data?.doctors]);

  const filteredDoctors = useMemo(() => {
    if (!data?.doctors?.length) return [];
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const normalizedSpec = selectedSpecialization.toLowerCase();
    return data.doctors.filter((doc) => {
      if (availableTodayOnly && !isDoctorAvailableToday(doc)) {
        return false;
      }
      if (
        selectedSpecialization !== 'all' &&
        (doc.specialization?.trim().toLowerCase() ?? '') !== normalizedSpec
      ) {
        return false;
      }
      if (normalizedQuery) {
        const haystack = [
          formatDoctorName(doc),
          doc.specialization,
          doc.qualification,
          doc.bio,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(normalizedQuery)) {
          return false;
        }
      }
      return true;
    });
  }, [data?.doctors, searchQuery, selectedSpecialization, availableTodayOnly]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 || selectedSpecialization !== 'all' || availableTodayOnly;

  const resetDoctorFilters = () => {
    setSearchQuery('');
    setSelectedSpecialization('all');
    setAvailableTodayOnly(false);
  };

  const addressParts = activeBranch
    ? [
        activeBranch.addressLine1,
        activeBranch.addressLine2,
        activeBranch.city,
        activeBranch.state,
        activeBranch.pincode,
      ].filter(Boolean)
    : data
      ? [
          data.clinic.addressLine1,
          data.clinic.addressLine2,
          data.clinic.city,
          data.clinic.state,
          data.clinic.pincode,
        ].filter(Boolean)
      : [];

  const currentPath = `/c/${params.slug}${selectedBranchId ? `?branch=${selectedBranchId}` : ''}`;

  return (
    <PublicBookingShell
      backLink={{
        href: '/guest-booking',
        label: 'All Clinics',
        mobileLabel: 'Clinics',
        testId: 'link-back-guest-booking',
      }}
      patient={patient}
      signInReturnPath={currentPath}
      signedInLabelPrefix="My Tokens"
      myTokensTestId="link-public-clinic-my-tokens"
      signInTestId="link-public-clinic-patient-signin"
    >
      {loading ? (
          <div className="portal-glass-panel rise flex flex-col items-center justify-center rounded-[24px] py-20 text-sm text-[#4E6E78]">
            <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#0A7D8C]" />
            Loading clinic profile...
          </div>
        ) : error || !data ? (
          <div className="portal-glass-panel rise rounded-[24px] p-10 text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#E8FAFC] text-[#0A7D8C] ring-1 ring-[#CBEFF3]">
              <Building2 className="h-6 w-6" />
            </div>
            <h1 className="mt-4 text-lg font-extrabold text-[#172B4D]">Clinic Not Found</h1>
            <p className="mt-1 text-sm text-[#5F6F86]">
              {error || 'This clinic QR link is invalid or no longer active.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Link href="/guest-booking">
                <Button className="rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-xs font-semibold text-white hover:opacity-95">
                  <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                  Browse All Clinics
                </Button>
              </Link>
              <Link href="/">
                <Button
                  variant="outline"
                  className="rounded-xl border-[#CBE4EA] bg-white/85 text-xs font-semibold text-[#0A6C7A] hover:bg-white"
                >
                  Back to DigiQ
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Photography-Backed Hero Clinic Banner */}
            <PublicBookingHero
              imageSrc={CLINIC_BOOKING_HERO_BG}
              imageClassName="object-[42%_34%]"
              aside={
                <>
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#087DE5] to-[#12BFD0] text-white shadow-xs">
                    <QrCode className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#0A7D8C]">
                      <span className="live-dot h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                      Express QR Booking
                    </div>
                    <div className="mt-0.5 text-xs font-bold text-[#172B4D]">
                      {isGroupClinic
                        ? '1. Clinic → 2. Doctor → 3. Slot'
                        : '1. Doctor → 2. Slot → 3. Token'}
                    </div>
                    <div className="text-[11px] text-[#5F6F86]">
                      {isGroupClinic
                        ? `${data.branches.length} ${data.branches.length === 1 ? 'branch' : 'branches'} · Live 30-day slots`
                        : `${data.doctors.length} active ${data.doctors.length === 1 ? 'doctor' : 'doctors'} · Instant OTP`}
                    </div>
                  </div>
                </>
              }
            >
              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-[#063647]/55 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-white/95 backdrop-blur-md">
                <span className="live-dot h-2 w-2 rounded-full bg-[#2DD4BF]" />
                {data.clinic.clinicType === 'group'
                  ? activeBranch
                    ? `Branch · ${activeBranch.branchName}`
                    : 'Multi-Branch Clinic Group'
                  : 'Verified DigiQ Clinic'}
              </span>
              <h1
                className="mt-3 text-2xl font-extrabold tracking-tight text-white drop-shadow-xs sm:text-3xl"
                data-testid="public-clinic-name"
              >
                {data.clinic.clinicName}
              </h1>
              {addressParts.length > 0 && (
                <p className="mt-2.5 flex items-start gap-2 text-sm text-white/90">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#5EEAD4]" />
                  <span>{addressParts.join(', ')}</span>
                </p>
              )}
              <p className="mt-1.5 flex items-center gap-2 text-sm text-white/90">
                <Phone className="h-4 w-4 shrink-0 text-[#5EEAD4]" />
                <span>{activeBranch?.phone || data.clinic.phone}</span>
              </p>
            </PublicBookingHero>

            {/* Step 1 for Group Clinics: Choose a Clinic Branch */}
            {isGroupClinic && (
              <section
                className="portal-glass-panel rise rounded-[24px] p-5 sm:p-6"
                data-testid="section-group-branch-selector"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center rounded-full border border-[#BCEBF0] bg-[#E6F8FA] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
                      Step 1 of 2
                    </span>
                    <h2 className="mt-1.5 text-base font-extrabold text-[#172B4D]">
                      Choose Clinic Location
                    </h2>
                    <p className="text-xs text-[#5F6F86]">
                      Select the branch you want to visit to see its mapped doctors and live slots.
                    </p>
                  </div>
                  {activeBranch && (
                    <button
                      type="button"
                      onClick={() => setSelectedBranchId(null)}
                      className="inline-flex items-center rounded-full border border-[#CBEFF3] bg-[#EFFBFC] px-3 py-1 text-xs font-semibold text-[#0A6C7A] transition-colors hover:border-[#12BFD0] hover:bg-white"
                    >
                      View all {data.branches.length} branches
                    </button>
                  )}
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  {data.branches.map((branch) => {
                    const isSelected = selectedBranchId === branch.id;
                    return (
                      <button
                        key={branch.id}
                        type="button"
                        onClick={() => setSelectedBranchId(branch.id)}
                        className={cn(
                          'flex items-start justify-between gap-3 rounded-2xl border p-4 text-left transition-all',
                          isSelected
                            ? 'border-[#12BFD0] bg-[#EFFBFC] ring-2 ring-[#12BFD0]/25 shadow-[0_10px_24px_-16px_rgba(8,125,229,0.4)]'
                            : 'border-[#D4EBF0] bg-white/95 hover:border-[#12BFD0] hover:bg-[#F3FCFD]',
                        )}
                        data-testid={`button-select-branch-${branch.id}`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                'grid h-8 w-8 shrink-0 place-items-center rounded-xl transition-colors',
                                isSelected
                                  ? 'bg-gradient-to-br from-[#087DE5] to-[#12BFD0] text-white'
                                  : 'bg-[#E8FAFC] text-[#0A6C7A] ring-1 ring-[#D1EEF3]',
                              )}
                            >
                              <Building2 className="h-4 w-4" />
                            </span>
                            <span className="text-sm font-bold text-[#172B4D]">
                              {branch.branchName}
                            </span>
                          </div>
                          <p className="text-xs text-[#5F6F86]">
                            {[branch.addressLine1, branch.city, branch.pincode]
                              .filter(Boolean)
                              .join(', ')}
                          </p>
                          {branch.phone && (
                            <p className="text-[11px] text-[#6B8594]">{branch.phone}</p>
                          )}
                        </div>
                        <span
                          className={cn(
                            'mt-0.5 inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                            isSelected
                              ? 'bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white'
                              : 'border border-[#CBEFF3] bg-[#EFFBFC] text-[#0A6C7A]',
                          )}
                        >
                          {isSelected ? 'Selected' : 'Select →'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Doctors List */}
            {needsBranchSelection ? (
              <section className="portal-glass-panel rounded-[24px] border-dashed border-[#BFE4EC] p-8 text-center">
                <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#E8FAFC] text-[#0A7D8C] ring-1 ring-[#CBEFF3]">
                  <Stethoscope className="h-5 w-5" />
                </div>
                <h2 className="mt-3 text-sm font-extrabold text-[#172B4D]">
                  Select a clinic location above to view mapped doctors
                </h2>
                <p className="mt-1 text-xs text-[#5F6F86]">
                  Each branch displays its own doctors, consultation slots, and live spot availability.
                </p>
              </section>
            ) : (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    {isGroupClinic && (
                      <span className="inline-flex items-center rounded-full border border-[#BCEBF0] bg-[#E6F8FA] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#0A6C7A]">
                        Step 2 of 2
                      </span>
                    )}
                    <h2 className="mt-1 text-lg font-extrabold tracking-tight text-[#172B4D]">
                      {activeBranch
                        ? `Doctors at ${activeBranch.branchName}`
                        : 'Select a Doctor to Book'}
                    </h2>
                  </div>
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#CBEFF3] bg-white/85 px-3 py-1 text-xs font-bold text-[#0A6C7A] shadow-2xs backdrop-blur-sm"
                    data-testid="public-clinic-doctor-count"
                  >
                    <Stethoscope className="h-3.5 w-3.5 text-[#087DE5]" />
                    {hasActiveFilters
                      ? `${filteredDoctors.length} of ${data.doctors.length} ${data.doctors.length === 1 ? 'doctor' : 'doctors'}`
                      : `${data.doctors.length} ${data.doctors.length === 1 ? 'doctor' : 'doctors'}`}
                  </span>
                </div>

                {data.doctors.length > 1 && (
                  <div
                    className="portal-glass-panel rounded-[20px] p-3.5 sm:p-4"
                    data-testid="public-clinic-doctor-filters"
                  >
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                      <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0A7D8C]" />
                        <input
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="Search doctor or specialization..."
                          aria-label="Search doctors by name or specialization"
                          className="w-full rounded-xl border border-[#CBEFF3] bg-white/85 py-2 pl-9 pr-8 text-xs font-medium text-[#172B4D] placeholder:text-[#6B8594] shadow-2xs backdrop-blur-sm transition-colors focus:border-[#12BFD0] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#12BFD0]/25"
                          data-testid="input-public-clinic-doctor-search"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[#6B8594] transition-colors hover:bg-[#E8FAFC] hover:text-[#0A6C7A]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                        <div className="relative min-w-[170px] flex-1 sm:w-52 sm:flex-initial">
                          <Filter className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0A7D8C]" />
                          <select
                            value={selectedSpecialization}
                            onChange={(e) => setSelectedSpecialization(e.target.value)}
                            aria-label="Filter by specialization"
                            className="w-full appearance-none rounded-xl border border-[#CBEFF3] bg-white/85 py-2 pl-8 pr-8 text-xs font-semibold text-[#172B4D] shadow-2xs backdrop-blur-sm transition-colors focus:border-[#12BFD0] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#12BFD0]/25"
                            data-testid="select-public-clinic-specialization"
                          >
                            <option value="all">All Specializations</option>
                            {specializations.map((spec) => (
                              <option key={spec} value={spec}>
                                {spec}
                              </option>
                            ))}
                          </select>
                          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#0A7D8C]" />
                        </div>

                        <button
                          type="button"
                          aria-pressed={availableTodayOnly}
                          onClick={() => setAvailableTodayOnly((prev) => !prev)}
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-all',
                            availableTodayOnly
                              ? 'border-[#12BFD0] bg-gradient-to-r from-[#087DE5] to-[#12BFD0] text-white shadow-[0_8px_18px_-10px_rgba(8,125,229,0.7)]'
                              : 'border-[#CBEFF3] bg-white/85 text-[#0A6C7A] shadow-2xs hover:border-[#12BFD0] hover:bg-[#EFFBFC]',
                          )}
                          data-testid="button-public-clinic-available-today"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Available Today</span>
                          <span
                            className={cn(
                              'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                              availableTodayOnly
                                ? 'bg-white/20 text-white'
                                : 'bg-[#E6F8FA] text-[#0A6C7A]',
                            )}
                          >
                            {availableTodayCount}
                          </span>
                        </button>

                        {hasActiveFilters && (
                          <button
                            type="button"
                            onClick={resetDoctorFilters}
                            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[#CBEFF3] bg-[#EFFBFC]/90 px-2.5 py-2 text-xs font-semibold text-[#0A6C7A] transition-colors hover:border-[#12BFD0] hover:bg-white"
                            data-testid="button-public-clinic-clear-filters"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reset</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {data.doctors.length === 0 ? (
                  <div className="portal-glass-panel rounded-[24px] p-8 text-center text-sm text-[#5F6F86]">
                    No active doctors are mapped to this clinic yet.
                  </div>
                ) : filteredDoctors.length === 0 ? (
                  <div
                    className="portal-glass-panel rounded-[24px] p-8 text-center"
                    data-testid="public-clinic-doctors-empty-filter"
                  >
                    <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl bg-[#E8FAFC] text-[#0A7D8C] ring-1 ring-[#CBEFF3]">
                      <Search className="h-5 w-5" />
                    </div>
                    <h3 className="mt-3 text-sm font-extrabold text-[#172B4D]">
                      No matching doctors found
                    </h3>
                    <p className="mt-1 text-xs text-[#5F6F86]">
                      Try clearing your search or adjusting the specialization and availability
                      filters.
                    </p>
                    <button
                      type="button"
                      onClick={resetDoctorFilters}
                      className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3.5 py-2 text-xs font-bold text-white shadow-[0_8px_18px_-10px_rgba(8,125,229,0.7)] transition-opacity hover:opacity-95"
                      data-testid="button-public-clinic-reset-filters"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset Filters
                    </button>
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2">
                    {filteredDoctors.map((doc) => {
                      const hasExplicitSlots = (doc.slots?.length ?? 0) > 0;
                      const activeSlots = availableTodayOnly
                        ? (doc.todayRemainingSlots ?? [])
                        : (doc.slots || []);
                      const slotWindows = summarizeUniqueSlotWindows(activeSlots);
                      const visibleSlotWindows = availableTodayOnly
                        ? slotWindows
                        : slotWindows.slice(0, 3);
                      const hasFallbackWindow =
                        !hasExplicitSlots && Boolean(doc.clinicStartTime && doc.clinicEndTime);
                      const showScheduleBox = availableTodayOnly
                        ? slotWindows.length > 0 || hasFallbackWindow
                        : doc.clinicDays?.length > 0 || slotWindows.length > 0 || hasFallbackWindow;
                      const nextUnavail = doc.upcomingUnavailabilities?.[0] ?? null;
                      const bookingHref =
                        doc.doctorSharePath ||
                        `/c/${data.clinic.slug}/doctors/${doc.id}${
                          selectedBranchId ? `?branch=${selectedBranchId}` : ''
                        }`;
                      return (
                        <div
                          key={doc.id}
                          className="portal-glass-panel portal-glass-hover group flex flex-col justify-between rounded-[22px] p-5"
                          data-testid={`public-clinic-doctor-${doc.id}`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-3">
                                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#E6F8FA] to-[#EAF3FF] text-[#0A6C7A] ring-1 ring-[#D1EEF3] transition-colors group-hover:from-[#087DE5] group-hover:to-[#12BFD0] group-hover:text-white group-hover:ring-transparent">
                                  <Stethoscope className="h-5 w-5" />
                                </span>
                                <div>
                                  <Link
                                    href={bookingHref}
                                    className="text-[15px] font-extrabold text-[#172B4D] transition-colors hover:text-[#087DE5]"
                                  >
                                    {formatDoctorName(doc)}
                                  </Link>
                                  <p className="text-xs font-semibold text-[#0A7D8C]">
                                    {doc.specialization}
                                  </p>
                                </div>
                              </div>
                              {doc.consultationFee != null && (
                                <span className="inline-flex shrink-0 items-center rounded-full border border-emerald-200/80 bg-emerald-50/90 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                                  <IndianRupee className="h-3 w-3" />
                                  {doc.consultationFee}
                                </span>
                              )}
                            </div>

                            {/* Today Availability Status */}
                            {doc.todayAvailability && (
                              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                                    doc.todayAvailability.status === 'available'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : doc.todayAvailability.status === 'partial_unavailable'
                                        ? 'bg-amber-50 text-amber-700'
                                        : doc.todayAvailability.status === 'unavailable_today'
                                          ? 'bg-rose-50 text-rose-700'
                                          : 'bg-[#F0F7F9] text-[#5F6F86]',
                                  )}
                                >
                                  {doc.todayAvailability.status === 'available' ? (
                                    <CheckCircle2 className="h-3 w-3" />
                                  ) : (
                                    <CalendarOff className="h-3 w-3" />
                                  )}
                                  {doc.todayAvailability.label}
                                </span>
                                {nextUnavail && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50/80 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                                    Leave: {formatIsoDateShort(nextUnavail.date)}
                                    {nextUnavail.isFullDay ? ' (Full day)' : ''}
                                  </span>
                                )}
                              </div>
                            )}

                            {doc.qualification && (
                              <p className="mt-2.5 text-xs font-medium text-[#4A5975]">{doc.qualification}</p>
                            )}
                            {doc.bio && (
                              <p className="mt-1.5 line-clamp-2 text-xs text-[#5F6F86]">{doc.bio}</p>
                            )}

                            {/* Working Days & Predefined Slots */}
                            {showScheduleBox && (
                              <div
                                className="mt-3 space-y-2 rounded-xl border border-[#DCEEF2] bg-[#F5FCFD]/90 p-3 text-[11px]"
                                data-testid={`public-clinic-doctor-schedule-${doc.id}`}
                              >
                                {availableTodayOnly ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Calendar className="h-3 w-3 text-[#0A7D8C]" />
                                    <span className="rounded-md bg-[#E6F8FA] px-1.5 py-0.5 font-bold text-[#0A6C7A]">
                                      Today
                                    </span>
                                    <span className="text-[10.5px] font-semibold text-[#5F6F86]">
                                      Remaining sessions
                                    </span>
                                  </div>
                                ) : (
                                  doc.clinicDays?.length > 0 && (
                                    <div className="flex flex-wrap items-center gap-1">
                                      <Calendar className="mr-0.5 h-3 w-3 text-[#0A7D8C]" />
                                      {doc.clinicDays.map((day) => (
                                        <span
                                          key={day}
                                          className="rounded-md bg-[#E6F8FA] px-1.5 py-0.5 font-bold text-[#0A6C7A]"
                                        >
                                          {day}
                                        </span>
                                      ))}
                                    </div>
                                  )
                                )}
                                {visibleSlotWindows.length > 0 ? (
                                  <div className="flex flex-wrap gap-1.5 text-[#4A5975]">
                                    {visibleSlotWindows.map((win) => (
                                      <span
                                        key={win}
                                        className="inline-flex items-center gap-1 rounded-lg border border-[#D4EBF0] bg-white px-2 py-0.5 font-medium"
                                      >
                                        <Clock className="h-2.5 w-2.5 text-[#087DE5]" />
                                        {win}
                                      </span>
                                    ))}
                                    {!availableTodayOnly && slotWindows.length > 3 && (
                                      <span className="px-1 py-0.5 text-[#5F6F86]">
                                        +{slotWindows.length - 3} more
                                      </span>
                                    )}
                                  </div>
                                ) : hasFallbackWindow && doc.clinicStartTime && doc.clinicEndTime ? (
                                  <div className="inline-flex items-center gap-1 text-[#4A5975]">
                                    <Clock className="h-3 w-3 text-[#087DE5]" />
                                    {formatSlotRange(doc.clinicStartTime, doc.clinicEndTime)}
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>

                          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#E3F1F4] pt-3.5 text-[11px] text-[#5F6F86]">
                            <div className="flex flex-wrap items-center gap-3">
                              {doc.experienceYears != null && (
                                <span>{doc.experienceYears} yrs exp</span>
                              )}
                              {doc.avgConsultationMinutes != null && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3 text-[#0A7D8C]" />~{doc.avgConsultationMinutes} min
                                </span>
                              )}
                            </div>
                            <Link
                              href={bookingHref}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3.5 py-2 text-xs font-bold text-white shadow-[0_8px_18px_-10px_rgba(8,125,229,0.7)] transition-opacity hover:opacity-95"
                              data-testid={`link-doctor-book-${doc.id}`}
                            >
                              <CalendarPlus className="h-3.5 w-3.5" />
                              Book Slot
                              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            <p className="pt-2 text-center text-[11px] font-medium text-[#6B8594]">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </p>
          </div>
        )}
    </PublicBookingShell>
  );
}
