import { useState, type FormEvent } from 'react';
import { useChangeAdminPassword } from '@workspace/api-client-react';
import { KeyRound, CheckCircle2 } from 'lucide-react';
import { PageHeader, Panel } from '@/components/kit';
import { useAdminPermission } from '@/components/app-shell';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/auth';
import { useToast } from '@/hooks/use-toast';

export default function ChangePasswordPage() {
  const { can } = useAdminPermission();
  const canEditSettings = can('settings', 'edit');
  const change = useChangeAdminPassword();
  const { toast } = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [localErr, setLocalErr] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalErr(null);
    if (next.length < 12) return setLocalErr('New password must be at least 12 characters.');
    if (next !== confirmPw) return setLocalErr('New password and confirmation do not match.');
    if (next === cur) return setLocalErr('New password must differ from the current one.');
    change.mutate({ data: { currentPassword: cur, newPassword: next } }, {
      onSuccess: (r) => {
        setCur('');
        setNext('');
        setConfirmPw('');
        toast({ title: 'Password updated', description: r.message });
      },
    });
  };

  const strength = Math.min(
    4,
    [
      next.length >= 12,
      /[A-Z]/.test(next) && /[a-z]/.test(next),
      /\d/.test(next),
      /[^A-Za-z0-9]/.test(next),
    ].filter(Boolean).length,
  );

  return (
    <div>
      <PageHeader
        eyebrow="Account"
        title="Change Password"
        description="Rotate your administrator credentials to keep this console secure."
      />
      <div className="max-w-xl">
        <Panel title="Change password" subtitle="Minimum 12 characters" bodyClass="p-5">
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="cur">Current password</Label>
              <Input
                id="cur"
                type="password"
                autoComplete="current-password"
                required
                value={cur}
                onChange={(e) => setCur(e.target.value)}
                className="h-10 rounded-xl"
                data-testid="input-current-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new">New password</Label>
              <Input
                id="new"
                type="password"
                autoComplete="new-password"
                required
                value={next}
                onChange={(e) => setNext(e.target.value)}
                className="h-10 rounded-xl"
                data-testid="input-new-password"
              />
              <div className="flex gap-1 pt-1">
                {[0, 1, 2, 3].map((i) => (
                  <span
                    key={i}
                    className={`h-1 flex-1 rounded-full ${
                      i < strength ? (strength >= 3 ? 'bg-[#12BFD0]' : 'bg-amber-400') : 'bg-[#E6ECF7]'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="conf">Confirm new password</Label>
              <Input
                id="conf"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                className="h-10 rounded-xl"
                data-testid="input-confirm-password"
              />
            </div>
            {(localErr || change.isError) && (
              <div
                className="rounded-lg bg-rose-50 px-3 py-2 text-[13px] text-rose-700"
                data-testid="status-password-error"
              >
                {localErr ?? errorMessage(change.error)}
              </div>
            )}
            {change.isSuccess && !localErr && (
              <div className="flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-[13px] text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                {change.data.message}
              </div>
            )}
            <Button
              type="submit"
              disabled={change.isPending || !canEditSettings}
              className="w-full rounded-xl bg-[#172C83] hover:bg-[#10235D]"
              data-testid="button-change-password"
            >
              <KeyRound className="mr-1.5 h-4 w-4" />
              {change.isPending ? 'Updating…' : 'Update password'}
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
