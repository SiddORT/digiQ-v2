import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Loader2, Mail, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StatusPill } from '@/components/kit';
import { useToast } from '@/hooks/use-toast';

export interface DailySummaryPreferencesPayload {
  dailySummaryEnabled: boolean;
  dailySummaryHourIst: number | null;
}

export interface DailySummaryPreferencesCardProps {
  title?: string;
  subtitle?: string;
  recipientEmail?: string | null;
  missingEmailNote?: string;
  sharedGroupEmailNote?: string | null;
  enabled: boolean;
  preferredHourIst: number | null;
  defaultHourIst?: number;
  onSave: (payload: DailySummaryPreferencesPayload) => Promise<{ message?: string } | void>;
  testIdPrefix?: string;
  compact?: boolean;
}

export function formatIstHour(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const period = normalized >= 12 ? 'PM' : 'AM';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  const hour24 = String(normalized).padStart(2, '0');
  return `${hour12}:00 ${period} IST (${hour24}:00)`;
}

export function formatIstHourShort(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  const period = normalized >= 12 ? 'PM' : 'AM';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${hour12}:00 ${period} IST`;
}

const ALL_IST_HOURS = Array.from({ length: 24 }, (_, idx) => idx);

export function DailySummaryPreferencesCard({
  title = 'Daily OPD Summary Emails',
  subtitle = 'Receive a once-daily end-of-day digest of OPDs run, completed tokens, and attendance.',
  recipientEmail,
  missingEmailNote = 'No email address is saved on this account yet, so daily summary emails cannot be delivered until an email is added.',
  sharedGroupEmailNote = null,
  enabled,
  preferredHourIst,
  defaultHourIst = 20,
  onSave,
  testIdPrefix = 'daily-summary',
  compact = false,
}: DailySummaryPreferencesCardProps) {
  const { toast } = useToast();
  const [draftEnabled, setDraftEnabled] = useState<boolean>(enabled);
  const [draftHour, setDraftHour] = useState<string>(
    preferredHourIst !== null && preferredHourIst !== undefined ? String(preferredHourIst) : 'default',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    setDraftEnabled(enabled);
  }, [enabled]);

  useEffect(() => {
    setDraftHour(
      preferredHourIst !== null && preferredHourIst !== undefined ? String(preferredHourIst) : 'default',
    );
  }, [preferredHourIst]);

  const parsedDraftHour: number | null = draftHour === 'default' ? null : Number(draftHour);
  const initialHour: number | null =
    preferredHourIst !== null && preferredHourIst !== undefined ? preferredHourIst : null;
  const isDirty = draftEnabled !== enabled || parsedDraftHour !== initialHour;
  const effectiveHour = parsedDraftHour !== null ? parsedDraftHour : defaultHourIst;

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      const res = await onSave({
        dailySummaryEnabled: draftEnabled,
        dailySummaryHourIst: parsedDraftHour,
      });
      setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      toast({
        title: 'Preferences saved',
        description:
          (res && typeof res === 'object' && 'message' in res && res.message) ||
          (draftEnabled
            ? `Daily summary emails scheduled for ${formatIstHourShort(effectiveHour)}.`
            : 'You have opted out of daily summary emails.'),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save preferences.';
      setError(msg);
      toast({
        title: 'Could not save preferences',
        description: msg,
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={`rounded-2xl border border-[#DCE6F7] bg-white shadow-sm ${compact ? 'p-4' : 'p-5 sm:p-6'}`}
      data-testid={`${testIdPrefix}-card`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EEF4FF] text-[#315CEB]">
            <Mail className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-[#172B4D]">{title}</h3>
            <p className="mt-0.5 text-xs text-[#4A5975]">{subtitle}</p>
          </div>
        </div>
        <StatusPill
          tone={draftEnabled ? 'success' : 'revoked'}
          data-testid={`${testIdPrefix}-status-pill`}
        >
          {draftEnabled ? `Active · ${formatIstHourShort(effectiveHour)}` : 'Opted Out'}
        </StatusPill>
      </div>

      {recipientEmail ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-[#E6EEF9] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#4A5975]">
          <Mail className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
          <span>
            Delivery address:{' '}
            <strong className="font-semibold text-[#172B4D]">{recipientEmail}</strong>
          </span>
        </div>
      ) : (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>{missingEmailNote}</span>
        </div>
      )}

      {sharedGroupEmailNote && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-[#172C83]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
          <span>{sharedGroupEmailNote}</span>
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
        {/* Opt-in / Opt-out toggle */}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-[#DCE6F7] bg-[#FBFCFF] px-4 py-3.5">
          <div className="space-y-0.5">
            <Label
              htmlFor={`${testIdPrefix}-enabled-switch`}
              className="cursor-pointer text-sm font-bold text-[#172B4D]"
            >
              Receive Daily Summary Emails
            </Label>
            <p className="text-xs text-[#4A5975]">
              {draftEnabled
                ? 'We will send one summary email per day at your preferred IST hour.'
                : 'Daily summary emails are paused. You will not receive end-of-day digests.'}
            </p>
          </div>
          <Switch
            id={`${testIdPrefix}-enabled-switch`}
            checked={draftEnabled}
            onCheckedChange={(checked) => {
              setDraftEnabled(checked);
              setSavedAt(null);
            }}
            data-testid={`${testIdPrefix}-enabled-switch`}
          />
        </div>

        {/* Preferred IST Hour */}
        <div
          className={`rounded-xl border border-[#DCE6F7] bg-[#FBFCFF] px-4 py-3.5 transition-opacity ${
            draftEnabled ? '' : 'opacity-60'
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <Label
                htmlFor={`${testIdPrefix}-hour-select`}
                className="flex items-center gap-1.5 text-sm font-bold text-[#172B4D]"
              >
                <Clock className="h-4 w-4 text-[#315CEB]" />
                Preferred Delivery Time (IST)
              </Label>
              <p className="text-xs text-[#4A5975]">
                Pick an hour after your last OPD ends. Emails dispatch once per day at or shortly after this hour.
              </p>
            </div>
            <div className="w-full sm:w-64">
              <Select
                value={draftHour}
                onValueChange={(val) => {
                  setDraftHour(val);
                  setSavedAt(null);
                }}
                disabled={!draftEnabled || saving}
              >
                <SelectTrigger
                  id={`${testIdPrefix}-hour-select`}
                  className="h-10 rounded-xl border-[#DCE6F7] bg-white text-xs font-semibold text-[#172B4D]"
                  data-testid={`${testIdPrefix}-hour-select`}
                >
                  <SelectValue placeholder="Choose delivery hour (IST)" />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value="default">
                    Default — {formatIstHourShort(defaultHourIst)}
                  </SelectItem>
                  {ALL_IST_HOURS.map((hour) => (
                    <SelectItem key={hour} value={String(hour)}>
                      {formatIstHour(hour)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#EDF2FA] pt-4">
        <div className="text-xs text-[#64748B]">
          {savedAt ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Saved at {savedAt}
            </span>
          ) : isDirty ? (
            <span className="font-medium text-amber-700">You have unsaved changes.</span>
          ) : (
            <span>Changes take effect on the next scheduled dispatch cycle.</span>
          )}
        </div>
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty || saving}
          className="h-9 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
          data-testid={`${testIdPrefix}-save-button`}
        >
          {saving ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="mr-1.5 h-3.5 w-3.5" />
          )}
          Save Preferences
        </Button>
      </div>
    </div>
  );
}
