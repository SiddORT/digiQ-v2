import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Calendar,
  Check,
  ChevronDown,
  Clock,
  Copy,
  DoorOpen,
  Globe,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  DAYS_OF_WEEK,
  type ClinicOpdRoom,
  type DayOfWeek,
  type DoctorSlotPayload,
} from '@/lib/clinic-api';
import { cn } from '@/lib/utils';

export interface EditableSlot extends DoctorSlotPayload {
  clientKey: string;
}

interface DoctorScheduleEditorProps {
  slots: EditableSlot[];
  onChange: (nextSlots: EditableSlot[]) => void;
  rooms?: ClinicOpdRoom[];
  roomConflictError?: string | null;
}

type ScheduleMode = 'mon-sat-split' | 'mon-fri' | 'custom';
type CopyTarget = 'selected' | 'all-week';

const MON_SAT_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON_FRI_DAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

let slotKeyCounter = 0;

function makeKey(): string {
  slotKeyCounter += 1;
  return `slot-${Date.now()}-${slotKeyCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function matchesPreset(
  slots: EditableSlot[],
  days: DayOfWeek[],
  windows: Array<{ startTime: string; endTime: string }>,
): boolean {
  if (slots.length !== days.length * windows.length) return false;
  for (const day of days) {
    const daySlots = slots
      .filter((s) => s.dayOfWeek === day)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (daySlots.length !== windows.length) return false;
    for (let i = 0; i < windows.length; i++) {
      if (
        daySlots[i].startTime !== windows[i].startTime ||
        daySlots[i].endTime !== windows[i].endTime
      ) {
        return false;
      }
    }
  }
  return true;
}

function detectScheduleMode(slots: EditableSlot[]): ScheduleMode {
  if (
    matchesPreset(slots, MON_SAT_DAYS, [
      { startTime: '09:00', endTime: '13:00' },
      { startTime: '17:00', endTime: '20:00' },
    ])
  ) {
    return 'mon-sat-split';
  }
  if (
    matchesPreset(slots, MON_FRI_DAYS, [{ startTime: '09:00', endTime: '17:00' }])
  ) {
    return 'mon-fri';
  }
  return 'custom';
}

export function DoctorScheduleEditor({
  slots,
  onChange,
  rooms = [],
  roomConflictError = null,
}: DoctorScheduleEditorProps) {
  const [mode, setMode] = useState<ScheduleMode>(() => detectScheduleMode(slots));
  const [copiedFeedback, setCopiedFeedback] = useState<{
    day: DayOfWeek;
    summary: string;
  } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const activeDays = new Set<DayOfWeek>(slots.map((s) => s.dayOfWeek));
  const activeRooms = rooms.filter((r) => r.status === 'active');

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const detected = detectScheduleMode(slots);
    setMode((prev) => {
      if (prev === 'custom' && detected === 'custom') return 'custom';
      return detected;
    });
  }, [slots]);

  function toggleDay(day: DayOfWeek) {
    setMode('custom');
    if (activeDays.has(day)) {
      onChange(slots.filter((s) => s.dayOfWeek !== day));
    } else {
      const existingRoomId = slots.find((s) => s.roomId)?.roomId ?? null;
      onChange([
        ...slots,
        {
          clientKey: makeKey(),
          dayOfWeek: day,
          startTime: '09:00',
          endTime: '13:00',
          label: null,
          roomId: existingRoomId,
          onlineBookingEnabled: true,
        },
      ]);
    }
  }

  function addSlotForDay(day: DayOfWeek) {
    setMode('custom');
    const daySlots = slots
      .filter((s) => s.dayOfWeek === day)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    const last = daySlots[daySlots.length - 1];
    const defaultStart = last && last.endTime < '17:00' ? '17:00' : '14:00';
    const defaultEnd = defaultStart === '17:00' ? '20:00' : '17:00';
    onChange([
      ...slots,
      {
        clientKey: makeKey(),
        dayOfWeek: day,
        startTime: defaultStart,
        endTime: defaultEnd,
        label: null,
        roomId: last?.roomId ?? null,
        onlineBookingEnabled: true,
      },
    ]);
  }

  function updateSlot(
    clientKey: string,
    patch: Partial<Pick<EditableSlot, 'startTime' | 'endTime' | 'roomId' | 'onlineBookingEnabled'>>,
  ) {
    setMode('custom');
    onChange(
      slots.map((s) => (s.clientKey === clientKey ? { ...s, ...patch, label: null } : s)),
    );
  }

  function applyRoomToAllSlots(roomId: string | null) {
    onChange(slots.map((s) => ({ ...s, roomId })));
  }

  function removeSlot(clientKey: string) {
    setMode('custom');
    onChange(slots.filter((s) => s.clientKey !== clientKey));
  }

  function copySlotsFromDay(sourceDay: DayOfWeek, target: CopyTarget) {
    const sourceSlots = slots.filter((s) => s.dayOfWeek === sourceDay);
    if (sourceSlots.length === 0) return;

    const targetDays =
      target === 'all-week'
        ? DAYS_OF_WEEK.filter((d) => d !== sourceDay)
        : DAYS_OF_WEEK.filter((d) => activeDays.has(d) && d !== sourceDay);

    if (targetDays.length === 0) return;

    const targetDaySet = new Set<DayOfWeek>(targetDays);
    const preserved = slots.filter((s) => !targetDaySet.has(s.dayOfWeek));
    const cloned: EditableSlot[] = [];

    for (const day of targetDays) {
      for (const src of sourceSlots) {
        cloned.push({
          clientKey: makeKey(),
          id: null,
          dayOfWeek: day,
          startTime: src.startTime,
          endTime: src.endTime,
          label: null,
          roomId: src.roomId ?? null,
          onlineBookingEnabled: src.onlineBookingEnabled ?? true,
        });
      }
    }

    const nextSlots = [...preserved, ...cloned];
    setMode(detectScheduleMode(nextSlots));
    onChange(nextSlots);

    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    const summary =
      target === 'all-week'
        ? `Copied ${sourceDay}'s slots to all 7 days (Mon–Sun)`
        : `Copied ${sourceDay}'s slots to ${targetDays.length} other working day${targetDays.length === 1 ? '' : 's'}`;
    setCopiedFeedback({ day: sourceDay, summary });
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedFeedback(null);
      copyTimerRef.current = null;
    }, 2200);
  }

  function applyPreset(
    nextMode: Exclude<ScheduleMode, 'custom'>,
    days: DayOfWeek[],
    windows: Array<{ startTime: string; endTime: string }>,
  ) {
    const next: EditableSlot[] = [];
    for (const day of days) {
      for (const w of windows) {
        next.push({
          clientKey: makeKey(),
          dayOfWeek: day,
          startTime: w.startTime,
          endTime: w.endTime,
          label: null,
          onlineBookingEnabled: true,
        });
      }
    }
    setMode(nextMode);
    onChange(next);
  }

  function selectCustomMode() {
    setMode('custom');
  }

  return (
    <div
      className="space-y-4 rounded-2xl border border-[#DCE6F7] bg-[#F8FAFE] p-3 sm:p-4"
      data-testid="doctor-schedule-editor"
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <Label className="flex items-center gap-1.5 text-xs font-bold text-[#172B4D]">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
            Working Days & Predefined Time Slots
          </Label>
          <p className="mt-0.5 text-[11px] text-[#718096]">
            Choose a schedule preset or pick Custom to toggle any working days (Mon–Sun) and set time slots per day.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 lg:shrink-0">
          <button
            type="button"
            onClick={() =>
              applyPreset('mon-sat-split', MON_SAT_DAYS, [
                { startTime: '09:00', endTime: '13:00' },
                { startTime: '17:00', endTime: '20:00' },
              ])
            }
            className={cn(
              'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors',
              mode === 'mon-sat-split'
                ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                : 'border-[#D8E5FA] bg-white text-[#172C83] hover:bg-[#EAF3FF]',
            )}
            data-testid="button-preset-mon-sat-split"
          >
            <Sparkles
              className={cn(
                'h-3 w-3 shrink-0',
                mode === 'mon-sat-split' ? 'text-white' : 'text-[#315CEB]',
              )}
            />
            Mon–Sat (Morning + Evening)
          </button>
          <button
            type="button"
            onClick={() =>
              applyPreset('mon-fri', MON_FRI_DAYS, [
                { startTime: '09:00', endTime: '17:00' },
              ])
            }
            className={cn(
              'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors',
              mode === 'mon-fri'
                ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                : 'border-[#D8E5FA] bg-white text-[#172C83] hover:bg-[#EAF3FF]',
            )}
            data-testid="button-preset-mon-fri"
          >
            Mon–Fri (9–5)
          </button>
          <button
            type="button"
            onClick={selectCustomMode}
            className={cn(
              'inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-colors',
              mode === 'custom'
                ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                : 'border-[#D8E5FA] bg-white text-[#172C83] hover:bg-[#EAF3FF]',
            )}
            data-testid="button-preset-custom"
          >
            <SlidersHorizontal
              className={cn(
                'h-3 w-3 shrink-0',
                mode === 'custom' ? 'text-white' : 'text-[#315CEB]',
              )}
            />
            Custom
          </button>
        </div>
      </div>

      {/* Day Pills (Mon–Sun) */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold text-[#4A5975]">
          {mode === 'custom'
            ? 'Custom Working Days — toggle any days of the week:'
            : 'Working Days (click any day to customize):'}
        </div>
        <div className="grid grid-cols-7 gap-1 sm:flex sm:flex-wrap sm:gap-1.5">
          {DAYS_OF_WEEK.map((day) => {
            const isOn = activeDays.has(day);
            return (
              <button
                key={day}
                type="button"
                onClick={() => toggleDay(day)}
                className={cn(
                  'min-w-0 rounded-lg border px-1 py-2 text-center text-[11px] font-bold transition-all sm:px-3 sm:py-1.5 sm:text-xs',
                  isOn
                    ? 'border-[#315CEB] bg-[#172C83] text-white shadow-sm'
                    : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#EAF3FF]',
                )}
                data-testid={`button-toggle-day-${day}`}
              >
                {day}
              </button>
            );
          })}
        </div>
      </div>

      {roomConflictError && (
        <div
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800"
          role="alert"
          data-testid="room-conflict-alert"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span className="min-w-0 break-words">{roomConflictError}</span>
        </div>
      )}

      {rooms.length > 0 && slots.length > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-[#E2EAF7] bg-white px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:py-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#4A5975]">
            <DoorOpen className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
            Quick-assign OPD Room to all slots:
          </span>
          <select
            value=""
            onChange={(e) => {
              if (e.target.value === '__clear__') {
                applyRoomToAllSlots(null);
              } else if (e.target.value) {
                applyRoomToAllSlots(e.target.value);
              }
            }}
            className="h-9 w-full min-w-0 max-w-full rounded-lg border border-[#D8E2F2] bg-[#F8FAFE] px-2.5 text-xs font-medium text-[#172B4D] focus:border-[#315CEB] focus:outline-none sm:h-8 sm:w-auto sm:max-w-[260px]"
            data-testid="select-apply-room-all"
          >
            <option value="">Choose room to apply...</option>
            {activeRooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.roomName}
                {r.roomCode ? ` (${r.roomCode})` : ''}
              </option>
            ))}
            <option value="__clear__">Clear room from all slots</option>
          </select>
        </div>
      )}

      {/* Per-day Slot Rows */}
      <div className="sr-only" role="status" aria-live="polite">
        {copiedFeedback?.summary ?? ''}
      </div>
      {activeDays.size === 0 ? (
        <div className="rounded-xl border border-dashed border-[#CBD8EE] bg-white/70 px-4 py-4 text-center text-xs text-[#718096]">
          Select one or more days above (or pick a quick preset) to configure predefined time slots.
        </div>
      ) : (
        <div className="space-y-2.5">
          {DAYS_OF_WEEK.filter((day) => activeDays.has(day)).map((day) => {
            const daySlots = slots.filter((s) => s.dayOfWeek === day);
            const otherActiveDaysCount = activeDays.size - 1;
            const isCopied = copiedFeedback?.day === day;
            return (
              <div
                key={day}
                className="rounded-xl border border-[#E6ECF7] bg-white p-3"
                data-testid={`schedule-day-${day}`}
              >
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-extrabold text-[#172C83]">
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                    {day}
                    <span className="font-normal text-[#718096]">
                      ({daySlots.length} slot{daySlots.length === 1 ? '' : 's'})
                    </span>
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          title={isCopied ? copiedFeedback.summary : `Copy ${day} slots to other days`}
                          aria-label={`Copy ${day} slots to other days`}
                          className={cn(
                            'h-7 shrink-0 rounded-lg px-2 text-[11px] font-semibold transition-colors',
                            isCopied
                              ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-700'
                              : 'text-[#4A5975] hover:bg-[#EAF3FF] hover:text-[#172C83]',
                          )}
                          data-testid={`button-copy-slots-${day}`}
                        >
                          {isCopied ? (
                            <>
                              <Check className="mr-1 h-3 w-3 text-emerald-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="mr-1 h-3 w-3" />
                              Copy to...
                              <ChevronDown className="ml-0.5 h-3 w-3 opacity-70" />
                            </>
                          )}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="w-64 rounded-xl border border-[#DCE6F7] bg-white p-1.5 shadow-lg"
                        data-testid={`menu-copy-slots-${day}`}
                      >
                        <DropdownMenuItem
                          disabled={otherActiveDaysCount === 0}
                          onSelect={() => copySlotsFromDay(day, 'selected')}
                          className="flex cursor-pointer flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 focus:bg-[#EAF3FF]"
                          data-testid={`button-copy-selected-${day}`}
                        >
                          <span className="text-xs font-bold text-[#172C83]">
                            Selected working days
                            {otherActiveDaysCount > 0 ? ` (${otherActiveDaysCount} other)` : ''}
                          </span>
                          <span className="text-[11px] text-[#718096]">
                            {otherActiveDaysCount > 0
                              ? `Apply ${day}'s slots to active days & keep off-days`
                              : 'Select another working day above first'}
                          </span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => copySlotsFromDay(day, 'all-week')}
                          className="flex cursor-pointer flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 focus:bg-[#EAF3FF]"
                          data-testid={`button-copy-all-week-${day}`}
                        >
                          <span className="text-xs font-bold text-[#172C83]">
                            All 7 days (Mon–Sun)
                          </span>
                          <span className="text-[11px] text-[#718096]">
                            Enable every day &amp; replace all other days&apos; slots
                          </span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => addSlotForDay(day)}
                      className="h-7 shrink-0 rounded-lg px-2 text-[11px] font-semibold text-[#315CEB] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                      data-testid={`button-add-slot-${day}`}
                    >
                      <Plus className="mr-1 h-3 w-3" />
                      Add Slot
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  {daySlots.map((slot, idx) => (
                    <div
                      key={slot.clientKey}
                      className="flex flex-col gap-2 rounded-lg border border-[#EEF2FA] bg-[#F8FAFE]/70 p-2 sm:flex-row sm:items-center sm:border-0 sm:bg-transparent sm:p-0"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
                        <Input
                          type="time"
                          required
                          value={slot.startTime}
                          onChange={(e) =>
                            updateSlot(slot.clientKey, { startTime: e.target.value })
                          }
                          className="h-9 min-w-0 flex-1 rounded-lg bg-white px-2 text-xs sm:min-w-[110px] sm:px-2.5"
                          aria-label={`${day} slot ${idx + 1} start time`}
                          data-testid={`input-slot-start-${day}-${idx}`}
                        />
                        <span className="shrink-0 text-xs font-semibold text-[#718096]">to</span>
                        <Input
                          type="time"
                          required
                          value={slot.endTime}
                          onChange={(e) =>
                            updateSlot(slot.clientKey, { endTime: e.target.value })
                          }
                          className="h-9 min-w-0 flex-1 rounded-lg bg-white px-2 text-xs sm:min-w-[110px] sm:px-2.5"
                          aria-label={`${day} slot ${idx + 1} end time`}
                          data-testid={`input-slot-end-${day}-${idx}`}
                        />
                        {rooms.length === 0 && (
                          <>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={slot.onlineBookingEnabled !== false}
                              aria-label={`${day} slot ${idx + 1} online booking`}
                              title={
                                slot.onlineBookingEnabled !== false
                                  ? 'Online/QR booking enabled — click to make walk-in / reception only'
                                  : 'Online/QR booking disabled (walk-in / reception only) — click to enable'
                              }
                              onClick={() =>
                                updateSlot(slot.clientKey, {
                                  onlineBookingEnabled: slot.onlineBookingEnabled === false,
                                })
                              }
                              className={cn(
                                'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors',
                                slot.onlineBookingEnabled !== false
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                  : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100',
                              )}
                              data-testid={`toggle-slot-online-booking-${day}-${idx}`}
                            >
                              {slot.onlineBookingEnabled !== false ? (
                                <>
                                  <Globe className="h-3.5 w-3.5 shrink-0" />
                                  <span className="whitespace-nowrap">Online On</span>
                                </>
                              ) : (
                                <>
                                  <Ban className="h-3.5 w-3.5 shrink-0" />
                                  <span className="whitespace-nowrap">Walk-in Only</span>
                                </>
                              )}
                            </button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => removeSlot(slot.clientKey)}
                              className="h-9 w-9 shrink-0 rounded-lg p-0 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                              aria-label={`Remove ${day} slot ${idx + 1}`}
                              data-testid={`button-remove-slot-${day}-${idx}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                      {rooms.length > 0 && (
                        <div className="flex min-w-0 items-center gap-1.5 sm:flex-1 sm:gap-2">
                          <select
                            value={slot.roomId || ''}
                            onChange={(e) =>
                              updateSlot(slot.clientKey, {
                                roomId: e.target.value ? e.target.value : null,
                              })
                            }
                            aria-label={`${day} slot ${idx + 1} OPD room`}
                            className="h-9 w-full min-w-0 flex-1 rounded-lg border border-input bg-white px-2.5 text-xs font-medium text-[#172B4D] focus:border-[#315CEB] focus:outline-none sm:min-w-[140px]"
                            data-testid={`select-slot-room-${day}-${idx}`}
                          >
                            <option value="">No OPD room</option>
                            {rooms
                              .filter((r) => r.status === 'active' || r.id === slot.roomId)
                              .map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.roomName}
                                  {r.roomCode ? ` (${r.roomCode})` : ''}
                                  {r.status === 'inactive' ? ' [Inactive]' : ''}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={slot.onlineBookingEnabled !== false}
                            aria-label={`${day} slot ${idx + 1} online booking`}
                            title={
                              slot.onlineBookingEnabled !== false
                                ? 'Online/QR booking enabled — click to make walk-in / reception only'
                                : 'Online/QR booking disabled (walk-in / reception only) — click to enable'
                            }
                            onClick={() =>
                              updateSlot(slot.clientKey, {
                                onlineBookingEnabled: slot.onlineBookingEnabled === false,
                              })
                            }
                            className={cn(
                              'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-bold transition-colors',
                              slot.onlineBookingEnabled !== false
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100',
                            )}
                            data-testid={`toggle-slot-online-booking-${day}-${idx}`}
                          >
                            {slot.onlineBookingEnabled !== false ? (
                              <>
                                <Globe className="h-3.5 w-3.5 shrink-0" />
                                <span className="whitespace-nowrap">Online On</span>
                              </>
                            ) : (
                              <>
                                <Ban className="h-3.5 w-3.5 shrink-0" />
                                <span className="whitespace-nowrap">Walk-in Only</span>
                              </>
                            )}
                          </button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => removeSlot(slot.clientKey)}
                            className="h-9 w-9 shrink-0 rounded-lg p-0 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                            aria-label={`Remove ${day} slot ${idx + 1}`}
                            data-testid={`button-remove-slot-${day}-${idx}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
