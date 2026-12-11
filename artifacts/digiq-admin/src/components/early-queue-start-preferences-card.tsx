import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusPill } from '@/components/kit';
import { useToast } from '@/hooks/use-toast';

export interface EarlyQueueStartPreferencesCardProps {
  bufferMinutes: number;
  defaultBufferMinutes?: number;
  readOnly?: boolean;
  readOnlyNote?: string;
  onSave?: (bufferMinutes: number) => Promise<{ message?: string } | void>;
  testIdPrefix?: string;
}

const BUFFER_PRESET_OPTIONS = [
  { value: 0, label: 'At scheduled start (0 min)' },
  { value: 15, label: '15 minutes before start' },
  { value: 30, label: '30 minutes before start (Default)' },
  { value: 45, label: '45 minutes before start' },
  { value: 60, label: '60 minutes before start (1 hour)' },
  { value: 90, label: '90 minutes before start (1.5 hours)' },
  { value: 120, label: '120 minutes before start (2 hours)' },
];

function formatBufferPill(minutes: number): string {
  if (minutes <= 0) return 'At scheduled start';
  return `${minutes} min before start`;
}

function formatExampleStartTime(bufferMinutes: number): string {
  // Example based on a 10:00 AM (600 min) scheduled OPD slot
  const earliestMins = Math.max(0, 600 - Math.max(0, bufferMinutes));
  const h24 = Math.floor(earliestMins / 60);
  const m = earliestMins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function EarlyQueueStartPreferencesCard({
  bufferMinutes,
  defaultBufferMinutes = 30,
  readOnly = false,
  readOnlyNote,
  onSave,
  testIdPrefix = 'clinic-early-queue-start',
}: EarlyQueueStartPreferencesCardProps) {
  const { toast } = useToast();
  const normalizedInitial =
    typeof bufferMinutes === 'number' && Number.isFinite(bufferMinutes)
      ? Math.max(0, Math.min(120, Math.round(bufferMinutes)))
      : defaultBufferMinutes;

  const [draftMinutes, setDraftMinutes] = useState<number>(normalizedInitial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    setDraftMinutes(normalizedInitial);
  }, [normalizedInitial]);

  const selectOptions = BUFFER_PRESET_OPTIONS.some((o) => o.value === draftMinutes)
    ? BUFFER_PRESET_OPTIONS
    : [
        ...BUFFER_PRESET_OPTIONS,
        {
          value: draftMinutes,
          label: `${draftMinutes} ${draftMinutes === 1 ? 'minute' : 'minutes'} before start`,
        },
      ].sort((a, b) => a.value - b.value);

  const isDirty = draftMinutes !== normalizedInitial;

  async function handleSave() {
    if (!onSave || readOnly) return;
    setError(null);
    setSaving(true);
    try {
      const res = await onSave(draftMinutes);
      setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      toast({
        title: 'Queue start window saved',
        description:
          (res && typeof res === 'object' && 'message' in res && res.message) ||
          (draftMinutes === 0
            ? 'Queues can now be started at the scheduled session start time.'
            : `Queues can now be started up to ${draftMinutes} minutes before the scheduled start time.`),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save early queue start buffer.';
      setError(msg);
      toast({
        title: 'Could not save setting',
        description: msg,
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="rounded-2xl border border-[#DCE6F7] bg-white p-5 shadow-sm sm:p-6"
      data-testid={`${testIdPrefix}-card`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#315CEB]">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-[#172B4D]">Early Queue Start Buffer</h3>
            <p className="mt-0.5 text-xs text-[#4A5975]">
              Control how many minutes before a scheduled OPD slot staff and doctors can start the live queue.
            </p>
          </div>
        </div>
        <StatusPill tone="info" data-testid={`${testIdPrefix}-status-pill`}>
          {formatBufferPill(draftMinutes)}
        </StatusPill>
      </div>

      {readOnly && readOnlyNote && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-[#172C83]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
          <span>{readOnlyNote}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-5 space-y-4">
        <div className="rounded-xl border border-[#DCE6F7] bg-[#FBFCFF] px-4 py-3.5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <Label
                htmlFor={`${testIdPrefix}-select`}
                className="text-sm font-semibold text-[#172B4D]"
              >
                Allow starting queue early
              </Label>
              <p className="text-xs text-[#4A5975]">
                Applies to both Clinic Portal and Doctor Portal for all OPD sessions.
              </p>
            </div>
            <div className="w-full sm:w-64">
              <Select
                value={String(draftMinutes)}
                onValueChange={(val) => setDraftMinutes(Number(val))}
                disabled={readOnly || saving}
              >
                <SelectTrigger
                  id={`${testIdPrefix}-select`}
                  data-testid={`${testIdPrefix}-select`}
                  className="bg-white"
                >
                  <SelectValue placeholder="Select early start window" />
                </SelectTrigger>
                <SelectContent>
                  {selectOptions.map((opt) => (
                    <SelectItem key={opt.value} value={String(opt.value)}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <p className="mt-3 text-xs text-[#4A5975]" data-testid={`${testIdPrefix}-example`}>
            Example: a 10:00 AM OPD slot can be started from{' '}
            <strong className="font-semibold text-[#172B4D]">
              {formatExampleStartTime(draftMinutes)}
            </strong>
            .
          </p>
        </div>

        {!readOnly && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-xs text-[#4A5975]">
              {savedAt && !isDirty ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Saved at {savedAt}
                </span>
              ) : (
                <span>Default is {defaultBufferMinutes} minutes before scheduled start.</span>
              )}
            </div>
            <Button
              type="button"
              onClick={handleSave}
              disabled={!isDirty || saving}
              className="rounded-xl bg-[#315CEB] text-white hover:bg-[#2348C6]"
              data-testid={`${testIdPrefix}-save`}
            >
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Saving…
                </>
              ) : (
                <>
                  <Save className="mr-1.5 h-4 w-4" />
                  Save Queue Window
                </>
              )}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
