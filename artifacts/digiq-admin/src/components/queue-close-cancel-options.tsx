import { AlertTriangle, CheckCircle2, MessageSquareWarning, Users } from 'lucide-react';

import { Checkbox } from '@/components/ui/checkbox';
import type { ClinicQueueToken, QueueSessionCancelMode } from '@/lib/clinic-api';
import { cn } from '@/lib/utils';

interface QueueCloseCancelOptionsProps {
  action: 'stop' | 'end';
  remainingTokens: ClinicQueueToken[];
  cancelMode: QueueSessionCancelMode;
  onCancelModeChange: (mode: QueueSessionCancelMode) => void;
  selectedBookingIds: string[];
  onSelectedBookingIdsChange: (ids: string[]) => void;
  disabled?: boolean;
}

function statusPillMeta(status: ClinicQueueToken['status']): { label: string; className: string } {
  if (status === 'checked_in') {
    return { label: 'Arrived', className: 'bg-sky-100 text-sky-800' };
  }
  if (status === 'missed') {
    return { label: 'Missed', className: 'bg-amber-100 text-amber-800' };
  }
  return { label: 'Waiting', className: 'bg-slate-100 text-slate-700' };
}

export function QueueCloseCancelOptions({
  action,
  remainingTokens,
  cancelMode,
  onCancelModeChange,
  selectedBookingIds,
  onSelectedBookingIdsChange,
  disabled = false,
}: QueueCloseCancelOptionsProps) {
  const remainingCount = remainingTokens.length;
  const actionVerb = action === 'stop' ? 'stop' : 'end';
  const selectedSet = new Set(selectedBookingIds);

  function toggleToken(bookingId: string, checked: boolean) {
    if (checked) {
      if (!selectedSet.has(bookingId)) {
        onSelectedBookingIdsChange([...selectedBookingIds, bookingId]);
      }
    } else {
      onSelectedBookingIdsChange(selectedBookingIds.filter((id) => id !== bookingId));
    }
  }

  function selectAll() {
    onSelectedBookingIdsChange(remainingTokens.map((t) => t.id));
  }

  function clearAll() {
    onSelectedBookingIdsChange([]);
  }

  if (remainingCount === 0) {
    return (
      <div
        className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-xs font-semibold text-emerald-900"
        data-testid="session-close-no-remaining"
      >
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        <span>No remaining waiting or arrived patients in this slot.</span>
      </div>
    );
  }

  return (
    <div
      className="space-y-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-3.5"
      data-testid="session-close-cancel-section"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
          <Users className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-extrabold text-[#172B4D]" data-testid="text-remaining-patients-count">
            {remainingCount} remaining waiting/arrived patient{remainingCount === 1 ? '' : 's'} in this slot
          </div>
          <p className="mt-0.5 text-[11px] text-[#5F6F86]">
            Choose whether to cancel remaining tokens and send cancellation SMS/email notifications before you{' '}
            {actionVerb} this queue.
          </p>
        </div>
      </div>

      <div className="space-y-2" role="radiogroup" aria-label="Remaining patient cancellation option">
        <label
          className={cn(
            'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs transition-colors',
            cancelMode === 'all'
              ? 'border-rose-300 bg-rose-50/70 text-rose-950'
              : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#F4F8FF]',
            disabled && 'pointer-events-none opacity-60',
          )}
          data-testid="option-cancel-mode-all"
        >
          <input
            type="radio"
            name="session-cancel-mode"
            value="all"
            checked={cancelMode === 'all'}
            disabled={disabled}
            onChange={() => onCancelModeChange('all')}
            className="mt-0.5 h-3.5 w-3.5 accent-rose-600"
          />
          <div className="min-w-0 flex-1">
            <div className="font-bold">
              Cancel all {remainingCount} remaining patient{remainingCount === 1 ? '' : 's'} &amp; send cancellation SMS
            </div>
            <div className="mt-0.5 text-[11px] text-[#5F6F86]">
              Cancels every waiting/arrived token with the reason above and queues cancellation SMS/email alerts.
            </div>
          </div>
        </label>

        <label
          className={cn(
            'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs transition-colors',
            cancelMode === 'selected'
              ? 'border-[#315CEB] bg-[#EEF4FF] text-[#10235D]'
              : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#F4F8FF]',
            disabled && 'pointer-events-none opacity-60',
          )}
          data-testid="option-cancel-mode-selected"
        >
          <input
            type="radio"
            name="session-cancel-mode"
            value="selected"
            checked={cancelMode === 'selected'}
            disabled={disabled}
            onChange={() => onCancelModeChange('selected')}
            className="mt-0.5 h-3.5 w-3.5 accent-[#315CEB]"
          />
          <div className="min-w-0 flex-1">
            <div className="font-bold">Cancel selected patients &amp; send cancellation SMS</div>
            <div className="mt-0.5 text-[11px] text-[#5F6F86]">
              Pick specific waiting/arrived patients below. Unselected patients remain in the slot.
            </div>
          </div>
        </label>

        <label
          className={cn(
            'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5 text-xs transition-colors',
            cancelMode === 'none'
              ? 'border-[#172C83] bg-white text-[#172B4D] ring-1 ring-[#172C83]/20'
              : 'border-[#DCE6F7] bg-white text-[#172B4D] hover:bg-[#F4F8FF]',
            disabled && 'pointer-events-none opacity-60',
          )}
          data-testid="option-cancel-mode-none"
        >
          <input
            type="radio"
            name="session-cancel-mode"
            value="none"
            checked={cancelMode === 'none'}
            disabled={disabled}
            onChange={() => onCancelModeChange('none')}
            className="mt-0.5 h-3.5 w-3.5 accent-[#172C83]"
          />
          <div className="min-w-0 flex-1">
            <div className="font-bold">Do not cancel remaining patients</div>
            <div className="mt-0.5 text-[11px] text-[#5F6F86]">
              Only {actionVerb} the queue session and keep remaining tokens open.
            </div>
          </div>
        </label>
      </div>

      {cancelMode === 'selected' && (
        <div
          className="space-y-2 rounded-xl border border-[#DCE6F7] bg-white p-2.5"
          data-testid="session-close-patient-checklist"
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-bold text-[#172B4D]">
              Select patients ({selectedBookingIds.length} of {remainingCount} selected)
            </span>
            <div className="flex items-center gap-2 text-[11px] font-semibold">
              <button
                type="button"
                disabled={disabled}
                onClick={selectAll}
                className="text-[#315CEB] hover:underline disabled:opacity-50"
                data-testid="button-select-all-cancel-patients"
              >
                Select all
              </button>
              <span className="text-[#CBD5E1]">|</span>
              <button
                type="button"
                disabled={disabled}
                onClick={clearAll}
                className="text-[#5F6F86] hover:underline disabled:opacity-50"
                data-testid="button-clear-cancel-patients"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
            {remainingTokens.map((token) => {
              const checked = selectedSet.has(token.id);
              const badge = statusPillMeta(token.status);
              return (
                <label
                  key={token.id}
                  className={cn(
                    'flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-2 text-xs transition-colors',
                    checked
                      ? 'border-[#B5CEFA] bg-[#F0F6FF]'
                      : 'border-transparent bg-[#F8FAFE] hover:border-[#DCE6F7]',
                    disabled && 'pointer-events-none opacity-60',
                  )}
                  data-testid={`cancel-patient-row-${token.tokenCode}`}
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={(v) => toggleToken(token.id, Boolean(v))}
                    data-testid={`checkbox-cancel-patient-${token.tokenCode}`}
                  />
                  <span className="shrink-0 rounded-md bg-[#EAF3FF] px-1.5 py-0.5 font-mono text-[11px] font-extrabold text-[#172C83]">
                    {token.tokenCode}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-bold text-[#172B4D]">{token.patientName}</span>
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                          badge.className,
                        )}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div className="font-mono text-[10.5px] text-[#5F6F86]">{token.patientPhone}</div>
                  </div>
                </label>
              );
            })}
          </div>

          {selectedBookingIds.length === 0 && (
            <div className="flex items-center gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>Select at least one patient to cancel, or choose another option above.</span>
            </div>
          )}
        </div>
      )}

      {cancelMode !== 'none' && (
        <div className="flex items-start gap-1.5 rounded-lg bg-rose-50/80 px-2.5 py-1.5 text-[11px] font-medium text-rose-800">
          <MessageSquareWarning className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
          <span>
            Cancellation SMS/email notifications will be queued in the background for{' '}
            {cancelMode === 'all'
              ? `all ${remainingCount} remaining patient${remainingCount === 1 ? '' : 's'}`
              : `${selectedBookingIds.length} selected patient${selectedBookingIds.length === 1 ? '' : 's'}`}
            .
          </span>
        </div>
      )}
    </div>
  );
}
