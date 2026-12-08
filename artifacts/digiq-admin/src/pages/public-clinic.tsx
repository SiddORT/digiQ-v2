import { useEffect, useState } from 'react';
import { Link, useParams, useSearch } from 'wouter';
import {
  ArrowLeft,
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
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import { clinicApi, type PublicClinicResponse } from '@/lib/clinic-api';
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

  const activeBranch = data?.branches.find((b) => b.id === selectedBranchId) ?? null;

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
        <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3.5 sm:px-6">
          <Link href="/">
            <DigiQLogo imgClassName="h-10" />
          </Link>
          <Link
            href="/guest-booking"
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95"
          >
            <CalendarPlus className="h-3.5 w-3.5" />
            Book Token
          </Link>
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
                    {data.clinic.clinicType === 'group' ? 'Multi-Branch Clinic Group' : 'Verified DigiQ Clinic'}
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
                    Clinic Slug
                  </div>
                  <div className="font-mono text-sm font-bold">/c/{data.clinic.slug}</div>
                </div>
              </div>
            </section>

            {/* Branch Switcher for Group Clinics */}
            {data.branches.length > 0 && (
              <section className="rounded-2xl border border-[#E6ECF7] bg-white p-4 sm:p-5">
                <div className="mb-3 text-xs font-bold uppercase tracking-wider text-[#718096]">
                  Clinic Branches ({data.branches.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedBranchId(null)}
                    className={cn(
                      'rounded-xl border px-3.5 py-2 text-xs font-semibold transition-all',
                      !selectedBranchId
                        ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                        : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                  >
                    All Branches
                  </button>
                  {data.branches.map((branch) => (
                    <button
                      key={branch.id}
                      type="button"
                      onClick={() => setSelectedBranchId(branch.id)}
                      className={cn(
                        'rounded-xl border px-3.5 py-2 text-left text-xs font-semibold transition-all',
                        selectedBranchId === branch.id
                          ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                          : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                      )}
                    >
                      {branch.branchName} · {branch.city}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Doctors List */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-extrabold text-[#172B4D]">
                  Our Doctors ({data.doctors.length})
                </h2>
              </div>

              {data.doctors.length === 0 ? (
                <div className="rounded-2xl border border-[#E6ECF7] bg-white p-8 text-center text-sm text-[#718096]">
                  No active doctors listed yet for this selection.
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {data.doctors.map((doc) => {
                    const slotWindows = summarizeUniqueSlotWindows(doc.slots || []);
                    const nextUnavail = doc.upcomingUnavailabilities?.[0] ?? null;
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
                                  href={doc.doctorSharePath || `/c/${data.clinic.slug}/doctors/${doc.id}`}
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
                            {doc.branchName && (
                              <span className="inline-flex items-center gap-1 text-[#172C83]">
                                <MapPin className="h-3 w-3" />
                                {doc.branchName}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3">
                            <Link
                              href={doc.doctorSharePath || `/c/${data.clinic.slug}/doctors/${doc.id}`}
                              className="font-semibold text-[#172C83] hover:text-[#315CEB]"
                              data-testid={`link-doctor-schedule-${doc.id}`}
                            >
                              Schedule →
                            </Link>
                            <Link
                              href="/guest-booking"
                              className="font-semibold text-[#315CEB] hover:text-[#172C83]"
                            >
                              Book →
                            </Link>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
