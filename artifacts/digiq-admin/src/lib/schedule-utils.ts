import { DAYS_OF_WEEK, type DayOfWeek, type DoctorSlot } from './clinic-api';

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
