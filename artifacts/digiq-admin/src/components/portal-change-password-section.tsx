import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { Panel } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  evaluateClinicPasswordRules,
  PasswordStrengthChecklist,
} from '@/pages/clinic-reset-password';

interface PortalChangePasswordSectionProps {
  portalLabel: string;
  accountLabel: string;
  accountDetail?: string | null;
  onSubmitPassword: (payload: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }) => Promise<{ message: string; revokedSessionCount?: number }>;
  onUnauthorized?: () => void;
}

function extractErrorDetails(err: unknown): {
  status?: number;
  message: string;
  details?: string[];
} {
  if (err && typeof err === 'object') {
    const maybeErr = err as {
      status?: number;
      message?: string;
      data?: { error?: string; details?: string[] };
    };
    return {
      status: maybeErr.status,
      message: maybeErr.data?.error || maybeErr.message || 'Unable to update password right now.',
      details: Array.isArray(maybeErr.data?.details) ? maybeErr.data.details : undefined,
    };
  }
  return { message: 'Unable to update password right now.' };
}

export function PortalChangePasswordSection({
  portalLabel,
  accountLabel,
  accountDetail,
  onSubmitPassword,
  onUnauthorized,
}: PortalChangePasswordSectionProps) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string[]>([]);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const rules = useMemo(() => evaluateClinicPasswordRules(newPassword), [newPassword]);
  const allRulesMet = rules.every((r) => r.met);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const isReusingCurrent =
    currentPassword.length > 0 && newPassword.length > 0 && currentPassword === newPassword;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setErrorDetails([]);
    setSuccessMessage(null);

    if (!currentPassword) {
      setErrorMessage('Please enter your current password.');
      return;
    }
    if (!allRulesMet) {
      setErrorMessage('Please ensure your new password meets all security requirements.');
      return;
    }
    if (!passwordsMatch) {
      setErrorMessage('New password and confirmation password do not match.');
      return;
    }
    if (isReusingCurrent) {
      setErrorMessage('New password must be different from your current password.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await onSubmitPassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowCurrent(false);
      setShowNew(false);
      setShowConfirm(false);
      setSuccessMessage(res.message);
      toast({
        title: 'Password updated',
        description: res.message,
      });
    } catch (err: unknown) {
      const parsed = extractErrorDetails(err);
      if (parsed.status === 401 && onUnauthorized) {
        const code =
          err && typeof err === 'object'
            ? (err as { data?: { code?: string } }).data?.code
            : undefined;
        if (code === 'UNAUTHENTICATED' || code === 'SESSION_INVALID') {
          onUnauthorized();
          return;
        }
      }
      setErrorMessage(parsed.message);
      setErrorDetails(parsed.details ?? []);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5" data-testid="section-change-password">
      <Panel
        title="Change Password"
        subtitle={`Update your ${portalLabel} sign-in password while keeping this session active.`}
        bodyClass="p-5 sm:p-6"
      >
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-[#172B4D]" data-testid="text-change-password-account">
                {accountLabel}
              </div>
              {accountDetail && (
                <div className="truncate text-xs text-[#5F6F86]">{accountDetail}</div>
              )}
            </div>
          </div>
          <span className="rounded-full border border-[#D0E2FC] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#172C83]">
            Other devices will be signed out
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="portal-current-password" className="text-xs font-semibold text-[#172B4D]">
              Current password
            </Label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="portal-current-password"
                type={showCurrent ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => {
                  setCurrentPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                  if (successMessage) setSuccessMessage(null);
                }}
                placeholder="Enter your current password"
                className="h-10 rounded-xl pl-9 pr-10"
                data-testid="input-current-password"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((v) => !v)}
                aria-label={showCurrent ? 'Hide current password' : 'Show current password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#5F6F86] hover:bg-[#EEF4FC] hover:text-[#172C83]"
                data-testid="button-toggle-current-password"
              >
                {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="portal-new-password" className="text-xs font-semibold text-[#172B4D]">
              New password
            </Label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="portal-new-password"
                type={showNew ? 'text' : 'password'}
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                  if (successMessage) setSuccessMessage(null);
                }}
                placeholder="Create a strong new password"
                className="h-10 rounded-xl pl-9 pr-10"
                data-testid="input-new-password"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? 'Hide new password' : 'Show new password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#5F6F86] hover:bg-[#EEF4FC] hover:text-[#172C83]"
                data-testid="button-toggle-new-password"
              >
                {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {isReusingCurrent && (
              <p className="text-xs font-medium text-amber-700" data-testid="hint-password-reuse">
                New password must be different from your current password.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="portal-confirm-password" className="text-xs font-semibold text-[#172B4D]">
              Confirm new password
            </Label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                id="portal-confirm-password"
                type={showConfirm ? 'text' : 'password'}
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                  if (successMessage) setSuccessMessage(null);
                }}
                placeholder="Re-enter your new password"
                className="h-10 rounded-xl pl-9 pr-10"
                data-testid="input-confirm-password"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                aria-label={showConfirm ? 'Hide confirmation password' : 'Show confirmation password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-[#5F6F86] hover:bg-[#EEF4FC] hover:text-[#172C83]"
                data-testid="button-toggle-confirm-password"
              >
                {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {confirmPassword.length > 0 && !passwordsMatch && (
              <p className="text-xs font-medium text-rose-600" data-testid="hint-password-mismatch">
                Confirmation password does not match.
              </p>
            )}
          </div>

          <PasswordStrengthChecklist password={newPassword} confirmPassword={confirmPassword} />

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[13px] text-rose-800"
              data-testid="status-change-password-error"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <div className="space-y-1">
                <div className="font-medium">{errorMessage}</div>
                {errorDetails.length > 1 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-rose-700">
                    {errorDetails.slice(1).map((detail) => (
                      <li key={detail}>{detail}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {successMessage && !errorMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-[13px] text-emerald-800"
              data-testid="status-change-password-success"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span className="font-medium">{successMessage}</span>
            </div>
          )}

          <div className="pt-1">
            <Button
              type="submit"
              disabled={submitting}
              className="h-10 w-full rounded-xl bg-[#172C83] text-sm font-semibold text-white hover:bg-[#10235D]"
              data-testid="button-submit-change-password"
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Updating password…
                </>
              ) : (
                <>
                  <KeyRound className="mr-1.5 h-4 w-4" />
                  Update Password
                </>
              )}
            </Button>
          </div>
        </form>
      </Panel>
    </div>
  );
}
