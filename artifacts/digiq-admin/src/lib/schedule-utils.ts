import {
  DAYS_OF_WEEK,
  type DayOfWeek,
  type DoctorSlot,
  type DoctorUnavailability,
} from './clinic-api';

export function formatTime12h(hhmm: string | null | undefined): string {
  if (!hhmm) return '';
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return hhmm;
  const hour24 = Number(match[1]);
  const minute = match[2];
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${minute} ${suffix}`;
}

export function formatSlotRange(startTime: string, endTime: string): string {
  return `${formatTime12h(startTime)} – ${formatTime12h(endTime)}`;
}

export function formatIsoDateShort(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function formatIsoDateLong(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function getDayOfWeekFromIsoDate(isoDate: string): DayOfWeek | null {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
  const map: DayOfWeek[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return map[jsDay] ?? null;
}

export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(isoDate: string, days: number): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function countInclusiveDays(startIso: string, endIso: string): number | null {
  const s = startIso.split('-').map(Number);
  const e = endIso.split('-').map(Number);
  if (s.length !== 3 || e.length !== 3 || s.some(Number.isNaN) || e.some(Number.isNaN)) {
    return null;
  }
  const startUtc = Date.UTC(s[0], s[1] - 1, s[2]);
  const endUtc = Date.UTC(e[0], e[1] - 1, e[2]);
  return Math.floor((endUtc - startUtc) / 86_400_000) + 1;
}

export function getConfiguredWorkingDays(slots: DoctorSlot[]): DayOfWeek[] {
  const present = new Set<DayOfWeek>();
  for (const slot of slots) {
    present.add(slot.dayOfWeek);
  }
  return DAYS_OF_WEEK.filter((day) => present.has(day));
}

export function findNearestWorkingDate(
  slots: DoctorSlot[],
  fromIsoDate: string = getTodayIsoLocal(),
): string {
  const baseDate = getDayOfWeekFromIsoDate(fromIsoDate) ? fromIsoDate : getTodayIsoLocal();
  const workingDays = new Set<DayOfWeek>(slots.map((s) => s.dayOfWeek));
  if (workingDays.size === 0) return baseDate;
  for (let offset = 0; offset < 7; offset += 1) {
    const candidate = addDaysIso(baseDate, offset);
    const dow = getDayOfWeekFromIsoDate(candidate);
    if (dow && workingDays.has(dow)) {
      return candidate;
    }
  }
  return baseDate;
}

export function groupSlotsByDay(slots: DoctorSlot[]): Record<DayOfWeek, DoctorSlot[]> {
  const grouped: Record<DayOfWeek, DoctorSlot[]> = {
    Mon: [],
    Tue: [],
    Wed: [],
    Thu: [],
    Fri: [],
    Sat: [],
    Sun: [],
  };
  for (const s of slots) {
    if (grouped[s.dayOfWeek]) {
      grouped[s.dayOfWeek].push(s);
    }
  }
  for (const day of DAYS_OF_WEEK) {
    grouped[day].sort((a, b) => a.startTime.localeCompare(b.startTime));
  }
  return grouped;
}

export function summarizeUniqueSlotWindows(slots: DoctorSlot[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const s of slots) {
    const key = `${s.startTime}-${s.endTime}-${s.label || ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      const range = formatSlotRange(s.startTime, s.endTime);
      labels.push(s.label ? `${s.label} (${range})` : range);
    }
  }
  return labels;
}

export function slugifyFilename(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'doctor';
}

export type UnavailabilityDisplayItem =
  | {
      kind: 'single';
      key: string;
      entry: DoctorUnavailability;
    }
  | {
      kind: 'range';
      key: string;
      startDate: string;
      endDate: string;
      reason: string | null;
      branchId: string | null;
      entries: DoctorUnavailability[];
    };

/**
 * Groups consecutive full-day unavailability entries that share the same
 * branch and normalized reason into multi-day range items, while keeping
 * single full-day entries and slot-specific entries as individual items.
 */
export function groupUnavailabilityEntries(
  entries: DoctorUnavailability[],
): UnavailabilityDisplayItem[] {
  const sorted = [...entries].sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    if (a.isFullDay !== b.isFullDay) return a.isFullDay ? -1 : 1;
    return (a.slotStartTime || '').localeCompare(b.slotStartTime || '');
  });

  const items: UnavailabilityDisplayItem[] = [];
  let run: DoctorUnavailability[] = [];

  const flushRun = () => {
    if (run.length === 0) return;
    if (run.length === 1) {
      const only = run[0];
      items.push({ kind: 'single', key: only.id, entry: only });
    } else {
      const first = run[0];
      const last = run[run.length - 1];
      items.push({
        kind: 'range',
        key: `range:${first.branchId ?? 'default'}:${first.date}:${last.date}`,
        startDate: first.date,
        endDate: last.date,
        reason: first.reason?.trim() || null,
        branchId: first.branchId ?? null,
        entries: [...run],
      });
    }
    run = [];
  };

  for (const entry of sorted) {
    if (!entry.isFullDay) {
      flushRun();
      items.push({ kind: 'single', key: entry.id, entry });
      continue;
    }

    if (run.length === 0) {
      run.push(entry);
      continue;
    }

    const prev = run[run.length - 1];
    const sameBranch = (prev.branchId ?? null) === (entry.branchId ?? null);
    const sameReason = (prev.reason ?? '').trim() === (entry.reason ?? '').trim();
    const isConsecutive = addDaysIso(prev.date, 1) === entry.date;

    if (sameBranch && sameReason && isConsecutive) {
      run.push(entry);
    } else {
      flushRun();
      run.push(entry);
    }
  }

  flushRun();
  return items;
}
