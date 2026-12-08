import { Calendar, Clock, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  DAYS_OF_WEEK,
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
}

function makeKey(): string {
  return `slot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function DoctorScheduleEditor({ slots, onChange }: DoctorScheduleEditorProps) {
  const activeDays = new Set<DayOfWeek>(slots.map((s) => s.dayOfWeek));

  function toggleDay(day: DayOfWeek) {
    if (activeDays.has(day)) {
      onChange(slots.filter((s) => s.dayOfWeek !== day));
    } else {
      onChange([
        ...slots,
        {
          clientKey: makeKey(),
          dayOfWeek: day,
          startTime: '09:00',
          endTime: '13:00',
          label: 'Morning',
        },
      ]);
    }
  }

  function addSlotForDay(day: DayOfWeek) {
    const daySlots = slots
      .filter((s) => s.dayOfWeek === day)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    const last = daySlots[daySlots.length - 1];
    const defaultStart = last && last.endTime < '17:00' ? '17:00' : '14:00';
    const defaultEnd = defaultStart === '17:00' ? '20:00' : '17:00';
    const defaultLabel = defaultStart === '17:00' ? 'Evening' : 'Afternoon';
    onChange([
      ...slots,
      {
        clientKey: makeKey(),
        dayOfWeek: day,
        startTime: defaultStart,
        endTime: defaultEnd,
        label: defaultLabel,
      },
    ]);
  }

  function updateSlot(
    clientKey: string,
    patch: Partial<Pick<EditableSlot, 'startTime' | 'endTime' | 'label'>>,
  ) {
    onChange(
      slots.map((s) => (s.clientKey === clientKey ? { ...s, ...patch } : s)),
    );
  }

  function removeSlot(clientKey: string) {
    onChange(slots.filter((s) => s.clientKey !== clientKey));
  }

  function applyPreset(
    days: DayOfWeek[],
    windows: Array<{ startTime: string; endTime: string; label: string }>,
  ) {
    const next: EditableSlot[] = [];
    for (const day of days) {
      for (const w of windows) {
        next.push({
          clientKey: makeKey(),
          dayOfWeek: day,
          startTime: w.startTime,
          endTime: w.endTime,
          label: w.label,
        });
      }
    }
    onChange(next);
  }

  return (
    <div
      className="space-y-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5"
      data-testid="doctor-schedule-editor"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label className="flex items-center gap-1.5 text-xs font-bold text-[#172B4D]">
            <Calendar className="h-3.5 w-3.5 text-[#315CEB]" />
            Working Days & Predefined Time Slots
          </Label>
          <p className="mt-0.5 text-[11px] text-[#718096]">
            Select working days and add one or more consultation slots per day.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              applyPreset(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], [
                { startTime: '09:00', endTime: '13:00', label: 'Morning' },
                { startTime: '17:00', endTime: '20:00', label: 'Evening' },
              ])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8E5FA] bg-white px-2 py-1 text-[10px] font-bold text-[#172C83] hover:bg-[#EAF3FF]"
            data-testid="button-preset-mon-sat-split"
          >
            <Sparkles className="h-3 w-3 text-[#315CEB]" />
            Mon–Sat (Morning + Evening)
          </button>
          <button
            type="button"
            onClick={() =>
              applyPreset(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], [
                { startTime: '09:00', endTime: '17:00', label: 'OPD' },
              ])
            }
            className="inline-flex items-center gap-1 rounded-lg border border-[#D8E5FA] bg-white px-2 py-1 text-[10px] font-bold text-[#172C83] hover:bg-[#EAF3FF]"
            data-testid="button-preset-mon-fri"
          >
            Mon–Fri (9–5)
          </button>
        </div>
      </div>

      {/* Day Pills */}
      <div className="flex flex-wrap gap-1.5">
        {DAYS_OF_WEEK.map((day) => {
          const isOn = activeDays.has(day);
          return (
            <button
              key={day}
              type="button"
              onClick={() => toggleDay(day)}
              className={cn(
                'rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-all',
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

      {/* Per-day Slot Rows */}
      {activeDays.size === 0 ? (
        <div className="rounded-lg border border-dashed border-[#CBD8EE] bg-white/70 px-3 py-3 text-center text-[11px] text-[#718096]">
          Click one or more days above (or use a quick preset) to configure predefined time slots.
        </div>
      ) : (
        <div className="space-y-2">
          {DAYS_OF_WEEK.filter((day) => activeDays.has(day)).map((day) => {
            const daySlots = slots.filter((s) => s.dayOfWeek === day);
            return (
              <div
                key={day}
                className="rounded-xl border border-[#E6ECF7] bg-white p-2.5"
                data-testid={`schedule-day-${day}`}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#172C83]">
                    <Clock className="h-3.5 w-3.5 text-[#315CEB]" />
                    {day}
                    <span className="font-normal text-[#718096]">
                      ({daySlots.length} slot{daySlots.length === 1 ? '' : 's'})
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => addSlotForDay(day)}
                    className="h-7 rounded-lg px-2 text-[11px] font-semibold text-[#315CEB] hover:bg-[#EAF3FF] hover:text-[#172C83]"
                    data-testid={`button-add-slot-${day}`}
                  >
                    <Plus className="mr-1 h-3 w-3" />
                    Add Slot
                  </Button>
                </div>

                <div className="space-y-2">
                  {daySlots.map((slot, idx) => (
                    <div
                      key={slot.clientKey}
                      className="grid grid-cols-12 items-center gap-1.5"
                    >
                      <Input
                        type="time"
                        required
                        value={slot.startTime}
                        onChange={(e) =>
                          updateSlot(slot.clientKey, { startTime: e.target.value })
                        }
                        className="col-span-4 h-8 rounded-lg px-2 text-xs sm:col-span-3"
                        aria-label={`${day} slot ${idx + 1} start time`}
                        data-testid={`input-slot-start-${day}-${idx}`}
                      />
                      <Input
                        type="time"
                        required
                        value={slot.endTime}
                        onChange={(e) =>
                          updateSlot(slot.clientKey, { endTime: e.target.value })
                        }
                        className="col-span-4 h-8 rounded-lg px-2 text-xs sm:col-span-3"
                        aria-label={`${day} slot ${idx + 1} end time`}
                        data-testid={`input-slot-end-${day}-${idx}`}
                      />
                      <Input
                        type="text"
                        value={slot.label || ''}
                        onChange={(e) =>
                          updateSlot(slot.clientKey, { label: e.target.value })
                        }
                        placeholder="Label (e.g. Morning)"
                        maxLength={80}
                        className="col-span-3 h-8 rounded-lg px-2 text-xs sm:col-span-5"
                        aria-label={`${day} slot ${idx + 1} label`}
                        data-testid={`input-slot-label-${day}-${idx}`}
                      />
                      <div className="col-span-1 flex justify-end">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeSlot(slot.clientKey)}
                          className="h-8 w-8 rounded-lg p-0 text-rose-500 hover:bg-rose-50 hover:text-rose-700"
                          aria-label={`Remove ${day} slot ${idx + 1}`}
                          data-testid={`button-remove-slot-${day}-${idx}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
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
