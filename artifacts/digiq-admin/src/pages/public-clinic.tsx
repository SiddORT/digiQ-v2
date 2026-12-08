import { useEffect, useState } from 'react';
import { Link, useParams, useSearch } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  CalendarOff,
  CalendarPlus,
  CheckCircle2,
  Clock,
  IndianRupee,
  Loader2,
  MapPin,
  Phone,
  Stethoscope,
  Ticket,
  UserRound,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import { clinicApi, type PublicClinicResponse } from '@/lib/clinic-api';
import { patientApi, type PatientAccount } from '@/lib/patient-api';
import {
  formatIsoDateShort,
  formatSlotRange,
  summarizeUniqueSlotWindows,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

export default function PublicClinicPage() {
  const params = useParams<{ slug: string }>();
  const search = useSearch();
  const initialBranch = new URLSearchParams(search).get('branch');

  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(initialBranch);
  const [data, setData] = useState<PublicClinicResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [patient, setPatient] = useState<PatientAccount | null>(null);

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

  return (
    <div className="min-h-[100dvh] bg-[#F4F7FC]">
      <header className="border-b border-[#E6ECF7] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <Link href="/">
            <DigiQLogo imgClassName="h-10" />
          </Link>
          <div className="flex items-center gap-2">
            {patient ? (
              <Link
                href="/my-tokens"
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#BFEAEF] bg-[#EFFBFC] px-3.5 py-2 text-xs font-semibold text-[#0A7D8C] hover:bg-[#E4F8FA]"
                data-testid="link-public-clinic-my-tokens"
              >
                <Ticket className="h-3.5 w-3.5" />
                My Tokens ({patient.fullName.split(' ')[0]})
              </Link>
            ) : (
              <Link
                href={`/patient-login?next=${encodeURIComponent(
                  `/c/${params.slug}${selectedBranchId ? `?branch=${selectedBranchId}` : ''}`,
                )}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-white px-3.5 py-2 text-xs font-semibold text-[#172C83] hover:bg-[#F8FAFE]"
                data-testid="link-public-clinic-patient-signin"
              >
                <UserRound className="h-3.5 w-3.5" />
                Patient Sign In
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 text-sm text-[#718096]">
            <Loader2 className="mb-3 h-7 w-7 animate-spin text-[#315CEB]" />
            Loading clinic profile...
          </div>
        ) : error || !data ? (
          <div className="rounded-2xl border border-[#E6ECF7] bg-white p-10 text-center">
            <Building2 className="mx-auto h-10 w-10 text-[#9AA8C2]" />
            <h1 className="mt-3 text-lg font-bold text-[#172B4D]">Clinic Not Found</h1>
            <p className="mt-1 text-sm text-[#718096]">
              {error || 'This clinic QR link is invalid or no longer active.'}
            </p>
            <Link href="/" className="mt-5 inline-block">
              <Button variant="outline" className="rounded-xl">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to DigiQ
              </Button>
            </Link>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Hero Clinic Banner */}
            <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] p-6 text-white shadow-lg sm:p-8">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white/95">
                    {data.clinic.clinicType === 'group'
                      ? activeBranch
                        ? `Branch · ${activeBranch.branchName}`
                        : 'Multi-Branch Clinic Group'
                      : 'Verified DigiQ Clinic'}
                  </span>
                  <h1
                    className="mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl"
                    data-testid="public-clinic-name"
                  >
                    {data.clinic.clinicName}
                  </h1>
                  {addressParts.length > 0 && (
                    <p className="mt-2 flex items-start gap-1.5 text-sm text-white/85">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{addressParts.join(', ')}</span>
                    </p>
                  )}
                  <p className="mt-1.5 flex items-center gap-1.5 text-sm text-white/85">
                    <Phone className="h-4 w-4 shrink-0" />
                    <span>{activeBranch?.phone || data.clinic.phone}</span>
                  </p>
                </div>
                <div className="rounded-xl bg-white/15 px-3.5 py-2 text-right backdrop-blur-sm">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-white/80">
                    QR Booking
                  </div>
                  <div className="text-xs font-bold text-white">
                    {isGroupClinic
                      ? '1. Clinic → 2. Doctor → 3. Slot'
                      : '1. Doctor → 2. Slot → 3. Token'}
                  </div>
                </div>
              </div>
            </section>

            {/* Step 1 for Group Clinics: Choose a Clinic Branch */}
            {isGroupClinic && (
              <section
                className="rounded-2xl border border-[#E6ECF7] bg-white p-5 shadow-sm"
                data-testid="section-group-branch-selector"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-[#172C83]">
                      Step 1 of 2
                    </span>
                    <h2 className="mt-1.5 text-base font-extrabold text-[#172B4D]">
                      Choose Clinic Location
                    </h2>
                    <p className="text-xs text-[#718096]">
                      Select the branch you want to visit to see its mapped doctors and live slots.
                    </p>
                  </div>
                  {activeBranch && (
                    <button
                      type="button"
                      onClick={() => setSelectedBranchId(null)}
                      className="text-xs font-semibold text-[#315CEB] hover:text-[#172C83]"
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
                          'flex items-start justify-between gap-3 rounded-xl border p-4 text-left transition-all',
                          isSelected
                            ? 'border-[#315CEB] bg-[#EAF3FF]/70 ring-1 ring-[#315CEB]/30'
                            : 'border-[#DCE6F7] bg-white hover:border-[#93B4F5] hover:bg-[#F8FAFE]',
                        )}
                        data-testid={`button-select-branch-${branch.id}`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <Building2
                              className={cn(
                                'h-4 w-4 shrink-0',
                                isSelected ? 'text-[#172C83]' : 'text-[#5F6F86]',
                              )}
                            />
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
                            <p className="text-[11px] text-[#718096]">{branch.phone}</p>
                          )}
                        </div>
                        <span
                          className={cn(
                            'mt-0.5 inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                            isSelected
                              ? 'bg-[#172C83] text-white'
                              : 'bg-[#F4F7FC] text-[#4A5975]',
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
              <section className="rounded-2xl border border-dashed border-[#C8DDF8] bg-white/80 p-8 text-center">
                <Stethoscope className="mx-auto h-9 w-9 text-[#315CEB]/70" />
                <h2 className="mt-2.5 text-sm font-bold text-[#172B4D]">
                  Select a clinic location above to view mapped doctors
                </h2>
                <p className="mt-1 text-xs text-[#718096]">
                  Each branch displays its own doctors, consultation slots, and live spot availability.
                </p>
              </section>
            ) : (
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    {isGroupClinic && (
                      <span className="inline-flex items-center rounded-full bg-[#EAF3FF] px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-[#172C83]">
                        Step 2 of 2
                      </span>
                    )}
                    <h2 className="mt-1 text-lg font-extrabold text-[#172B4D]">
                      {activeBranch
                        ? `Doctors at ${activeBranch.branchName} (${data.doctors.length})`
                        : `Select a Doctor to Book (${data.doctors.length})`}
                    </h2>
                  </div>
                </div>

                {data.doctors.length === 0 ? (
                  <div className="rounded-2xl border border-[#E6ECF7] bg-white p-8 text-center text-sm text-[#718096]">
                    No active doctors are mapped to this clinic yet.
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2">
                    {data.doctors.map((doc) => {
                      const slotWindows = summarizeUniqueSlotWindows(doc.slots || []);
                      const nextUnavail = doc.upcomingUnavailabilities?.[0] ?? null;
                      const bookingHref =
                        doc.doctorSharePath ||
                        `/c/${data.clinic.slug}/doctors/${doc.id}${
                          selectedBranchId ? `?branch=${selectedBranchId}` : ''
                        }`;
                      return (
                        <div
                          key={doc.id}
                          className="flex flex-col justify-between rounded-2xl border border-[#E6ECF7] bg-white p-5 shadow-sm transition-shadow hover:shadow-md"
                          data-testid={`public-clinic-doctor-${doc.id}`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-3">
                                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
                                  <Stethoscope className="h-5 w-5" />
                                </span>
                                <div>
                                  <Link
                                    href={bookingHref}
                                    className="font-bold text-[#172B4D] hover:text-[#315CEB]"
                                  >
                                    {doc.fullName}
                                  </Link>
                                  <p className="text-xs font-semibold text-[#315CEB]">
                                    {doc.specialization}
                                  </p>
                                </div>
                              </div>
                              {doc.consultationFee != null && (
                                <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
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
                                          : 'bg-[#F4F7FC] text-[#718096]',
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
                                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50/70 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                                    Leave: {formatIsoDateShort(nextUnavail.date)}
                                    {nextUnavail.isFullDay ? ' (Full day)' : ''}
                                  </span>
                                )}
                              </div>
                            )}

                            {doc.qualification && (
                              <p className="mt-2.5 text-xs text-[#4A5975]">{doc.qualification}</p>
                            )}
                            {doc.bio && (
                              <p className="mt-1.5 line-clamp-2 text-xs text-[#718096]">{doc.bio}</p>
                            )}

                            {/* Working Days & Predefined Slots */}
                            {(doc.clinicDays?.length > 0 || slotWindows.length > 0) && (
                              <div className="mt-3 space-y-1.5 rounded-xl bg-[#F8FAFE] p-2.5 text-[11px]">
                                {doc.clinicDays?.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1">
                                    <Calendar className="mr-0.5 h-3 w-3 text-[#315CEB]" />
                                    {doc.clinicDays.map((day) => (
                                      <span
                                        key={day}
                                        className="rounded bg-[#EAF3FF] px-1.5 py-0.5 font-bold text-[#172C83]"
                                      >
                                        {day}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {slotWindows.length > 0 ? (
                                  <div className="flex flex-wrap gap-1.5 text-[#4A5975]">
                                    {slotWindows.slice(0, 3).map((win) => (
                                      <span
                                        key={win}
                                        className="inline-flex items-center gap-1 rounded border border-[#E2EBF8] bg-white px-2 py-0.5 font-medium"
                                      >
                                        <Clock className="h-2.5 w-2.5 text-[#315CEB]" />
                                        {win}
                                      </span>
                                    ))}
                                    {slotWindows.length > 3 && (
                                      <span className="px-1 py-0.5 text-[#718096]">
                                        +{slotWindows.length - 3} more
                                      </span>
                                    )}
                                  </div>
                                ) : doc.clinicStartTime && doc.clinicEndTime ? (
                                  <div className="inline-flex items-center gap-1 text-[#4A5975]">
                                    <Clock className="h-3 w-3 text-[#315CEB]" />
                                    {formatSlotRange(doc.clinicStartTime, doc.clinicEndTime)}
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </div>

                          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1F5FB] pt-3 text-[11px] text-[#718096]">
                            <div className="flex flex-wrap items-center gap-3">
                              {doc.experienceYears != null && (
                                <span>{doc.experienceYears} yrs exp</span>
                              )}
                              {doc.avgConsultationMinutes != null && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" />~{doc.avgConsultationMinutes} min
                                </span>
                              )}
                            </div>
                            <Link
                              href={bookingHref}
                              className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:opacity-95"
                              data-testid={`link-doctor-book-${doc.id}`}
                            >
                              <CalendarPlus className="h-3.5 w-3.5" />
                              Book Slot
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
