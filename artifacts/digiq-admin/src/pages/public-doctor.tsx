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
  Users,
} from 'lucide-react';
import { DigiQLogo } from '@/components/brand-logo';
import { Button } from '@/components/ui/button';
import {
  clinicApi,
  DAYS_OF_WEEK,
  type PublicDoctorResponse,
} from '@/lib/clinic-api';
import {
  formatIsoDateShort,
  formatSlotRange,
  groupSlotsByDay,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

export default function PublicDoctorPage() {
  const params = useParams<{ slug: string; doctorId: string }>();
  const search = useSearch();
  const initialBranch = new URLSearchParams(search).get('branch');
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(initialBranch);
  const [data, setData] = useState<PublicDoctorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!params.slug || !params.doctorId) return;
    let active = true;
    setLoading(true);
    setError(null);
    clinicApi
      .getPublicDoctor(params.slug, params.doctorId, selectedBranchId)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Doctor profile not found.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [params.slug, params.doctorId, selectedBranchId]);

  const addressParts = data?.branch
    ? [
        data.branch.addressLine1,
        data.branch.addressLine2,
        data.branch.city,
        data.branch.state,
        data.branch.pincode,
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

  const groupedSlots = data ? groupSlotsByDay(data.doctor.slots) : null;

  return (
    <div className="min-h-[100dvh] bg-[#F4F7FC]">
      <header className="border-b border-[#E6ECF7] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/">
              <DigiQLogo imgClassName="h-10" />
            </Link>
            {params.slug && (
              <Link
                href={`/c/${params.slug}`}
                className="hidden items-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-1.5 text-xs font-semibold text-[#172C83] transition-colors hover:bg-[#EAF3FF] sm:inline-flex"
                data-testid="link-back-to-clinic"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                All Clinic Doctors
              </Link>
            )}
          </div>
          <Link
            href="/guest-booking"
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#087DE5] to-[#12BFD0] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95"
            data-testid="link-public-doctor-book"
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
            Loading doctor schedule...
          </div>
        ) : error || !data ? (
          <div className="rounded-2xl border border-[#E6ECF7] bg-white p-10 text-center">
            <Stethoscope className="mx-auto h-10 w-10 text-[#9AA8C2]" />
            <h1 className="mt-3 text-lg font-bold text-[#172B4D]">Doctor Not Found</h1>
            <p className="mt-1 text-sm text-[#718096]">
              {error || 'This doctor QR link is invalid or the doctor is currently inactive.'}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {params.slug && (
                <Link href={`/c/${params.slug}`}>
                  <Button variant="outline" className="rounded-xl">
                    <Users className="mr-1.5 h-4 w-4" />
                    View All Clinic Doctors
                  </Button>
                </Link>
              )}
              <Link href="/">
                <Button variant="outline" className="rounded-xl">
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back to DigiQ
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Clinic Context Banner */}
            <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#172C83] via-[#315CEB] to-[#087DE5] p-6 text-white shadow-lg sm:p-7">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-white/95">
                    <Building2 className="h-3.5 w-3.5" />
                    {data.clinic.clinicName}
                    {data.branch ? ` · ${data.branch.branchName}` : ''}
                  </div>
                  <h1
                    className="pt-1 text-2xl font-extrabold tracking-tight sm:text-3xl"
                    data-testid="public-doctor-name"
                  >
                    {data.doctor.fullName}
                  </h1>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-white/90">
                    <span className="font-semibold">{data.doctor.specialization}</span>
                    {data.doctor.qualification && (
                      <>
                        <span className="text-white/50">·</span>
                        <span>{data.doctor.qualification}</span>
                      </>
                    )}
                  </div>
                  {addressParts.length > 0 && (
                    <p className="flex items-start gap-1.5 pt-1 text-xs text-white/85 sm:text-sm">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{addressParts.join(', ')}</span>
                    </p>
                  )}
                  <p className="flex items-center gap-1.5 text-xs text-white/85 sm:text-sm">
                    <Phone className="h-3.5 w-3.5 shrink-0" />
                    <span>{data.branch?.phone || data.clinic.phone}</span>
                  </p>
                </div>

                <div className="flex flex-col items-end gap-2">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold shadow-sm',
                      data.doctor.todayAvailability.status === 'available'
                        ? 'bg-emerald-400/20 text-emerald-100 ring-1 ring-emerald-200/40'
                        : data.doctor.todayAvailability.status === 'partial_unavailable'
                          ? 'bg-amber-400/20 text-amber-100 ring-1 ring-amber-200/40'
                          : data.doctor.todayAvailability.status === 'unavailable_today'
                            ? 'bg-rose-400/25 text-rose-100 ring-1 ring-rose-200/40'
                            : 'bg-white/15 text-white/90 ring-1 ring-white/25',
                    )}
                    data-testid="public-doctor-today-status"
                  >
                    {data.doctor.todayAvailability.status === 'available' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <CalendarOff className="h-3.5 w-3.5" />
                    )}
                    {data.doctor.todayAvailability.label}
                  </span>
                  {data.doctor.consultationFee != null && (
                    <div className="rounded-xl bg-white/15 px-3.5 py-2 text-right backdrop-blur-sm">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-white/75">
                        Consultation Fee
                      </div>
                      <div className="inline-flex items-center text-base font-extrabold">
                        <IndianRupee className="h-4 w-4" />
                        {data.doctor.consultationFee}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {(data.doctor.bio ||
                data.doctor.experienceYears != null ||
                data.doctor.avgConsultationMinutes != null) && (
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/15 pt-4 text-xs text-white/85">
                  {data.doctor.experienceYears != null && (
                    <span className="font-semibold">
                      {data.doctor.experienceYears} years experience
                    </span>
                  )}
                  {data.doctor.avgConsultationMinutes != null && (
                    <span className="inline-flex items-center gap-1 font-semibold">
                      <Clock className="h-3.5 w-3.5" />
                      ~{data.doctor.avgConsultationMinutes} min per consultation
                    </span>
                  )}
                  {data.doctor.bio && <p className="w-full text-white/85">{data.doctor.bio}</p>}
                </div>
              )}
            </section>

            {/* Clinic / Branch switcher when doctor practices at multiple clinics */}
            {data.mappedBranches && data.mappedBranches.length > 1 && (
              <section
                className="rounded-2xl border border-[#E6ECF7] bg-white p-4 sm:p-5"
                data-testid="section-public-doctor-branches"
              >
                <div className="mb-2.5 text-xs font-bold uppercase tracking-wider text-[#718096]">
                  Viewing Schedule At Clinic ({data.mappedBranches.length} Locations)
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.mappedBranches.map((b) => {
                    const isCurrent = (data.branch?.id ?? selectedBranchId) === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setSelectedBranchId(b.id)}
                        className={cn(
                          'rounded-xl border px-3.5 py-2 text-left text-xs font-semibold transition-all',
                          isCurrent
                            ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83]'
                            : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                        )}
                        data-testid={`button-public-doctor-branch-${b.id}`}
                      >
                        {b.branchName} · {b.city}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Weekly Predefined Schedule */}
            <section
              className="rounded-2xl border border-[#E6ECF7] bg-white p-5 shadow-sm sm:p-6"
              data-testid="section-public-weekly-schedule"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-extrabold text-[#172B4D]">
                    Weekly Clinic Schedule
                  </h2>
                  <p className="text-xs text-[#718096]">
                    Regular OPD days and predefined consultation slots
                  </p>
                </div>
                {data.doctor.clinicDays.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {DAYS_OF_WEEK.map((day) => {
                      const active = data.doctor.clinicDays.includes(day);
                      return (
                        <span
                          key={day}
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[11px] font-bold',
                            active
                              ? 'bg-[#EAF3FF] text-[#172C83]'
                              : 'bg-[#F4F7FC] text-[#9AA8C2]',
                          )}
                        >
                          {day}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              {data.doctor.slots.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-[#D8E2F2] bg-[#F8FAFE] p-4 text-xs text-[#718096]">
                  {data.doctor.clinicDays.length > 0 &&
                  data.doctor.clinicStartTime &&
                  data.doctor.clinicEndTime ? (
                    <span>
                      Practices on{' '}
                      <strong className="text-[#172B4D]">
                        {data.doctor.clinicDays.join(', ')}
                      </strong>{' '}
                      from{' '}
                      <strong className="text-[#172B4D]">
                        {formatSlotRange(
                          data.doctor.clinicStartTime,
                          data.doctor.clinicEndTime,
                        )}
                      </strong>
                      .
                    </span>
                  ) : (
                    'Schedule slots have not been published yet. Please contact the clinic reception.'
                  )}
                </div>
              ) : (
                <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                  {DAYS_OF_WEEK.filter((day) => (groupedSlots?.[day]?.length ?? 0) > 0).map(
                    (day) => (
                      <div
                        key={day}
                        className="rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] p-3.5"
                      >
                        <div className="text-xs font-extrabold uppercase tracking-wider text-[#172C83]">
                          {day}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {groupedSlots![day].map((slot) => (
                            <span
                              key={slot.id}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#D8E5FA] bg-white px-2.5 py-1 text-xs font-semibold text-[#172B4D]"
                            >
                              <Clock className="h-3 w-3 text-[#315CEB]" />
                              {formatSlotRange(slot.startTime, slot.endTime)}
                              {slot.label && (
                                <span className="ml-1 rounded bg-[#EAF3FF] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                                  {slot.label}
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    ),
                  )}
                </div>
              )}
            </section>

            {/* Upcoming 14-Day Availability & Unavailability */}
            <section
              className="rounded-2xl border border-[#E6ECF7] bg-white p-5 shadow-sm sm:p-6"
              data-testid="section-public-upcoming-availability"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
                    <Calendar className="h-4.5 w-4.5 text-[#315CEB]" />
                    Upcoming Availability (Next 14 Days)
                  </h2>
                  <p className="text-xs text-[#718096]">
                    Live date and slot availability including scheduled doctor leaves
                  </p>
                </div>
                {data.doctor.upcomingUnavailabilities.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-3 py-1 text-xs font-bold text-rose-700">
                    <CalendarOff className="h-3.5 w-3.5" />
                    {data.doctor.upcomingUnavailabilities.length} unavailability notice
                    {data.doctor.upcomingUnavailabilities.length === 1 ? '' : 's'}
                  </span>
                )}
              </div>

              <div className="mt-4 divide-y divide-[#EEF2F9] rounded-xl border border-[#E6ECF7]">
                {data.upcomingDays.map((day) => (
                  <div
                    key={day.date}
                    className={cn(
                      'flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between',
                      day.isFullDayUnavailable
                        ? 'bg-rose-50/40'
                        : !day.isWorkingDay
                          ? 'bg-[#FAFBFD]'
                          : 'bg-white',
                    )}
                    data-testid={`upcoming-day-${day.date}`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          'w-28 shrink-0 text-xs font-bold',
                          day.isToday ? 'text-[#315CEB]' : 'text-[#172B4D]',
                        )}
                      >
                        {formatIsoDateShort(day.date)}
                        {day.isToday && (
                          <span className="ml-1.5 rounded bg-[#EAF3FF] px-1.5 py-0.5 text-[10px] font-bold text-[#172C83]">
                            Today
                          </span>
                        )}
                      </span>
                    </div>

                    <div className="flex flex-1 flex-wrap items-center gap-1.5 sm:justify-end">
                      {day.isFullDayUnavailable ? (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">
                          <CalendarOff className="h-3.5 w-3.5" />
                          Unavailable (Full Day)
                          {day.unavailabilityReason ? ` — ${day.unavailabilityReason}` : ''}
                        </span>
                      ) : !day.isWorkingDay ? (
                        <span className="text-xs font-medium text-[#9AA8C2]">
                          No OPD scheduled
                        </span>
                      ) : day.slots.length === 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Available
                        </span>
                      ) : (
                        day.slots.map((slot) => (
                          <span
                            key={slot.id}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold',
                              slot.isUnavailable
                                ? 'border-rose-200 bg-rose-50 text-rose-700 line-through decoration-rose-400'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-800',
                            )}
                            title={
                              slot.isUnavailable
                                ? slot.unavailabilityReason || 'Slot unavailable'
                                : 'Available slot'
                            }
                          >
                            {slot.isUnavailable ? (
                              <CalendarOff className="h-3 w-3 shrink-0 no-underline" />
                            ) : (
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                            )}
                            <span>{formatSlotRange(slot.startTime, slot.endTime)}</span>
                            {slot.label && (
                              <span className="text-[10px] opacity-80">({slot.label})</span>
                            )}
                            {slot.isUnavailable && (
                              <span className="ml-0.5 rounded bg-rose-100 px-1 py-0.5 text-[10px] font-bold no-underline">
                                Unavailable
                              </span>
                            )}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Footer Actions */}
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#DCE6F7] bg-white p-5">
              <Link href={`/c/${data.clinic.slug}`}>
                <Button variant="outline" className="rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#172C83]">
                  <Users className="mr-1.5 h-4 w-4" />
                  View All Doctors at {data.clinic.clinicName}
                </Button>
              </Link>
              <Link href="/guest-booking">
                <Button className="rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-xs font-semibold text-white hover:opacity-95">
                  <CalendarPlus className="mr-1.5 h-4 w-4" />
                  Proceed to Book Token
                </Button>
              </Link>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
