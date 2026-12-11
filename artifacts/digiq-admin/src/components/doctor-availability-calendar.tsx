import * as React from 'react';
import { DayButton } from 'react-day-picker';
import {
  AlertCircle,
  CalendarOff,
  CheckCircle2,
  Clock,
  Loader2,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Input } from '@/components/ui/input';
import {
  DAYS_OF_WEEK,
  type DayOfWeek,
  type DoctorAvailabilityCalendarResponse,
  type DoctorAvailabilityDay,
} from '@/lib/clinic-api';
import { addDaysIso, formatIsoDateShort } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';

const AFTER_DAYS_PRESETS: Array<{ label: string; days: number; testId: string }> = [
  { label: '+7d', days: 7, testId: 'button-avail-after-7' },
  { label: '+15d', days: 15, testId: 'button-avail-after-15' },
  { label: '+1 Month', days: 30, testId: 'button-avail-after-30' },
  { label: '+3 Months', days: 90, testId: 'button-avail-after-90' },
];

const WEEKDAY_LABELS: Record<DayOfWeek, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
};

function isoToLocalDate(iso: string): Date | undefined {
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return undefined;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function localDateToIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function buildDayTooltip(iso: string, dayInfo: DoctorAvailabilityDay | undefined): string {
  const label = formatIsoDateShort(iso);
  if (!dayInfo) return `${label} · Outside 90-day booking window`;

  switch (dayInfo.status) {
    case 'available': {
      const spotWord = dayInfo.remainingSpots === 1 ? 'spot' : 'spots';
      const slotWord = dayInfo.openSlots === 1 ? 'slot' : 'slots';
      return `${label} · Open · ${dayInfo.remainingSpots} ${spotWord} left (${dayInfo.openSlots} ${slotWord})`;
    }
    case 'full':
      return `${label} · Full (${dayInfo.bookedCount}/${dayInfo.totalSpots} booked) · Override available`;
    case 'leave':
      return dayInfo.unavailabilityReason
        ? `${label} · On Leave (${dayInfo.unavailabilityReason})`
        : `${label} · Doctor unavailable / on leave`;
    case 'closed':
      return `${label} · OPD queue closed`;
    case 'past':
      return `${label} · Today's OPD slots have ended`;
    case 'no_opd':
    default:
      return `${label} · No OPD scheduled on ${dayInfo.dayOfWeek}`;
  }
}

interface AvailabilityDayContextValue {
  daysByIso: Map<string, DoctorAvailabilityDay>;
  selectedDate: string;
  highlightedDate: string | null;
}

const AvailabilityDayContext = React.createContext<AvailabilityDayContextValue>({
  daysByIso: new Map(),
  selectedDate: '',
  highlightedDate: null,
});

function AvailabilityDayButton({
  className,
  day,
  modifiers,
  ...props
}: React.ComponentProps<typeof DayButton>) {
  const { daysByIso, selectedDate, highlightedDate } = React.useContext(AvailabilityDayContext);
  const ref = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  const iso = localDateToIso(day.date);
  const dayInfo = daysByIso.get(iso);
  const isOutside = Boolean(modifiers.outside);
  const isSelected = !isOutside && iso === selectedDate;
  const isHighlighted = !isOutside && highlightedDate === iso;
  const status = dayInfo?.status ?? 'outside';

  let statusClass = 'border-transparent text-slate-300';
  let statusIcon: React.ReactNode = null;

  if (!isOutside && dayInfo) {
    switch (dayInfo.status) {
      case 'available':
        statusClass = isSelected
          ? 'border-[#315CEB] bg-[#315CEB] text-white shadow-xs'
          : 'border-emerald-200/90 bg-emerald-50/90 text-emerald-950 hover:border-emerald-400 hover:bg-emerald-100/90';
        statusIcon = (
          <CheckCircle2
            className={cn('h-2.5 w-2.5 shrink-0', isSelected ? 'text-white' : 'text-emerald-600')}
          />
        );
        break;
      case 'full':
        statusClass = isSelected
          ? 'border-[#315CEB] bg-[#315CEB] text-white shadow-xs'
          : 'border-amber-200/90 bg-amber-50/90 text-amber-950 hover:border-amber-400 hover:bg-amber-100/90';
        statusIcon = (
          <AlertCircle
            className={cn('h-2.5 w-2.5 shrink-0', isSelected ? 'text-white' : 'text-amber-600')}
          />
        );
        break;
      case 'leave':
        statusClass = isSelected
          ? 'border-[#315CEB] bg-[#315CEB] text-white shadow-xs'
          : 'border-rose-200/80 bg-rose-50/80 text-rose-700';
        statusIcon = (
          <CalendarOff
            className={cn('h-2.5 w-2.5 shrink-0', isSelected ? 'text-white' : 'text-rose-500')}
          />
        );
        break;
      case 'closed':
      case 'past':
        statusClass = isSelected
          ? 'border-[#315CEB] bg-[#315CEB] text-white shadow-xs'
          : 'border-slate-200/80 bg-slate-100/80 text-slate-400';
        statusIcon = (
          <Clock
            className={cn('h-2.5 w-2.5 shrink-0', isSelected ? 'text-white' : 'text-slate-400')}
          />
        );
        break;
      case 'no_opd':
      default:
        statusClass = isSelected
          ? 'border-[#315CEB] bg-[#315CEB] text-white shadow-xs'
          : 'border-transparent bg-transparent text-slate-400';
        statusIcon = (
          <span
            className={cn(
              'h-1 w-1 rounded-full',
              isSelected ? 'bg-white/70' : 'bg-slate-200',
            )}
          />
        );
        break;
    }
  }

  return (
    <button
      ref={ref}
      type="button"
      title={isOutside ? undefined : buildDayTooltip(iso, dayInfo)}
      data-testid={`calendar-day-${iso}`}
      data-availability-status={isOutside ? 'outside' : status}
      data-highlighted={isHighlighted ? 'true' : undefined}
      className={cn(
        'relative flex h-9 w-full flex-col items-center justify-center gap-0.5 rounded-lg border text-[11.5px] font-bold leading-none transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#315CEB]/50 disabled:cursor-not-allowed disabled:opacity-65',
        isOutside ? 'pointer-events-none border-transparent text-slate-300 opacity-35' : statusClass,
        isHighlighted && !isSelected && 'ring-2 ring-[#315CEB] ring-offset-1',
        isHighlighted && isSelected && 'ring-2 ring-emerald-400 ring-offset-1',
        modifiers.today && !isSelected && !isOutside && 'underline decoration-[#315CEB] underline-offset-2',
        className,
      )}
      {...props}
    >
      <span>{day.date.getDate()}</span>
      <span className="flex h-3 items-center justify-center">{!isOutside ? statusIcon : null}</span>
    </button>
  );
}

export interface DoctorAvailabilityCalendarProps {
  availability: DoctorAvailabilityCalendarResponse | null;
  loading: boolean;
  error: string | null;
  selectedDate: string;
  minDate: string;
  maxDate: string;
  maxAdvanceDays: number;
  doctorLabel?: string;
  onSelectDate: (isoDate: string) => void;
  onRetry?: () => void;
}

export function DoctorAvailabilityCalendar({
  availability,
  loading,
  error,
  selectedDate,
  minDate,
  maxDate,
  maxAdvanceDays,
  doctorLabel,
  onSelectDate,
  onRetry,
}: DoctorAvailabilityCalendarProps) {
  const [afterDaysInput, setAfterDaysInput] = React.useState<string>('');
  const [weekdayFilter, setWeekdayFilter] = React.useState<'any' | DayOfWeek>('any');
  const [highlightedDate, setHighlightedDate] = React.useState<string | null>(null);
  const [filterMatchMessage, setFilterMatchMessage] = React.useState<{
    tone: 'success' | 'warning';
    text: string;
  } | null>(null);

  const selectedDateObj = React.useMemo(() => isoToLocalDate(selectedDate), [selectedDate]);
  const minDateObj = React.useMemo(() => isoToLocalDate(minDate), [minDate]);
  const maxDateObj = React.useMemo(() => isoToLocalDate(maxDate), [maxDate]);

  const [displayMonth, setDisplayMonth] = React.useState<Date>(() =>
    startOfMonth(selectedDateObj || minDateObj || new Date()),
  );

  // Sync displayed month when selectedDate changes externally (e.g. typing in date input or modal reopen)
  React.useEffect(() => {
    if (!selectedDateObj) return;
    setDisplayMonth((prev) => {
      if (
        prev.getFullYear() === selectedDateObj.getFullYear() &&
        prev.getMonth() === selectedDateObj.getMonth()
      ) {
        return prev;
      }
      return startOfMonth(selectedDateObj);
    });
  }, [selectedDateObj]);

  const daysByIso = React.useMemo(() => {
    const map = new Map<string, DoctorAvailabilityDay>();
    for (const d of availability?.days || []) {
      map.set(d.date, d);
    }
    return map;
  }, [availability]);

  const workingDaysSet = React.useMemo(
    () => new Set<DayOfWeek>(availability?.workingDays || []),
    [availability],
  );

  const parsedAfterDays = React.useMemo(() => {
    const trimmed = afterDaysInput.trim();
    if (!trimmed) return 0;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.min(maxAdvanceDays, Math.floor(num));
  }, [afterDaysInput, maxAdvanceDays]);

  const hasActiveFilter = afterDaysInput.trim() !== '' || weekdayFilter !== 'any';

  const applyFilterAndJump = React.useCallback(
    (nextAfterDaysRaw: string, nextWeekday: 'any' | DayOfWeek) => {
      const trimmed = nextAfterDaysRaw.trim();
      const rawNum = trimmed === '' ? 0 : Number(trimmed);
      const minOffset =
        Number.isFinite(rawNum) && rawNum >= 0
          ? Math.min(maxAdvanceDays, Math.floor(rawNum))
          : 0;

      const isActive = trimmed !== '' || nextWeekday !== 'any';
      if (!isActive) {
        setHighlightedDate(null);
        setFilterMatchMessage(null);
        return;
      }

      const days = availability?.days || [];
      if (days.length === 0) {
        return;
      }

      const matchesCriteria = (d: DoctorAvailabilityDay) =>
        d.offsetDays >= minOffset && (nextWeekday === 'any' || d.dayOfWeek === nextWeekday);

      const openMatch = days.find((d) => matchesCriteria(d) && d.status === 'available');
      const fullMatch = !openMatch
        ? days.find((d) => matchesCriteria(d) && d.status === 'full')
        : null;

      const dayNoun = nextWeekday === 'any' ? 'date' : WEEKDAY_LABELS[nextWeekday];
      const offsetPhrase = minOffset > 0 ? ` after ${minOffset} ${minOffset === 1 ? 'day' : 'days'}` : '';

      if (openMatch) {
        setHighlightedDate(openMatch.date);
        const matchDateObj = isoToLocalDate(openMatch.date);
        if (matchDateObj) setDisplayMonth(startOfMonth(matchDateObj));
        onSelectDate(openMatch.date);
        const spotWord = openMatch.remainingSpots === 1 ? 'spot' : 'spots';
        setFilterMatchMessage({
          tone: 'success',
          text: `Next available ${dayNoun}${offsetPhrase}: ${formatIsoDateShort(openMatch.date)} (${openMatch.remainingSpots} ${spotWord} left)`,
        });
      } else if (fullMatch) {
        setHighlightedDate(fullMatch.date);
        const matchDateObj = isoToLocalDate(fullMatch.date);
        if (matchDateObj) setDisplayMonth(startOfMonth(matchDateObj));
        onSelectDate(fullMatch.date);
        setFilterMatchMessage({
          tone: 'warning',
          text: `No open ${dayNoun} left${offsetPhrase}. Next full ${dayNoun} (override available): ${formatIsoDateShort(fullMatch.date)}`,
        });
      } else {
        setHighlightedDate(null);
        const fallbackIso = addDaysIso(minDate, minOffset);
        const fallbackObj = isoToLocalDate(fallbackIso);
        if (fallbackObj) setDisplayMonth(startOfMonth(fallbackObj));
        setFilterMatchMessage({
          tone: 'warning',
          text: `No available ${dayNoun} found${offsetPhrase} within the ${maxAdvanceDays}-day window.`,
        });
      }
    },
    [availability, maxAdvanceDays, minDate, onSelectDate],
  );

  // Re-evaluate active filters when doctor/branch availability reloads
  const lastAvailabilityKeyRef = React.useRef<string>('');
  React.useEffect(() => {
    if (!availability) return;
    const key = `${availability.doctor.id}:${availability.branch?.id ?? 'none'}:${availability.bookingWindow.minDate}`;
    if (lastAvailabilityKeyRef.current === key) return;
    lastAvailabilityKeyRef.current = key;
    if (hasActiveFilter) {
      applyFilterAndJump(afterDaysInput, weekdayFilter);
    } else {
      setHighlightedDate(null);
      setFilterMatchMessage(null);
    }
  }, [availability, hasActiveFilter, afterDaysInput, weekdayFilter, applyFilterAndJump]);

  function handleAfterDaysChange(rawValue: string) {
    if (rawValue === '') {
      setAfterDaysInput('');
      applyFilterAndJump('', weekdayFilter);
      return;
    }
    const digitsOnly = rawValue.replace(/[^\d]/g, '');
    if (digitsOnly === '') {
      setAfterDaysInput('');
      applyFilterAndJump('', weekdayFilter);
      return;
    }
    const clamped = String(Math.min(maxAdvanceDays, Number(digitsOnly)));
    setAfterDaysInput(clamped);
    applyFilterAndJump(clamped, weekdayFilter);
  }

  function handlePresetClick(days: number) {
    const val = String(Math.min(maxAdvanceDays, days));
    setAfterDaysInput(val);
    applyFilterAndJump(val, weekdayFilter);
  }

  function handleWeekdayClick(nextDay: 'any' | DayOfWeek) {
    setWeekdayFilter(nextDay);
    applyFilterAndJump(afterDaysInput, nextDay);
  }

  function handleResetFilters() {
    setAfterDaysInput('');
    setWeekdayFilter('any');
    setHighlightedDate(null);
    setFilterMatchMessage(null);
  }

  const contextValue = React.useMemo<AvailabilityDayContextValue>(
    () => ({
      daysByIso,
      selectedDate,
      highlightedDate,
    }),
    [daysByIso, selectedDate, highlightedDate],
  );

  const isDateDisabled = React.useCallback(
    (date: Date) => {
      const iso = localDateToIso(date);
      if (iso < minDate || iso > maxDate) return true;
      const info = daysByIso.get(iso);
      if (!info) return false;
      return info.status !== 'available' && info.status !== 'full';
    },
    [minDate, maxDate, daysByIso],
  );

  const selectedDayInfo = daysByIso.get(selectedDate);

  return (
    <div
      className="rounded-xl border border-[#DCE6F7] bg-[#F8FAFE]/75 p-3"
      data-testid="doctor-availability-calendar"
    >
      {/* Filter Bar: After N days + Quick Presets + Weekday Selector */}
      <div className="space-y-2.5 border-b border-[#E6ECF7] pb-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <label
              htmlFor="manual-after-days-input"
              className="text-[11px] font-bold text-[#172B4D]"
            >
              After
            </label>
            <Input
              id="manual-after-days-input"
              type="number"
              inputMode="numeric"
              min={0}
              max={maxAdvanceDays}
              value={afterDaysInput}
              onChange={(e) => handleAfterDaysChange(e.target.value)}
              placeholder="0"
              className="h-7 w-16 rounded-lg border-[#DCE6F7] bg-white px-2 text-center text-xs font-bold text-[#172B4D]"
              data-testid="input-availability-after-days"
            />
            <span className="text-[11px] font-semibold text-[#5F6F86]">days</span>

            <div className="ml-1 flex flex-wrap items-center gap-1">
              {AFTER_DAYS_PRESETS.map((preset) => {
                const isActive =
                  afterDaysInput.trim() !== '' && parsedAfterDays === Math.min(maxAdvanceDays, preset.days);
                return (
                  <Button
                    key={preset.label}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handlePresetClick(preset.days)}
                    className={cn(
                      'h-7 rounded-lg border-[#DCE6F7] px-2 text-[11px] font-semibold',
                      isActive
                        ? 'border-[#315CEB]/50 bg-[#EAF3FF] text-[#172C83]'
                        : 'bg-white text-[#4A5975] hover:bg-[#F1F6FE]',
                    )}
                    data-testid={preset.testId}
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#5F6F86] transition-colors hover:bg-white hover:text-[#172B4D]"
              data-testid="button-availability-reset-filters"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>

        {/* Weekday filter pills */}
        <div className="flex flex-wrap items-center gap-1" data-testid="availability-weekday-filter">
          <span className="mr-1 text-[11px] font-bold text-[#5F6F86]">Weekday:</span>
          <button
            type="button"
            onClick={() => handleWeekdayClick('any')}
            className={cn(
              'h-6 rounded-md border px-2 text-[11px] font-semibold transition-colors',
              weekdayFilter === 'any'
                ? 'border-[#315CEB] bg-[#315CEB] text-white'
                : 'border-[#DCE6F7] bg-white text-[#4A5975] hover:bg-[#F1F6FE]',
            )}
            data-testid="button-weekday-any"
          >
            Any day
          </button>
          {DAYS_OF_WEEK.map((day) => {
            const isWorking = workingDaysSet.size === 0 || workingDaysSet.has(day);
            const isActive = weekdayFilter === day;
            return (
              <button
                key={day}
                type="button"
                onClick={() => handleWeekdayClick(day)}
                className={cn(
                  'h-6 rounded-md border px-2 text-[11px] font-semibold transition-colors',
                  isActive
                    ? 'border-[#315CEB] bg-[#315CEB] text-white'
                    : isWorking
                      ? 'border-[#DCE6F7] bg-white text-[#172B4D] hover:border-[#315CEB]/40 hover:bg-[#EAF3FF]'
                      : 'border-[#E6ECF7] bg-slate-50 text-slate-400 hover:bg-slate-100',
                )}
                data-testid={`button-weekday-${day}`}
              >
                {day}
              </button>
            );
          })}
        </div>

        {/* Filter result banner */}
        {filterMatchMessage && (
          <div
            className={cn(
              'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold',
              filterMatchMessage.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-amber-200 bg-amber-50 text-amber-900',
            )}
            data-testid="availability-filter-result"
          >
            <Sparkles
              className={cn(
                'h-3.5 w-3.5 shrink-0',
                filterMatchMessage.tone === 'success' ? 'text-emerald-600' : 'text-amber-600',
              )}
            />
            <span>{filterMatchMessage.text}</span>
          </div>
        )}
      </div>

      {/* Calendar Body */}
      <div className="mt-2.5">
        {loading ? (
          <div
            className="flex h-[250px] flex-col items-center justify-center gap-2 text-xs text-[#5F6F86]"
            data-testid="availability-calendar-loading"
          >
            <Loader2 className="h-5 w-5 animate-spin text-[#315CEB]" />
            <span>
              Loading 90-day availability{doctorLabel ? ` for ${doctorLabel}` : ''}...
            </span>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-6 text-center text-xs text-rose-700">
            <span className="font-semibold">{error}</span>
            {onRetry && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRetry}
                className="h-7 rounded-lg border-rose-200 bg-white text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                Retry
              </Button>
            )}
          </div>
        ) : (
          <AvailabilityDayContext.Provider value={contextValue}>
            <Calendar
              mode="single"
              selected={selectedDateObj}
              month={displayMonth}
              onMonthChange={(m) => setDisplayMonth(startOfMonth(m))}
              startMonth={minDateObj ? startOfMonth(minDateObj) : undefined}
              endMonth={maxDateObj ? startOfMonth(maxDateObj) : undefined}
              disabled={isDateDisabled}
              onSelect={(date) => {
                if (!date) return;
                const iso = localDateToIso(date);
                setHighlightedDate(null);
                onSelectDate(iso);
              }}
              className="w-full rounded-xl border border-[#E6ECF7] bg-white p-2.5"
              classNames={{
                root: 'w-full',
                months: 'relative flex w-full flex-col gap-2',
                month: 'flex w-full flex-col gap-2',
                nav: 'absolute inset-x-0 top-0 flex h-8 w-full items-center justify-between gap-1',
                month_caption: 'flex h-8 w-full items-center justify-center px-8',
                caption_label: 'text-xs font-extrabold text-[#172B4D]',
                button_previous:
                  'inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#EAF3FF] aria-disabled:opacity-35',
                button_next:
                  'inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#EAF3FF] aria-disabled:opacity-35',
                weekdays: 'grid grid-cols-7 gap-1',
                weekday: 'text-center text-[10.5px] font-bold uppercase tracking-wide text-[#5F6F86]',
                week: 'mt-1 grid grid-cols-7 gap-1',
                day: 'relative p-0 text-center',
                today: '',
              }}
              components={{
                DayButton: AvailabilityDayButton,
              }}
            />
          </AvailabilityDayContext.Provider>
        )}
      </div>

      {/* Legend & Selected Day Summary */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#5F6F86]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="availability-legend">
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-800">
            <CheckCircle2 className="h-3 w-3 text-emerald-600" />
            Open
          </span>
          <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
            <AlertCircle className="h-3 w-3 text-amber-600" />
            Full (Override)
          </span>
          <span className="inline-flex items-center gap-1 font-semibold text-rose-700">
            <CalendarOff className="h-3 w-3 text-rose-500" />
            On Leave
          </span>
          <span className="inline-flex items-center gap-1 font-medium text-slate-400">
            <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
            No OPD
          </span>
        </div>

        {availability && !loading && (
          <span className="font-semibold text-[#172B4D]" data-testid="availability-summary-count">
            {availability.summary.availableDays} open{' '}
            {availability.summary.availableDays === 1 ? 'day' : 'days'} in 90d
          </span>
        )}
      </div>

      {selectedDayInfo && selectedDayInfo.status === 'leave' && (
        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-800">
          {formatIsoDateShort(selectedDate)} is marked unavailable
          {selectedDayInfo.unavailabilityReason ? ` (${selectedDayInfo.unavailabilityReason})` : ''}.
          Select an open date on the calendar.
        </div>
      )}
    </div>
  );
}
