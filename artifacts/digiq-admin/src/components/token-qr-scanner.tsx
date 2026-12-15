import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BrowserQRCodeReader, type IScannerControls } from '@zxing/browser';
import { Camera, CameraOff, Keyboard, Loader2, ScanLine, Smartphone, VideoOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

type CameraState = 'idle' | 'starting' | 'live' | 'denied' | 'unsupported' | 'error';

const QR_PREFIX = 'digiq-checkin:';
const QR_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
const PHONE_LAST4_RE = /^\d{4}$/;

export function isQrCheckInPayload(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith(QR_PREFIX)) {
    return QR_CODE_RE.test(trimmed.slice(QR_PREFIX.length));
  }
  return QR_CODE_RE.test(trimmed);
}

interface TokenQrScannerProps {
  /** Called with a trimmed scanned/typed code and optional 4-digit mobile suffix. Never called concurrently. */
  onSubmit: (code: string, phoneLast4?: string) => Promise<unknown> | unknown;
  /** External busy flag (e.g. confirmation showing) blocks submissions. */
  disabled?: boolean;
  /** Start the camera automatically on mount. */
  autoStartCamera?: boolean;
  /** Bump to clear and re-focus the hardware/manual input (e.g. after kiosk reset). */
  focusSignal?: number;
  /** Require the last 4 digits of the patient's mobile number when typing a short token code. */
  requirePhoneLast4ForShortCode?: boolean;
  size?: 'compact' | 'large';
  testIdPrefix?: string;
}

const SAME_CODE_COOLDOWN_MS = 4000;

export function TokenQrScanner({
  onSubmit,
  disabled = false,
  autoStartCamera = false,
  focusSignal = 0,
  requirePhoneLast4ForShortCode = false,
  size = 'compact',
  testIdPrefix = 'qr-scanner',
}: TokenQrScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const phoneInputRef = useRef<HTMLInputElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const inFlightRef = useRef(false);
  const lastCodeRef = useRef<{ code: string; at: number } | null>(null);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const mountedRef = useRef(true);
  const cameraAttemptRef = useRef(0);

  const [cameraState, setCameraState] = useState<CameraState>('idle');
  const [cameraMessage, setCameraMessage] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [phoneLast4, setPhoneLast4] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const focusInput = useCallback(() => {
    window.setTimeout(() => inputRef.current?.focus(), 30);
  }, []);

  const submitCode = useCallback(
    async (raw: string, fromCamera: boolean, phoneLast4Value?: string) => {
      const code = raw.trim();
      if (!code || inFlightRef.current || disabledRef.current) return;
      const now = Date.now();
      if (
        fromCamera &&
        lastCodeRef.current &&
        lastCodeRef.current.code === code &&
        now - lastCodeRef.current.at < SAME_CODE_COOLDOWN_MS
      ) {
        return;
      }
      lastCodeRef.current = { code, at: now };
      inFlightRef.current = true;
      setSubmitting(true);
      try {
        await onSubmitRef.current(code, phoneLast4Value);
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setSubmitting(false);
          setManualCode('');
          setPhoneLast4('');
          setPhoneError(null);
          focusInput();
        }
      }
    },
    [focusInput],
  );

  const stopCamera = useCallback(() => {
    cameraAttemptRef.current += 1;
    try {
      controlsRef.current?.stop();
    } catch {
      // ignore
    }
    controlsRef.current = null;
    const video = videoRef.current;
    const stream = video?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
  }, []);

  const startCamera = useCallback(async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('unsupported');
      setCameraMessage(
        'Camera scanning is not supported in this browser or needs a secure (https) connection. Use a hardware scanner or type the code below.',
      );
      return;
    }
    if (!videoRef.current) return;
    stopCamera();
    const attempt = cameraAttemptRef.current;
    setCameraState('starting');
    setCameraMessage(null);
    try {
      const reader = new BrowserQRCodeReader(undefined, { delayBetweenScanAttempts: 250 });
      const controls = await reader.decodeFromConstraints(
        { video: { facingMode: { ideal: 'environment' } } },
        videoRef.current,
        (result) => {
          if (result) void submitCode(result.getText(), true);
        },
      );
      if (!mountedRef.current || attempt !== cameraAttemptRef.current) {
        controls.stop();
        return;
      }
      controlsRef.current = controls;
      setCameraState('live');
    } catch (err: any) {
      if (!mountedRef.current || attempt !== cameraAttemptRef.current) return;
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setCameraState('denied');
        setCameraMessage(
          'Camera permission was blocked. Allow camera access in your browser settings, or keep using the hardware scanner / manual entry below.',
        );
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        setCameraState('unsupported');
        setCameraMessage('No camera was found on this device. Use a hardware scanner or type the code below.');
      } else {
        setCameraState('error');
        setCameraMessage(
          err?.message
            ? `Could not start the camera: ${err.message}`
            : 'Could not start the camera. Manual entry is still available.',
        );
      }
    }
  }, [stopCamera, submitCode]);

  useEffect(() => {
    mountedRef.current = true;
    if (autoStartCamera) void startCamera();
    focusInput();
    return () => {
      mountedRef.current = false;
      stopCamera();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (focusSignal > 0) {
      setManualCode('');
      setPhoneLast4('');
      setPhoneError(null);
      focusInput();
    }
  }, [focusSignal, focusInput]);

  const trimmedManual = manualCode.trim();
  const needsPhoneLast4 =
    requirePhoneLast4ForShortCode &&
    trimmedManual.length > 0 &&
    !trimmedManual.toLowerCase().startsWith(QR_PREFIX) &&
    !isQrCheckInPayload(trimmedManual);

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmedManual || inFlightRef.current || disabledRef.current) return;
    if (needsPhoneLast4) {
      if (!PHONE_LAST4_RE.test(phoneLast4)) {
        setPhoneError('Enter the last 4 digits of your mobile number.');
        window.setTimeout(() => phoneInputRef.current?.focus(), 0);
        return;
      }
      setPhoneError(null);
      void submitCode(trimmedManual, false, phoneLast4);
      return;
    }
    void submitCode(trimmedManual, false);
  };

  const handleCameraToggle = () => {
    if (cameraState === 'live' || cameraState === 'starting') {
      stopCamera();
      setCameraState('idle');
    } else {
      void startCamera();
    }
  };

  const isLarge = size === 'large';
  const busy = submitting || disabled;
  const cameraOn = cameraState === 'live' || cameraState === 'starting';

  return (
    <div className="space-y-3" data-testid={`${testIdPrefix}-root`}>
      <div
        className={cn(
          'relative overflow-hidden rounded-2xl border border-[#CBE0FA] bg-[#0E1B4D]',
          isLarge ? 'aspect-[4/3] sm:aspect-video' : 'aspect-[4/3]',
        )}
      >
        <video
          ref={videoRef}
          muted
          playsInline
          className={cn('h-full w-full object-cover', !cameraOn && 'opacity-0')}
          data-testid={`${testIdPrefix}-video`}
        />
        {cameraOn && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="relative h-[62%] aspect-square rounded-2xl border-2 border-white/80 shadow-[0_0_0_2000px_rgba(14,27,77,0.35)]">
              <div className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 animate-pulse rounded bg-[#12BFD0]" />
            </div>
          </div>
        )}
        {!cameraOn && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-white">
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-white/10">
              {cameraState === 'denied' || cameraState === 'unsupported' || cameraState === 'error' ? (
                <VideoOff className="h-6 w-6 text-amber-300" />
              ) : (
                <ScanLine className="h-6 w-6 text-[#7FE3EE]" />
              )}
            </span>
            <p
              className={cn('max-w-sm text-xs leading-relaxed text-white/85', isLarge && 'text-sm')}
              data-testid={`${testIdPrefix}-camera-message`}
            >
              {cameraMessage ||
                'Point a hardware scanner at the token QR, or turn on the camera to scan from this device.'}
            </p>
          </div>
        )}
        {cameraState === 'starting' && (
          <div className="absolute inset-0 grid place-items-center bg-[#0E1B4D]/60 text-white">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        )}
        {submitting && (
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-2 bg-[#0E1B4D]/85 py-2 text-xs font-semibold text-white">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Checking token...
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleCameraToggle}
          disabled={cameraState === 'unsupported'}
          className="h-9 rounded-xl border-[#CBE0FA] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EFF6FF]"
          data-testid={`${testIdPrefix}-toggle-camera`}
        >
          {cameraOn ? <CameraOff className="mr-1.5 h-3.5 w-3.5" /> : <Camera className="mr-1.5 h-3.5 w-3.5" />}
          {cameraOn ? 'Stop Camera' : cameraState === 'denied' || cameraState === 'error' ? 'Retry Camera' : 'Use Camera'}
        </Button>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#5F6F86]">
          <Keyboard className="h-3.5 w-3.5 text-[#087DE5]" />
          Hardware scanner ready
        </span>
      </div>

      <form onSubmit={handleManualSubmit} className="space-y-2.5">
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            value={manualCode}
            onChange={(e) => {
              const next = e.target.value;
              setManualCode(next);
              setPhoneError(null);
              if (!next.trim()) setPhoneLast4('');
            }}
            placeholder="Scan QR or enter token code (e.g. T2)"
            aria-label="Token QR code or short token code"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            className={cn('min-w-0 flex-1 rounded-xl border-[#CBE0FA] bg-white font-mono text-xs', isLarge && 'h-12 text-sm')}
            data-testid={`${testIdPrefix}-input`}
          />
          <Button
            type="submit"
            disabled={busy || !trimmedManual}
            className={cn(
              'shrink-0 whitespace-nowrap rounded-xl bg-gradient-to-r from-[#172C83] to-[#087DE5] text-xs font-bold text-white hover:opacity-95',
              isLarge && 'h-12 px-5 text-sm',
            )}
            data-testid={`${testIdPrefix}-submit`}
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Mark as Arrived'}
          </Button>
        </div>

        {needsPhoneLast4 && (
          <div
            className="rounded-xl border border-[#CBE0FA] bg-[#F5F9FF] p-3"
            data-testid={`${testIdPrefix}-phone-section`}
          >
            <label
              htmlFor={`${testIdPrefix}-phone-last4`}
              className="flex items-center gap-1.5 text-xs font-semibold text-[#172C83]"
            >
              <Smartphone className="h-3.5 w-3.5 text-[#087DE5]" />
              Last 4 digits of your mobile number
            </label>
            <div className="mt-1.5 flex items-center gap-2">
              <Input
                id={`${testIdPrefix}-phone-last4`}
                ref={phoneInputRef}
                type="tel"
                inputMode="numeric"
                maxLength={4}
                value={phoneLast4}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setPhoneLast4(digits);
                  setPhoneError(null);
                }}
                placeholder="4 digits (e.g. 4321)"
                aria-label="Last 4 digits of mobile number"
                autoComplete="off"
                disabled={busy}
                className={cn(
                  'max-w-[180px] rounded-xl border-[#CBE0FA] bg-white font-mono text-xs tracking-widest',
                  isLarge && 'h-11 text-base',
                )}
                data-testid={`${testIdPrefix}-phone-last4`}
              />
              <span className="text-[11px] text-[#5F6F86]">Required to verify your token</span>
            </div>
            {phoneError && (
              <p className="mt-1.5 text-xs font-semibold text-rose-600" data-testid={`${testIdPrefix}-phone-error`}>
                {phoneError}
              </p>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
