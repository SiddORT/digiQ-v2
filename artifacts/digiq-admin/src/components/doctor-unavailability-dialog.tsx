import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CalendarOff,
  CalendarRange,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDoctorName } from '@/lib/doctor-name';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { clinicApi, type ClinicDoctor } from '@/lib/clinic-api';
import {
  addDaysIso,
  countInclusiveDays,
  findNearestWorkingDate,
  formatIsoDateLong,
  formatIsoDateShort,
  formatSlotRange,
  getConfiguredWorkingDays,
  getDayOfWeekFromIsoDate,
  getTodayIsoLocal,
  groupUnavailabilityEntries,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

const MAX_UNAVAILABILITY_RANGE_DAYS = 90;

export interface DoctorUnavailabilityApiAdapter {
  createDoctorUnavailability: typeof clinicApi.createDoctorUnavailability;
  deleteDoctorUnavailability: typeof clinicApi.deleteDoctorUnavailability;
  bulkDeleteDoctorUnavailabilities: typeof clinicApi.bulkDeleteDoctorUnavailabilities;
}

interface DoctorUnavailabilityDialogProps {
  doctor: ClinicDoctor | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDoctorUpdated: (updated: ClinicDoctor) => void;
  lockedBranchId?: string | null;
  lockedBranchName?: string | null;
  api?: DoctorUnavailabilityApiAdapter;
}

export function DoctorUnavailabilityDialog({
  doctor,
  open,
  onOpenChange,
  onDoctorUpdated,
  lockedBranchId = null,
  lockedBranchName = null,
  api,
}: DoctorUnavailabilityDialogProps) {
  const unavailabilityApi = api ?? clinicApi;
  const { toast } = useToast();
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [dateSelectionMode, setDateSelectionMode] = useState<'single' | 'range'>('single');
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIsoLocal());
  const [endDate, setEndDate] = useState<string>(getTodayIsoLocal());
  const [mode, setMode] = useState<'full_day' | 'slots'>('full_day');
  const [selectedSlotIds, setSelectedSlotIds] = useState<string[]>([]);
  const [reason, setReason] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removingRangeKey, setRemovingRangeKey] = useState<string | null>(null);
  const [expandedRanges, setExpandedRanges] = useState<Record<string, boolean>>({});

  const mappings = doctor?.branchMappings ?? [];

  useEffect(() => {
    if (open) {
      const today = getTodayIsoLocal();
      let initialBranchId = '';
      if (lockedBranchId) {
        initialBranchId = lockedBranchId;
      } else if (doctor?.branchMappings && doctor.branchMappings.length > 0) {
        initialBranchId = doctor.branchMappings[0].branchId;
      }
      const initialMapping = initialBranchId
        ? (doctor?.branchMappings ?? []).find((m) => m.branchId === initialBranchId) ?? null
        : null;
      const initialSlots = initialMapping ? initialMapping.slots : doctor?.slots || [];
      const defaultDate = findNearestWorkingDate(initialSlots, today);

      setSelectedBranchId(initialBranchId);
      setDateSelectionMode('single');
      setSelectedDate(defaultDate);
      setEndDate(defaultDate);
      setMode('full_day');
      setSelectedSlotIds([]);
      setReason('');
      setFormError(null);
      setExpandedRanges({});
    }
  }, [open, doctor?.id, lockedBranchId]);

  const effectiveBranchId =
    lockedBranchId ||
    (selectedBranchId && mappings.some((m) => m.branchId === selectedBranchId)
      ? selectedBranchId
      : (mappings[0]?.branchId ?? null));

  const activeMapping = useMemo(() => {
    if (!effectiveBranchId) return null;
    return mappings.find((m) => m.branchId === effectiveBranchId) ?? null;
  }, [mappings, effectiveBranchId]);

  const selectedBranchLabel = activeMapping
    ? `${activeMapping.branchName}${activeMapping.city ? ` · ${activeMapping.city}` : ''}`
    : '';

  const activeSlots = useMemo(() => {
    if (!doctor) return [];
    return activeMapping ? activeMapping.slots : doctor.slots || [];
  }, [doctor, activeMapping]);

  const configuredWorkingDays = useMemo(
    () => getConfiguredWorkingDays(activeSlots),
    [activeSlots],
  );

  const selectedDayOfWeek = useMemo(
    () => getDayOfWeekFromIsoDate(selectedDate),
    [selectedDate],
  );

  const slotsForSelectedDate = useMemo(() => {
    if (!selectedDayOfWeek) return [];
    return activeSlots.filter((s) => s.dayOfWeek === selectedDayOfWeek);
  }, [activeSlots, selectedDayOfWeek]);

  const nextWorkingDateFromSelected = useMemo(() => {
    if (configuredWorkingDays.length === 0) return null;
    const today = getTodayIsoLocal();
    const anchor = selectedDate && selectedDate >= today ? selectedDate : today;
    return findNearestWorkingDate(activeSlots, anchor);
  }, [activeSlots, configuredWorkingDays.length, selectedDate]);

  const rangeDayCount = useMemo(() => {
    if (dateSelectionMode !== 'range' || !selectedDate || !endDate) return null;
    return countInclusiveDays(selectedDate, endDate);
  }, [dateSelectionMode, selectedDate, endDate]);

  const visibleUnavailabilities = useMemo(() => {
    if (!doctor) return [];
    if (activeMapping) return activeMapping.upcomingUnavailabilities || [];
    return doctor.upcomingUnavailabilities || [];
  }, [doctor, activeMapping]);

  const groupedUnavailabilities = useMemo(
    () => groupUnavailabilityEntries(visibleUnavailabilities),
    [visibleUnavailabilities],
  );

  // Reset selected slots when date or branch changes
  useEffect(() => {
    setSelectedSlotIds([]);
  }, [selectedDate, effectiveBranchId]);

  useEffect(() => {
    setExpandedRanges({});
  }, [effectiveBranchId]);

  function handleBranchChange(nextBranchId: string) {
    setSelectedBranchId(nextBranchId);
    setFormError(null);
    const nextMapping = mappings.find((m) => m.branchId === nextBranchId) ?? null;
    const nextSlots = nextMapping ? nextMapping.slots : doctor?.slots || [];
    const currentDow = getDayOfWeekFromIsoDate(selectedDate);
    const hasSlotsOnCurrentDate =
      Boolean(currentDow) && nextSlots.some((s) => s.dayOfWeek === currentDow);
    if (!hasSlotsOnCurrentDate && nextSlots.length > 0) {
      const nextDate = findNearestWorkingDate(nextSlots, getTodayIsoLocal());
      setSelectedDate(nextDate);
      if (endDate < nextDate) {
        setEndDate(nextDate);
      }
    }
  }

  function handleDateSelectionModeChange(nextMode: 'single' | 'range') {
    setDateSelectionMode(nextMode);
    setFormError(null);
    if (nextMode === 'range') {
      if (!endDate || (selectedDate && endDate < selectedDate)) {
        setEndDate(selectedDate || getTodayIsoLocal());
      }
    }
  }

  function handleStartDateChange(nextDate: string) {
    setSelectedDate(nextDate);
    setFormError(null);
    if (dateSelectionMode === 'range' && nextDate && (!endDate || endDate < nextDate)) {
      setEndDate(nextDate);
    }
  }

  function toggleSlotId(slotId: string) {
    setSelectedSlotIds((prev) =>
      prev.includes(slotId) ? prev.filter((id) => id !== slotId) : [...prev, slotId],
    );
  }

  async function handleAddUnavailability(e: FormEvent) {
    e.preventDefault();
    if (!doctor) return;
    setFormError(null);

    if (!selectedDate) {
      setFormError(
        dateSelectionMode === 'range'
          ? 'Please pick a start date.'
          : 'Please pick a calendar date.',
      );
      return;
    }

    if (dateSelectionMode === 'range') {
      if (!endDate) {
        setFormError('Please pick an end date.');
        return;
      }
      const days = countInclusiveDays(selectedDate, endDate);
      if (days === null || days < 1) {
        setFormError('End date must be on or after the start date.');
        return;
      }
      if (days > MAX_UNAVAILABILITY_RANGE_DAYS) {
        setFormError(`Date range cannot exceed ${MAX_UNAVAILABILITY_RANGE_DAYS} days.`);
        return;
      }
    } else if (mode === 'slots' && selectedSlotIds.length === 0) {
      setFormError('Select at least one slot on that date, or choose Full Day.');
      return;
    }

    setSaving(true);
    try {
      const isRange = dateSelectionMode === 'range';
      const res = await unavailabilityApi.createDoctorUnavailability(doctor.id, {
        date: selectedDate,
        endDate: isRange ? endDate : null,
        isFullDay: isRange ? true : mode === 'full_day',
        slotIds: !isRange && mode === 'slots' ? selectedSlotIds : [],
        reason: reason.trim() || null,
        branchId: effectiveBranchId,
      });
      onDoctorUpdated(res.doctor);
      setReason('');
      setSelectedSlotIds([]);

      if (isRange && endDate > selectedDate) {
        const days = countInclusiveDays(selectedDate, endDate) ?? res.created.length;
        toast({
          title: 'Unavailability range saved',
          description: `${formatDoctorName(doctor)} marked unavailable for ${days} days (${formatIsoDateLong(selectedDate)} – ${formatIsoDateLong(endDate)}).`,
        });
      } else {
        toast({
          title: 'Unavailability saved',
          description:
            isRange || mode === 'full_day'
              ? `${formatDoctorName(doctor)} marked unavailable for ${formatIsoDateLong(selectedDate)}.`
              : `Marked ${selectedSlotIds.length} slot(s) unavailable on ${formatIsoDateLong(selectedDate)}.`,
        });
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Could not save unavailability.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveUnavailability(entryId: string) {
    if (!doctor) return;
    setRemovingId(entryId);
    try {
      const res = await unavailabilityApi.deleteDoctorUnavailability(doctor.id, entryId);
      onDoctorUpdated(res.doctor);
      toast({
        title: 'Unavailability removed',
        description: 'The doctor schedule has been restored for that date.',
      });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not remove entry',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setRemovingId(null);
    }
  }

  async function handleRemoveUnavailabilityRange(
    rangeKey: string,
    entryIds: string[],
    startDate: string,
    endDate: string,
  ) {
    if (!doctor || entryIds.length === 0) return;
    setRemovingRangeKey(rangeKey);
    try {
      const res = await unavailabilityApi.bulkDeleteDoctorUnavailabilities(doctor.id, {
        ids: entryIds,
        branchId: effectiveBranchId,
      });
      onDoctorUpdated(res.doctor);
      setExpandedRanges((prev) => {
        if (!prev[rangeKey]) return prev;
        const next = { ...prev };
        delete next[rangeKey];
        return next;
      });
      toast({
        title: 'Unavailability range removed',
        description: `Restored ${res.deletedCount} ${res.deletedCount === 1 ? 'day' : 'days'} (${formatIsoDateShort(startDate)} – ${formatIsoDateShort(endDate)}).`,
      });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: 'Could not remove range',
        description: err instanceof Error ? err.message : 'Please try again.',
      });
    } finally {
      setRemovingRangeKey(null);
    }
  }

  function toggleRangeExpanded(rangeKey: string) {
    setExpandedRanges((prev) => ({
      ...prev,
      [rangeKey]: !prev[rangeKey],
    }));
  }

  if (!doctor) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        data-testid="dialog-doctor-unavailability"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-extrabold text-[#172B4D]">
            <CalendarOff className="h-5 w-5 text-rose-600" />
            Manage Unavailability — {formatDoctorName(doctor)}
          </DialogTitle>
          <DialogDescription>
            Mark specific dates when this doctor is unavailable for the full day or selected
            predefined slots. Changes appear immediately on public QR pages.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleAddUnavailability} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{formError}</span>
            </div>
          )}

          {lockedBranchId && lockedBranchName ? (
            <div className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3 py-2 text-xs font-semibold text-[#172C83]">
              <Building2 className="h-3.5 w-3.5 text-[#315CEB]" />
              <span>Clinic: {lockedBranchName}</span>
            </div>
          ) : mappings.length > 0 ? (
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-[#172B4D]">
                Clinic / Branch <span className="text-red-500">*</span>
              </Label>
              <Select
                value={effectiveBranchId || ''}
                onValueChange={handleBranchChange}
              >
                <SelectTrigger
                  className="h-10 rounded-xl"
                  data-testid="select-unavailability-branch"
                >
                  <SelectValue placeholder="Choose clinic">
                    {selectedBranchLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {mappings.map((m) => (
                    <SelectItem key={m.branchId} value={m.branchId}>
                      {m.branchName}
                      {m.city ? ` · ${m.city}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-[#172B4D]">Duration</Label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => handleDateSelectionModeChange('single')}
                className={cn(
                  'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition-all',
                  dateSelectionMode === 'single'
                    ? 'border-[#315CEB] bg-[#EEF4FF] text-[#172C83] ring-1 ring-[#315CEB]/40'
                    : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                )}
                data-testid="button-unavail-single-day"
              >
                <CalendarOff className="h-3.5 w-3.5" />
                Single Day
              </button>
              <button
                type="button"
                onClick={() => handleDateSelectionModeChange('range')}
                className={cn(
                  'inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border text-xs font-bold transition-all',
                  dateSelectionMode === 'range'
                    ? 'border-[#315CEB] bg-[#EEF4FF] text-[#172C83] ring-1 ring-[#315CEB]/40'
                    : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                )}
                data-testid="button-unavail-date-range"
              >
                <CalendarRange className="h-3.5 w-3.5" />
                Date Range
              </button>
            </div>
          </div>

          {dateSelectionMode === 'single' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="unavail-date" className="text-xs font-semibold text-[#172B4D]">
                  Date <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="unavail-date"
                  type="date"
                  required
                  min={getTodayIsoLocal()}
                  value={selectedDate}
                  onChange={(e) => handleStartDateChange(e.target.value)}
                  className="h-10 rounded-xl"
                  data-testid="input-unavailability-date"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">Scope</Label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMode('full_day')}
                    className={cn(
                      'h-10 rounded-xl border text-xs font-bold transition-all',
                      mode === 'full_day'
                        ? 'border-rose-500 bg-rose-50 text-rose-700 ring-1 ring-rose-400'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-unavail-full-day"
                  >
                    Full Day
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('slots')}
                    className={cn(
                      'h-10 rounded-xl border text-xs font-bold transition-all',
                      mode === 'slots'
                        ? 'border-rose-500 bg-rose-50 text-rose-700 ring-1 ring-rose-400'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-unavail-slots"
                  >
                    Specific Slots
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="unavail-date" className="text-xs font-semibold text-[#172B4D]">
                    From Date <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="unavail-date"
                    type="date"
                    required
                    min={getTodayIsoLocal()}
                    value={selectedDate}
                    onChange={(e) => handleStartDateChange(e.target.value)}
                    className="h-10 rounded-xl"
                    data-testid="input-unavailability-date"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="unavail-end-date" className="text-xs font-semibold text-[#172B4D]">
                    To Date <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="unavail-end-date"
                    type="date"
                    required
                    min={selectedDate || getTodayIsoLocal()}
                    max={
                      selectedDate
                        ? addDaysIso(selectedDate, MAX_UNAVAILABILITY_RANGE_DAYS - 1)
                        : undefined
                    }
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setFormError(null);
                    }}
                    className="h-10 rounded-xl"
                    data-testid="input-unavailability-end-date"
                  />
                </div>
              </div>

              {rangeDayCount !== null && (
                <div
                  className={cn(
                    'rounded-xl border px-3 py-2 text-xs',
                    rangeDayCount < 1 || rangeDayCount > MAX_UNAVAILABILITY_RANGE_DAYS
                      ? 'border-red-200 bg-red-50 font-medium text-red-700'
                      : 'border-[#DCE6F7] bg-[#F8FAFE] text-[#4A5975]',
                  )}
                  data-testid="text-unavailability-range-summary"
                >
                  {rangeDayCount < 1 ? (
                    'End date must be on or after the start date.'
                  ) : rangeDayCount > MAX_UNAVAILABILITY_RANGE_DAYS ? (
                    `Date range cannot exceed ${MAX_UNAVAILABILITY_RANGE_DAYS} days (selected ${rangeDayCount} days).`
                  ) : (
                    <>
                      Marks{' '}
                      <span className="font-bold text-[#172B4D]">
                        {rangeDayCount} {rangeDayCount === 1 ? 'day' : 'days'}
                      </span>{' '}
                      unavailable for the full day (
                      {rangeDayCount === 1
                        ? formatIsoDateShort(selectedDate)
                        : `${formatIsoDateShort(selectedDate)} – ${formatIsoDateShort(endDate)}`}
                      ).
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {dateSelectionMode === 'single' && mode === 'slots' && (
            <div className="space-y-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3">
              <div className="text-xs font-bold text-[#172B4D]">
                Predefined slots on {selectedDayOfWeek || 'selected day'}
              </div>
              {slotsForSelectedDate.length === 0 ? (
                configuredWorkingDays.length > 0 ? (
                  <div className="space-y-2.5">
                    <p className="text-xs text-[#4A5975]">
                      No predefined slots are configured for {selectedDayOfWeek}. Configured
                      working days:{' '}
                      <span className="font-bold text-[#172B4D]">
                        {configuredWorkingDays.join(', ')}
                      </span>
                      .
                    </p>
                    {nextWorkingDateFromSelected && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          handleStartDateChange(nextWorkingDateFromSelected);
                        }}
                        className="h-8 rounded-lg border-[#BBD0F7] bg-white px-2.5 text-xs font-semibold text-[#172C83] hover:bg-[#EAF3FF]"
                        data-testid="button-jump-next-working-day"
                      >
                        Jump to next working day ({formatIsoDateShort(nextWorkingDateFromSelected)})
                        <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[#718096]">
                    No predefined slots are configured for {selectedDayOfWeek}. Edit this doctor to
                    add weekly slots, or mark the full day unavailable.
                  </p>
                )
              ) : (
                <div className="flex flex-wrap gap-2">
                  {slotsForSelectedDate.map((slot) => {
                    const checked = selectedSlotIds.includes(slot.id);
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => toggleSlotId(slot.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-all',
                          checked
                            ? 'border-rose-500 bg-rose-50 text-rose-700 ring-1 ring-rose-300'
                            : 'border-[#D8E2F2] bg-white text-[#172B4D] hover:bg-[#EAF3FF]',
                        )}
                        data-testid={`button-select-unavail-slot-${slot.id}`}
                      >
                        <Clock className="h-3 w-3" />
                        {formatSlotRange(slot.startTime, slot.endTime)}
                        {slot.label ? ` (${slot.label})` : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="unavail-reason" className="text-xs font-semibold text-[#172B4D]">
              Reason (optional)
            </Label>
            <Input
              id="unavail-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={255}
              placeholder="e.g. Medical conference, Personal leave, Hospital rounds"
              className="h-10 rounded-xl"
              data-testid="input-unavailability-reason"
            />
          </div>

          <Button
            type="submit"
            disabled={saving}
            className="w-full rounded-xl bg-rose-600 text-xs font-bold text-white hover:bg-rose-700"
            data-testid="button-save-unavailability"
          >
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <CalendarOff className="mr-2 h-4 w-4" />
                {dateSelectionMode === 'range' &&
                rangeDayCount !== null &&
                rangeDayCount > 1 &&
                rangeDayCount <= MAX_UNAVAILABILITY_RANGE_DAYS
                  ? `Mark ${rangeDayCount} Days Unavailable`
                  : 'Mark Unavailable'}
              </>
            )}
          </Button>
        </form>

        {/* Upcoming Unavailabilities List */}
        <div className="mt-2 border-t border-[#E6ECF7] pt-4">
          <div className="mb-2.5 flex items-center justify-between">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#4A5975]">
              Upcoming Unavailable Dates
              {activeMapping ? ` — ${activeMapping.branchName}` : ''} ({visibleUnavailabilities.length})
            </h4>
          </div>

          {visibleUnavailabilities.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#D8E2F2] bg-[#F8FAFE] px-4 py-5 text-center text-xs text-[#718096]">
              No upcoming unavailability dates marked{activeMapping ? ` for ${activeMapping.branchName}` : ' for this doctor'}.
            </div>
          ) : (
            <div
              className="max-h-60 space-y-2 overflow-y-auto pr-1"
              data-testid="list-doctor-unavailabilities"
            >
              {groupedUnavailabilities.map((item) => {
                if (item.kind === 'single') {
                  const { entry } = item;
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-rose-200/80 bg-rose-50/40 px-3 py-2.5"
                      data-testid={`unavailability-row-${entry.id}`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-[#172B4D]">
                          <span>{formatIsoDateLong(entry.date)}</span>
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                            {entry.isFullDay
                              ? 'Full Day'
                              : entry.slotStartTime && entry.slotEndTime
                                ? `${formatSlotRange(entry.slotStartTime, entry.slotEndTime)}${entry.slotLabel ? ` · ${entry.slotLabel}` : ''}`
                                : 'Specific Slot'}
                          </span>
                        </div>
                        {entry.reason && (
                          <p className="mt-0.5 truncate text-[11px] text-[#718096]">
                            {entry.reason}
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={removingId === entry.id || removingRangeKey !== null}
                        onClick={() => handleRemoveUnavailability(entry.id)}
                        className="h-8 w-8 shrink-0 rounded-lg p-0 text-rose-600 hover:bg-rose-100 hover:text-rose-700"
                        aria-label="Remove unavailability"
                        data-testid={`button-remove-unavailability-${entry.id}`}
                      >
                        {removingId === entry.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                      </Button>
                    </div>
                  );
                }

                const isExpanded = Boolean(expandedRanges[item.key]);
                const isRemovingThisRange = removingRangeKey === item.key;
                const spansYears = item.startDate.slice(0, 4) !== item.endDate.slice(0, 4);
                const rangeLabel = spansYears
                  ? `${formatIsoDateLong(item.startDate)} – ${formatIsoDateLong(item.endDate)}`
                  : `${formatIsoDateShort(item.startDate)} – ${formatIsoDateShort(item.endDate)}`;

                return (
                  <div
                    key={item.key}
                    className="rounded-xl border border-rose-200/90 bg-rose-50/50"
                    data-testid={`unavailability-range-${item.startDate}-${item.endDate}`}
                  >
                    <div className="flex items-start justify-between gap-2 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-[#172B4D]">
                          <CalendarRange className="h-3.5 w-3.5 shrink-0 text-rose-600" />
                          <span>{rangeLabel}</span>
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                            Full Day · {item.entries.length} days
                          </span>
                        </div>
                        {item.reason && (
                          <p className="mt-0.5 truncate text-[11px] text-[#718096]">
                            {item.reason}
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleRangeExpanded(item.key)}
                          className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#315CEB] hover:text-[#172C83]"
                          data-testid={`button-toggle-unavailability-range-${item.startDate}-${item.endDate}`}
                        >
                          {isExpanded ? (
                            <>
                              Hide individual days
                              <ChevronUp className="h-3 w-3" />
                            </>
                          ) : (
                            <>
                              View {item.entries.length} individual days
                              <ChevronDown className="h-3 w-3" />
                            </>
                          )}
                        </button>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isRemovingThisRange || removingId !== null}
                        onClick={() =>
                          handleRemoveUnavailabilityRange(
                            item.key,
                            item.entries.map((e) => e.id),
                            item.startDate,
                            item.endDate,
                          )
                        }
                        className="h-8 shrink-0 rounded-lg border-rose-200 bg-white px-2.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100 hover:text-rose-800"
                        data-testid={`button-remove-unavailability-range-${item.startDate}-${item.endDate}`}
                      >
                        {isRemovingThisRange ? (
                          <>
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                            Clearing...
                          </>
                        ) : (
                          <>
                            <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                            Clear Range
                          </>
                        )}
                      </Button>
                    </div>

                    {isExpanded && (
                      <div className="space-y-1 border-t border-rose-200/70 bg-white/70 px-3 py-2">
                        {item.entries.map((entry) => (
                          <div
                            key={entry.id}
                            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs hover:bg-rose-50/60"
                            data-testid={`unavailability-row-${entry.id}`}
                          >
                            <span className="font-medium text-[#172B4D]">
                              {formatIsoDateLong(entry.date)}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={removingId === entry.id || isRemovingThisRange}
                              onClick={() => handleRemoveUnavailability(entry.id)}
                              className="h-7 w-7 shrink-0 rounded-md p-0 text-rose-600 hover:bg-rose-100 hover:text-rose-700"
                              aria-label={`Remove unavailability for ${formatIsoDateLong(entry.date)}`}
                              data-testid={`button-remove-unavailability-${entry.id}`}
                            >
                              {removingId === entry.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3 w-3" />
                              )}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
