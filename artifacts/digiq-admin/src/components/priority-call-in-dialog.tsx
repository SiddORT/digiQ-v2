import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, AlertTriangle, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { ClinicQueueToken } from '@/lib/clinic-api';

export const PRIORITY_OVERRIDE_REASON_PRESETS = [
  'Urgent clinical distress / acute symptoms',
  'Elderly or high-risk patient priority',
  'Doctor requested immediate clinical review',
  'Post-procedure or emergency follow-up',
];

interface PriorityCallInDialogProps {
  open: boolean;
  token: ClinicQueueToken | null;
  earlierArrivedToken: ClinicQueueToken | null;
  submitting: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (reason: string) => void;
}

export function PriorityCallInDialog({
  open,
  token,
  earlierArrivedToken,
  submitting,
  error,
  onOpenChange,
  onConfirm,
}: PriorityCallInDialogProps) {
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason('');
      setLocalError(null);
    }
  }, [open, token?.id]);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setLocalError('Please enter a brief clinical reason (at least 3 characters).');
      return;
    }
    setLocalError(null);
    onConfirm(trimmed);
  }

  const displayError = localError || error;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !submitting && onOpenChange(nextOpen)}>
      <DialogContent
        className="max-w-md rounded-2xl"
        data-testid="priority-call-in-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-extrabold text-[#172B4D]">
            <ShieldAlert className="h-5 w-5 text-amber-600" />
            Priority Call In (Out of Sequence)
          </DialogTitle>
          <DialogDescription className="text-xs text-[#5F6F86]">
            {token ? (
              <>
                Call token <strong className="font-mono text-[#172B4D]">{token.tokenCode}</strong> (
                {token.patientName}) into consultation ahead of normal queue order. This override
                and your reason will be logged in the queue history.
              </>
            ) : (
              'Call an urgent arrived patient ahead of earlier arrived tokens.'
            )}
          </DialogDescription>
        </DialogHeader>

        {earlierArrivedToken && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              Earlier arrived token{' '}
              <strong className="font-mono">{earlierArrivedToken.tokenCode}</strong> (
              {earlierArrivedToken.patientName}) will remain at the front of the waiting queue and
              be called next once this consultation finishes.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <Label
              htmlFor="priority-override-reason"
              className="text-xs font-bold text-[#172B4D]"
            >
              Clinical reason <span className="text-rose-600">*</span>
            </Label>
            <div className="flex flex-wrap gap-1.5">
              {PRIORITY_OVERRIDE_REASON_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setReason(preset);
                    setLocalError(null);
                  }}
                  className="rounded-lg border border-amber-200 bg-amber-50/60 px-2 py-1 text-left text-[11px] font-medium text-amber-900 transition-colors hover:bg-amber-100"
                >
                  {preset}
                </button>
              ))}
            </div>
            <Textarea
              id="priority-override-reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (localError) setLocalError(null);
              }}
              placeholder="e.g., Acute chest discomfort — needs immediate clinical evaluation"
              maxLength={255}
              rows={3}
              disabled={submitting}
              className="rounded-xl border-[#DCE6F7] text-xs"
              data-testid="input-priority-override-reason"
            />
            <div className="flex items-center justify-between text-[11px] text-[#718096]">
              <span>Required for audit history</span>
              <span>{reason.trim().length}/255</span>
            </div>
          </div>

          {displayError && (
            <div
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
              data-testid="priority-call-in-error"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{displayError}</span>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
              className="h-9 rounded-xl border-[#DCE6F7] text-xs font-semibold text-[#526B94]"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || reason.trim().length < 3}
              className="h-9 rounded-xl bg-amber-600 px-4 text-xs font-bold text-white hover:bg-amber-700"
              data-testid="button-confirm-priority-call-in"
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Calling In...
                </>
              ) : (
                <>
                  <ShieldAlert className="mr-1.5 h-3.5 w-3.5" />
                  Confirm Priority Call In
                </>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
