import { useState } from 'react';
import { AlertCircle, CheckCircle2, DoorOpen, Info, Stethoscope, UserRound } from 'lucide-react';
import { TokenQrScanner } from '@/components/token-qr-scanner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { CheckInArrivalResponse, ScanTokenQrPayload } from '@/lib/clinic-api';
import { formatIsoDateShort } from '@/lib/schedule-utils';

interface ScanTokenQrDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scan: (payload: ScanTokenQrPayload) => Promise<CheckInArrivalResponse>;
  branchId?: string | null;
  onArrived?: (res: CheckInArrivalResponse) => void;
}

export function ScanTokenQrDialog({ open, onOpenChange, scan, branchId, onArrived }: ScanTokenQrDialogProps) {
  const [result, setResult] = useState<CheckInArrivalResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setResult(null);
      setError(null);
    }
    onOpenChange(next);
  };

  const handleSubmit = async (code: string) => {
    setError(null);
    try {
      const res = await scan({ code, branchId: branchId || null });
      setResult(res);
      onArrived?.(res);
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : 'Unable to check in this token.');
    }
  };

  const a = result?.arrival;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto rounded-2xl sm:max-w-lg" data-testid="dialog-scan-token-qr">
        <DialogHeader>
          <DialogTitle className="text-[#172B4D]">Scan Token QR</DialogTitle>
          <DialogDescription>
            Scan a patient's check-in pass with the camera or a USB / Bluetooth scanner, or enter today's token code (e.g. T2) to mark them Arrived.
          </DialogDescription>
        </DialogHeader>

        {/* Mounted only while open, so the camera always stops on close */}
        {open && <TokenQrScanner onSubmit={handleSubmit} testIdPrefix="scan-token" />}

        {error && (
          <div
            className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs text-rose-900"
            data-testid="text-scan-token-error"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span className="font-semibold">{error}</span>
          </div>
        )}

        {result && a && (
          <div
            className={
              result.alreadyArrived
                ? 'rounded-xl border border-sky-200 bg-sky-50 p-4'
                : 'rounded-xl border border-emerald-200 bg-emerald-50 p-4'
            }
            data-testid="scan-token-result"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-extrabold text-[#172B4D]">
                {result.alreadyArrived ? (
                  <Info className="h-4 w-4 text-sky-600" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                )}
                {result.alreadyArrived ? 'Already Arrived' : 'Marked Arrived'}
              </div>
              <span
                className="rounded-lg bg-[#172C83] px-2.5 py-1 font-mono text-base font-black text-white"
                data-testid="text-scan-token-code"
              >
                {a.tokenCode}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#4A5975]">{result.message}</p>
            <div className="mt-3 grid gap-1.5 text-xs text-[#172B4D]">
              <div className="flex items-center gap-2 font-bold" data-testid="text-scan-patient-name">
                <UserRound className="h-3.5 w-3.5 text-[#087DE5]" />
                {a.patientName}
              </div>
              <div className="flex items-center gap-2">
                <Stethoscope className="h-3.5 w-3.5 text-[#315CEB]" />
                {a.doctorName} · {formatIsoDateShort(a.bookingDate)}
              </div>
              {a.roomName && (
                <div className="flex items-center gap-2">
                  <DoorOpen className="h-3.5 w-3.5 text-[#0A7D8C]" />
                  OPD Room: {a.roomName}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            className="rounded-xl text-xs font-semibold"
            data-testid="button-close-scan-token"
          >
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
