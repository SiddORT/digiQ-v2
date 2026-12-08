import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Building2,
  CalendarOff,
  Clock,
  Loader2,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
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
  formatIsoDateLong,
  formatSlotRange,
  getDayOfWeekFromIsoDate,
  getTodayIsoLocal,
} from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

interface DoctorUnavailabilityDialogProps {
  doctor: ClinicDoctor | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDoctorUpdated: (updated: ClinicDoctor) => void;
  lockedBranchId?: string | null;
  lockedBranchName?: string | null;
}

export function DoctorUnavailabilityDialog({
  doctor,
  open,
  onOpenChange,
  onDoctorUpdated,
  lockedBranchId = null,
  lockedBranchName = null,
}: DoctorUnavailabilityDialogProps) {
  const { toast } = useToast();
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>(getTodayIsoLocal());
  const [mode, setMode] = useState<'full_day' | 'slots'>('full_day');
  const [selectedSlotIds, setSelectedSlotIds] = useState<string[]>([]);
  const [reason, setReason] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const mappings = doctor?.branchMappings ?? [];

  useEffect(() => {
    if (open) {
      setSelectedDate(getTodayIsoLocal());
      setMode('full_day');
      setSelectedSlotIds([]);
      setReason('');
      setFormError(null);
      if (lockedBranchId) {
        setSelectedBranchId(lockedBranchId);
      } else if (doctor?.branchMappings && doctor.branchMappings.length > 0) {
        setSelectedBranchId(doctor.branchMappings[0].branchId);
      } else {
        setSelectedBranchId('');
      }
    }
  }, [open, doctor?.id, lockedBranchId]);

  const effectiveBranchId = lockedBranchId || selectedBranchId || null;

  const activeMapping = useMemo(() => {
    if (!effectiveBranchId) return null;
    return mappings.find((m) => m.branchId === effectiveBranchId) ?? null;
  }, [mappings, effectiveBranchId]);

  const selectedDayOfWeek = useMemo(
    () => getDayOfWeekFromIsoDate(selectedDate),
    [selectedDate],
  );

  const slotsForSelectedDate = useMemo(() => {
    if (!doctor || !selectedDayOfWeek) return [];
    const sourceSlots = activeMapping ? activeMapping.slots : doctor.slots || [];
    return sourceSlots.filter((s) => s.dayOfWeek === selectedDayOfWeek);
  }, [doctor, activeMapping, selectedDayOfWeek]);

  const visibleUnavailabilities = useMemo(() => {
    if (!doctor) return [];
    if (activeMapping) return activeMapping.upcomingUnavailabilities || [];
    return doctor.upcomingUnavailabilities || [];
  }, [doctor, activeMapping]);

  // Reset selected slots when date or branch changes
  useEffect(() => {
    setSelectedSlotIds([]);
  }, [selectedDate, effectiveBranchId]);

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
      setFormError('Please pick a calendar date.');
      return;
    }
    if (mode === 'slots' && selectedSlotIds.length === 0) {
      setFormError('Select at least one slot on that date, or choose Full Day.');
      return;
    }

    setSaving(true);
    try {
      const res = await clinicApi.createDoctorUnavailability(doctor.id, {
        date: selectedDate,
        isFullDay: mode === 'full_day',
        slotIds: mode === 'slots' ? selectedSlotIds : [],
        reason: reason.trim() || null,
        branchId: effectiveBranchId,
      });
      onDoctorUpdated(res.doctor);
      setReason('');
      setSelectedSlotIds([]);
      toast({
        title: 'Unavailability saved',
        description:
          mode === 'full_day'
            ? `${doctor.fullName} marked unavailable for ${formatIsoDateLong(selectedDate)}.`
            : `Marked ${selectedSlotIds.length} slot(s) unavailable on ${formatIsoDateLong(selectedDate)}.`,
      });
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
      const res = await clinicApi.deleteDoctorUnavailability(doctor.id, entryId);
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
            Manage Unavailability — {doctor.fullName}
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
                onValueChange={setSelectedBranchId}
              >
                <SelectTrigger
                  className="h-10 rounded-xl"
                  data-testid="select-unavailability-branch"
                >
                  <SelectValue placeholder="Choose clinic" />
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
                onChange={(e) => setSelectedDate(e.target.value)}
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

          {mode === 'slots' && (
            <div className="space-y-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3">
              <div className="text-xs font-bold text-[#172B4D]">
                Predefined slots on {selectedDayOfWeek || 'selected day'}
              </div>
              {slotsForSelectedDate.length === 0 ? (
                <p className="text-xs text-[#718096]">
                  No predefined slots are configured for {selectedDayOfWeek}. Edit this doctor to
                  add weekly slots, or mark the full day unavailable.
                </p>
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
                Mark Unavailable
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
              className="max-h-52 space-y-2 overflow-y-auto pr-1"
              data-testid="list-doctor-unavailabilities"
            >
              {visibleUnavailabilities.map((entry) => (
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
                    disabled={removingId === entry.id}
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
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
