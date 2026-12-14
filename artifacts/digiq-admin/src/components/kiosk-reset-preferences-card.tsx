import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Save, TimerReset } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StatusPill } from '@/components/kit';
import { useToast } from '@/hooks/use-toast';

export const MIN_KIOSK_RESET_SECONDS = 2;
export const MAX_KIOSK_RESET_SECONDS = 60;
export const DEFAULT_KIOSK_SUCCESS_RESET_SECONDS = 8;
export const DEFAULT_KIOSK_ERROR_RESET_SECONDS = 6;

const SUCCESS_PRESETS = [4, 6, 8, 12, 15, 20];
const ERROR_PRESETS = [4, 6, 8, 10, 15];

export interface KioskResetPreferencesCardProps {
  title?: string;
  subtitle?: string;
  compact?: boolean;
  successResetSeconds: number;
  errorResetSeconds: number;
  defaultSuccessResetSeconds?: number;
  defaultErrorResetSeconds?: number;
  allowInheritDefault?: boolean;
  overrideSuccessResetSeconds?: number | null;
  overrideErrorResetSeconds?: number | null;
  inheritedSuccessResetSeconds?: number;
  inheritedErrorResetSeconds?: number;
  readOnly?: boolean;
  readOnlyNote?: string;
  onSave?: (payload: {
    kioskSuccessResetSeconds: number | null;
    kioskErrorResetSeconds: number | null;
  }) => Promise<{ message?: string } | void>;
  testIdPrefix?: string;
}

function normalizeSeconds(value: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < MIN_KIOSK_RESET_SECONDS || rounded > MAX_KIOSK_RESET_SECONDS) return fallback;
  return rounded;
}

function parseSecondsInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < MIN_KIOSK_RESET_SECONDS || parsed > MAX_KIOSK_RESET_SECONDS) {
    return null;
  }
  return parsed;
}

export function KioskResetPreferencesCard({
  title = 'Check-In Kiosk Auto-Reset',
  subtitle = 'Control how long confirmation and error messages stay on screen before resetting for the next patient.',
  compact = false,
  successResetSeconds,
  errorResetSeconds,
  defaultSuccessResetSeconds = DEFAULT_KIOSK_SUCCESS_RESET_SECONDS,
  defaultErrorResetSeconds = DEFAULT_KIOSK_ERROR_RESET_SECONDS,
  allowInheritDefault = false,
  overrideSuccessResetSeconds = null,
  overrideErrorResetSeconds = null,
  inheritedSuccessResetSeconds,
  inheritedErrorResetSeconds,
  readOnly = false,
  readOnlyNote,
  onSave,
  testIdPrefix = 'clinic-kiosk-reset',
}: KioskResetPreferencesCardProps) {
  const { toast } = useToast();
  const inheritedSuccess = normalizeSeconds(
    inheritedSuccessResetSeconds ?? defaultSuccessResetSeconds,
    defaultSuccessResetSeconds,
  );
  const inheritedError = normalizeSeconds(
    inheritedErrorResetSeconds ?? defaultErrorResetSeconds,
    defaultErrorResetSeconds,
  );
  const hasSavedOverride =
    allowInheritDefault &&
    (overrideSuccessResetSeconds !== null || overrideErrorResetSeconds !== null);

  const initialSuccess = allowInheritDefault
    ? normalizeSeconds(overrideSuccessResetSeconds ?? inheritedSuccess, inheritedSuccess)
    : normalizeSeconds(successResetSeconds, defaultSuccessResetSeconds);
  const initialError = allowInheritDefault
    ? normalizeSeconds(overrideErrorResetSeconds ?? inheritedError, inheritedError)
    : normalizeSeconds(errorResetSeconds, defaultErrorResetSeconds);

  const [successInput, setSuccessInput] = useState<string>(String(initialSuccess));
  const [errorInput, setErrorInput] = useState<string>(String(initialError));
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  useEffect(() => {
    setSuccessInput(String(initialSuccess));
  }, [initialSuccess]);

  useEffect(() => {
    setErrorInput(String(initialError));
  }, [initialError]);

  const parsedSuccess = parseSecondsInput(successInput);
  const parsedError = parseSecondsInput(errorInput);
  const successInvalid = parsedSuccess === null;
  const errorInvalid = parsedError === null;
  const isValid = !successInvalid && !errorInvalid;
  const isDirty =
    isValid && (parsedSuccess !== initialSuccess || parsedError !== initialError);

  const pillSuccess = parsedSuccess ?? initialSuccess;
  const pillError = parsedError ?? initialError;
  const isInheriting = allowInheritDefault && !hasSavedOverride && !isDirty;
  const busy = saving || resetting;

  const presetDefaultSuccess = allowInheritDefault ? inheritedSuccess : defaultSuccessResetSeconds;
  const presetDefaultError = allowInheritDefault ? inheritedError : defaultErrorResetSeconds;

  async function handleSave() {
    if (!onSave || readOnly || !isValid || parsedSuccess === null || parsedError === null) return;
    setError(null);
    setSaving(true);
    try {
      const res = await onSave({
        kioskSuccessResetSeconds: parsedSuccess,
        kioskErrorResetSeconds: parsedError,
      });
      setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      toast({
        title: allowInheritDefault ? 'Branch kiosk wait times saved' : 'Kiosk wait times saved',
        description:
          (res && typeof res === 'object' && 'message' in res && res.message) ||
          `Kiosk will reset after ${parsedSuccess}s on check-in and ${parsedError}s on error.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save Check-In Kiosk wait times.';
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

  async function handleResetToDefault() {
    if (!onSave || readOnly || !allowInheritDefault || !hasSavedOverride) return;
    setError(null);
    setResetting(true);
    try {
      const res = await onSave({
        kioskSuccessResetSeconds: null,
        kioskErrorResetSeconds: null,
      });
      setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      toast({
        title: 'Using clinic default wait times',
        description:
          (res && typeof res === 'object' && 'message' in res && res.message) ||
          `This branch now uses the clinic default (${inheritedSuccess}s confirmation, ${inheritedError}s error).`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reset Check-In Kiosk wait times.';
      setError(msg);
      toast({
        title: 'Could not reset setting',
        description: msg,
        variant: 'destructive',
      });
    } finally {
      setResetting(false);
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
            <TimerReset className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-extrabold text-[#172B4D]">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-[#4A5975]">{subtitle}</p>}
          </div>
        </div>
        <StatusPill
          tone={isInheriting ? 'navy' : 'info'}
          data-testid={`${testIdPrefix}-status-pill`}
        >
          {allowInheritDefault
            ? isInheriting
              ? `Clinic default · ${pillSuccess}s / ${pillError}s`
              : `Custom · ${pillSuccess}s success · ${pillError}s error`
            : `${pillSuccess}s success · ${pillError}s error`}
        </StatusPill>
      </div>

      {readOnly && readOnlyNote && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-[#172C83]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#315CEB]" />
          <span>{readOnlyNote}</span>
        </div>
      )}

      {allowInheritDefault && !readOnly && (
        <div
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6EEF9] bg-[#F8FAFE] px-3.5 py-2.5 text-xs text-[#4A5975]"
          data-testid={`${testIdPrefix}-inheritance-banner`}
        >
          <span>
            {hasSavedOverride ? (
              <>
                Custom override active for this branch. Clinic default is{' '}
                <strong className="font-semibold text-[#172B4D]">
                  {inheritedSuccess}s confirmation · {inheritedError}s error
                </strong>
                .
              </>
            ) : (
              <>
                Inheriting clinic default (
                <strong className="font-semibold text-[#172B4D]">
                  {inheritedSuccess}s confirmation · {inheritedError}s error
                </strong>
                ). Adjust values below to override for this location.
              </>
            )}
          </span>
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
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-[#DCE6F7] bg-[#FBFCFF] px-4 py-3.5">
            <Label
              htmlFor={`${testIdPrefix}-success-input`}
              className="text-sm font-semibold text-[#172B4D]"
            >
              Confirmation message wait
            </Label>
            <p className="mt-0.5 text-xs text-[#4A5975]">
              Seconds to display a confirmed token before clearing.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <Input
                id={`${testIdPrefix}-success-input`}
                data-testid={`${testIdPrefix}-success-input`}
                type="number"
                inputMode="numeric"
                min={MIN_KIOSK_RESET_SECONDS}
                max={MAX_KIOSK_RESET_SECONDS}
                step={1}
                value={successInput}
                onChange={(e) => setSuccessInput(e.target.value)}
                disabled={readOnly || busy}
                className="w-24 bg-white font-semibold"
              />
              <span className="text-xs font-medium text-[#4A5975]">seconds</span>
            </div>
            {successInvalid && (
              <p className="mt-1.5 text-xs text-red-600" data-testid={`${testIdPrefix}-success-error`}>
                Enter a whole number between {MIN_KIOSK_RESET_SECONDS} and {MAX_KIOSK_RESET_SECONDS} seconds.
              </p>
            )}
            {!readOnly && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {SUCCESS_PRESETS.map((sec) => {
                  const active = parsedSuccess === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={busy}
                      onClick={() => setSuccessInput(String(sec))}
                      data-testid={`${testIdPrefix}-success-preset-${sec}`}
                      className={
                        active
                          ? 'rounded-lg bg-[#315CEB] px-2.5 py-1 text-xs font-semibold text-white'
                          : 'rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-1 text-xs font-medium text-[#172B4D] hover:bg-[#EEF4FF]'
                      }
                    >
                      {sec}s
                      {sec === presetDefaultSuccess
                        ? allowInheritDefault
                          ? ' (Clinic)'
                          : ' (Default)'
                        : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#DCE6F7] bg-[#FBFCFF] px-4 py-3.5">
            <Label
              htmlFor={`${testIdPrefix}-error-input`}
              className="text-sm font-semibold text-[#172B4D]"
            >
              Error message wait
            </Label>
            <p className="mt-0.5 text-xs text-[#4A5975]">
              Seconds to display a check-in error before clearing.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <Input
                id={`${testIdPrefix}-error-input`}
                data-testid={`${testIdPrefix}-error-input`}
                type="number"
                inputMode="numeric"
                min={MIN_KIOSK_RESET_SECONDS}
                max={MAX_KIOSK_RESET_SECONDS}
                step={1}
                value={errorInput}
                onChange={(e) => setErrorInput(e.target.value)}
                disabled={readOnly || busy}
                className="w-24 bg-white font-semibold"
              />
              <span className="text-xs font-medium text-[#4A5975]">seconds</span>
            </div>
            {errorInvalid && (
              <p className="mt-1.5 text-xs text-red-600" data-testid={`${testIdPrefix}-error-error`}>
                Enter a whole number between {MIN_KIOSK_RESET_SECONDS} and {MAX_KIOSK_RESET_SECONDS} seconds.
              </p>
            )}
            {!readOnly && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {ERROR_PRESETS.map((sec) => {
                  const active = parsedError === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={busy}
                      onClick={() => setErrorInput(String(sec))}
                      data-testid={`${testIdPrefix}-error-preset-${sec}`}
                      className={
                        active
                          ? 'rounded-lg bg-[#315CEB] px-2.5 py-1 text-xs font-semibold text-white'
                          : 'rounded-lg border border-[#DCE6F7] bg-white px-2.5 py-1 text-xs font-medium text-[#172B4D] hover:bg-[#EEF4FF]'
                      }
                    >
                      {sec}s
                      {sec === presetDefaultError
                        ? allowInheritDefault
                          ? ' (Clinic)'
                          : ' (Default)'
                        : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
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
                <span>
                  {allowInheritDefault
                    ? `Clinic default: ${inheritedSuccess}s confirmation, ${inheritedError}s error (range ${MIN_KIOSK_RESET_SECONDS}–${MAX_KIOSK_RESET_SECONDS}s).`
                    : `Defaults: ${defaultSuccessResetSeconds}s on confirmation, ${defaultErrorResetSeconds}s on error (range ${MIN_KIOSK_RESET_SECONDS}–${MAX_KIOSK_RESET_SECONDS}s).`}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {allowInheritDefault && hasSavedOverride && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleResetToDefault}
                  disabled={busy}
                  className="rounded-xl border-[#DCE6F7] text-[#172B4D] hover:bg-[#EEF4FF]"
                  data-testid={`${testIdPrefix}-reset-default`}
                >
                  {resetting ? (
                    <>
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                      Resetting…
                    </>
                  ) : (
                    <>
                      <RotateCcw className="mr-1.5 h-4 w-4" />
                      Use Clinic Default
                    </>
                  )}
                </Button>
              )}
              <Button
                type="button"
                onClick={handleSave}
                disabled={!isDirty || !isValid || busy}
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
                    {allowInheritDefault ? 'Save Branch Override' : 'Save Kiosk Wait Times'}
                  </>
                )}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
