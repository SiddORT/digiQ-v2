import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearch } from 'wouter';
import { AlertCircle, CheckCircle2, DoorOpen, Expand, Info, RefreshCw, Stethoscope } from 'lucide-react';
import { TokenQrScanner } from '@/components/token-qr-scanner';
import { Button } from '@/components/ui/button';
import { patientApi, type KioskInfoResponse } from '@/lib/patient-api';
import type { CheckInArrivalResponse } from '@/lib/clinic-api';

const DEFAULT_SUCCESS_RESET_SECONDS = 8;
const DEFAULT_ERROR_RESET_SECONDS = 6;
const MIN_RESET_SECONDS = 2;
const MAX_RESET_SECONDS = 60;

function resolveResetSeconds(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < MIN_RESET_SECONDS || rounded > MAX_RESET_SECONDS) return fallback;
  return rounded;
}

type Feedback =
  | { kind: 'success'; res: CheckInArrivalResponse }
  | { kind: 'error'; message: string };

export default function CheckInKioskPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug || '';
  const search = useSearch();
  const branchId = useMemo(() => new URLSearchParams(search).get('branch'), [search]);

  const [info, setInfo] = useState<KioskInfoResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [clock, setClock] = useState(() => new Date());
  const timerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setInfo(await patientApi.getKioskInfo(slug, branchId));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'This kiosk link is not available.');
    } finally {
      setLoading(false);
    }
  }, [slug, branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setClock(new Date()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const reset = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setFeedback(null);
    setFocusSignal((n) => n + 1);
  }, []);

  const scheduleReset = useCallback(
    (seconds: number) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(reset, seconds * 1000);
    },
    [reset],
  );

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    [],
  );

  const successResetSeconds = resolveResetSeconds(
    info?.successResetSeconds,
    DEFAULT_SUCCESS_RESET_SECONDS,
  );
  const errorResetSeconds = resolveResetSeconds(
    info?.errorResetSeconds,
    DEFAULT_ERROR_RESET_SECONDS,
  );

  const handleScan = async (code: string, phoneLast4?: string) => {
    try {
      const res = await patientApi.kioskScan(slug, { code, branchId, phoneLast4 });
      setFeedback({ kind: 'success', res });
      scheduleReset(successResetSeconds);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'We could not check in this token.',
      });
      scheduleReset(errorResetSeconds);
    }
  };

  const goFullscreen = () => {
    void document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const timeLabel = clock.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

  return (
    <div className="relative min-h-[100dvh] overflow-hidden bg-[#F2F7FF] text-[#172B4D]" data-testid="page-checkin-kiosk">
      <div className="pointer-events-none absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-[#12BFD0]/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-48 -right-32 h-[520px] w-[520px] rounded-full bg-[#315CEB]/15 blur-3xl" />

      <header className="relative flex items-center justify-between gap-4 px-6 py-5 sm:px-10">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#087DE5]">DigiQ Check-In Kiosk</div>
          {loading ? (
            <div className="mt-1 h-8 w-64 animate-pulse rounded-lg bg-[#DCE6F7]" />
          ) : (
            <h1 className="mt-0.5 text-2xl font-black tracking-tight sm:text-3xl" data-testid="text-kiosk-clinic-name">
              {info?.clinicName || 'Clinic Check-In'}
              {info?.branchName && (
                <span className="ml-2 text-lg font-bold text-[#5F6F86]" data-testid="text-kiosk-branch-name">
                  {info.branchName}
                </span>
              )}
            </h1>
          )}
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden font-mono text-xl font-bold text-[#172C83] sm:inline">{timeLabel}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={goFullscreen}
            className="h-9 rounded-xl border-[#CBE0FA] bg-white/80 text-xs font-semibold text-[#172C83]"
            data-testid="button-kiosk-fullscreen"
          >
            <Expand className="mr-1.5 h-3.5 w-3.5" />
            Fullscreen
          </Button>
        </div>
      </header>

      <main className="relative mx-auto grid max-w-6xl gap-8 px-6 pb-10 sm:px-10 lg:grid-cols-[1fr_1.1fr] lg:items-center">
        {loadError ? (
          <div className="lg:col-span-2 mx-auto mt-16 max-w-md rounded-2xl border border-rose-200 bg-white p-8 text-center" data-testid="kiosk-load-error">
            <AlertCircle className="mx-auto h-10 w-10 text-rose-500" />
            <p className="mt-3 text-lg font-bold">{loadError}</p>
            <Button onClick={() => void load()} className="mt-5 rounded-xl bg-[#172C83] text-white" data-testid="button-kiosk-retry">
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Try Again
            </Button>
          </div>
        ) : (
          <>
            <section className="space-y-5">
              {feedback?.kind === 'success' ? (
                <div
                  className={
                    feedback.res.alreadyArrived
                      ? 'rounded-3xl border-2 border-sky-300 bg-white p-8 shadow-lg'
                      : 'rounded-3xl border-2 border-emerald-300 bg-white p-8 shadow-lg'
                  }
                  data-testid="kiosk-success"
                >
                  <div className="flex items-center gap-3">
                    {feedback.res.alreadyArrived ? (
                      <Info className="h-10 w-10 shrink-0 text-sky-500" />
                    ) : (
                      <CheckCircle2 className="h-10 w-10 shrink-0 text-emerald-500" />
                    )}
                    <h2 className="text-3xl font-black" data-testid="text-kiosk-heading">
                      {feedback.res.alreadyArrived
                        ? feedback.res.message
                        : `Welcome, ${feedback.res.arrival.patientName.split(' ')[0]}`}
                    </h2>
                  </div>
                  {!feedback.res.alreadyArrived && (
                    <p className="mt-2 text-base text-[#4A5975]" data-testid="text-kiosk-message">
                      {feedback.res.message}
                    </p>
                  )}
                  <div className="mt-6 flex flex-wrap items-end gap-6">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#718096]">Your Token</div>
                      <div className="font-mono text-6xl font-black text-[#172C83]" data-testid="text-kiosk-token">
                        {feedback.res.arrival.tokenCode}
                      </div>
                    </div>
                    <div className="space-y-1.5 text-base">
                      <div className="flex items-center gap-2 font-semibold">
                        <Stethoscope className="h-5 w-5 text-[#315CEB]" />
                        {feedback.res.arrival.doctorName}
                      </div>
                      {feedback.res.arrival.roomName && (
                        <div className="flex items-center gap-2 font-semibold">
                          <DoorOpen className="h-5 w-5 text-[#0A7D8C]" />
                          OPD Room {feedback.res.arrival.roomName}
                        </div>
                      )}
                    </div>
                  </div>
                  <p className="mt-6 text-sm text-[#5F6F86]">Please take a seat and watch the waiting room display for your token.</p>
                </div>
              ) : feedback?.kind === 'error' ? (
                <div className="rounded-3xl border-2 border-rose-300 bg-white p-8 shadow-lg" data-testid="kiosk-error">
                  <AlertCircle className="h-10 w-10 text-rose-500" />
                  <h2 className="mt-3 text-2xl font-black">We could not check you in</h2>
                  <p className="mt-2 text-base text-rose-900" data-testid="text-kiosk-error">{feedback.message}</p>
                  <p className="mt-4 text-sm text-[#5F6F86]">Please visit the front desk for help.</p>
                </div>
              ) : (
                <div>
                  <h2 className="text-4xl font-black leading-tight tracking-tight sm:text-5xl">
                    Arrived? <span className="text-[#087DE5]">Scan your token.</span>
                  </h2>
                  <ol className="mt-6 space-y-3 text-lg text-[#4A5975]">
                    <li><span className="mr-2 font-mono font-bold text-[#172C83]">01</span>Open your DigiQ check-in pass or booking email.</li>
                    <li><span className="mr-2 font-mono font-bold text-[#172C83]">02</span>Hold the QR code up to the scanner, or type your token code and last 4 mobile digits.</li>
                    <li><span className="mr-2 font-mono font-bold text-[#172C83]">03</span>Take a seat once you see your token confirmed.</li>
                  </ol>
                  <p className="mt-6 text-sm text-[#718096]">No token yet? Please book at the front desk.</p>
                </div>
              )}
              {feedback && (
                <Button
                  type="button"
                  onClick={reset}
                  className="h-12 rounded-2xl bg-[#172C83] px-6 text-base font-bold text-white"
                  data-testid="button-kiosk-next"
                >
                  Next Patient
                </Button>
              )}
            </section>
            <section className="rounded-3xl border border-white bg-white/70 p-5 shadow-sm backdrop-blur">
              <TokenQrScanner
                onSubmit={handleScan}
                disabled={feedback !== null}
                autoStartCamera
                focusSignal={focusSignal}
                requirePhoneLast4ForShortCode
                size="large"
                testIdPrefix="kiosk-scanner"
              />
            </section>
          </>
        )}
      </main>
    </div>
  );
}
