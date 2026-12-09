import { useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, KeyRound, Mail, MessageSquareText, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PortalLinkStatus } from '@/lib/doctor-api';

export interface DoctorInviteDialogData {
  doctorName: string;
  phone: string;
  portalLinkStatus: PortalLinkStatus;
  accountExists: boolean;
  alreadyAccepted: boolean;
  setupUrl: string | null;
  loginUrl: string;
  message: string;
  delivery?: {
    sms: { attempted: boolean; sent: boolean; reason?: string | null };
    email: { attempted: boolean; sent: boolean; reason?: string | null };
  };
}

export function DoctorPortalStatusBadge({
  status,
  testId,
}: {
  status?: PortalLinkStatus | null;
  testId?: string;
}) {
  const s = status || 'not_invited';
  const styles: Record<PortalLinkStatus, { cls: string; label: string }> = {
    accepted: {
      cls: 'border-emerald-200 bg-emerald-50 text-emerald-800',
      label: 'Portal Active',
    },
    invite_sent: {
      cls: 'border-blue-200 bg-blue-50 text-blue-800',
      label: 'Invite Sent',
    },
    pending_acceptance: {
      cls: 'border-amber-200 bg-amber-50 text-amber-800',
      label: 'Pending Acceptance',
    },
    declined: {
      cls: 'border-rose-200 bg-rose-50 text-rose-700',
      label: 'Declined',
    },
    not_invited: {
      cls: 'border-[#DCE6F7] bg-[#F8FAFE] text-[#64748B]',
      label: 'Not Invited',
    },
  };
  const cfg = styles[s] || styles.not_invited;
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold ${cfg.cls}`}
    >
      <KeyRound className="h-2.5 w-2.5" />
      {cfg.label}
    </span>
  );
}

export function DoctorInviteResultDialog({
  data,
  onClose,
}: {
  data: DoctorInviteDialogData | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const linkToCopy = data?.setupUrl || data?.loginUrl || '';

  async function handleCopy() {
    if (!linkToCopy) return;
    try {
      await navigator.clipboard.writeText(linkToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <Dialog open={Boolean(data)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="rounded-2xl border-[#DCE6F7] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[#172B4D]">
            <span className="grid h-8 w-8 place-items-center rounded-xl bg-[#EAF3FF] text-[#172C83]">
              <Send className="h-4 w-4" />
            </span>
            Doctor Portal Invite Sent
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-[#4A5975]">
            {data?.message}
          </DialogDescription>
        </DialogHeader>

        {data && (
          <div className="space-y-4 py-1">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] px-3.5 py-2.5">
              <div>
                <div className="text-sm font-bold text-[#172B4D]">{data.doctorName}</div>
                <div className="font-mono text-xs text-[#526B94]">{data.phone}</div>
              </div>
              <DoctorPortalStatusBadge status={data.portalLinkStatus} />
            </div>

            {data.setupUrl ? (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[#172B4D]">
                  One-time Activation & Password Setup Link
                </div>
                <div className="flex items-center gap-2 rounded-xl border border-[#C8DDF8] bg-[#F0F6FF] p-2.5">
                  <code
                    className="min-w-0 flex-1 break-all font-mono text-[11.5px] text-[#10235D]"
                    data-testid="text-doctor-invite-setup-url"
                  >
                    {data.setupUrl}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleCopy}
                    className="h-8 shrink-0 rounded-lg border-[#B5CEFA] bg-white px-2.5 text-xs font-semibold text-[#172C83]"
                    data-testid="button-copy-doctor-invite-link"
                  >
                    {copied ? (
                      <>
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="mr-1 h-3.5 w-3.5" />
                        Copy Link
                      </>
                    )}
                  </Button>
                </div>
                <p className="text-[11px] text-[#718096]">
                  Share this link with the doctor. They will verify their mobile number via 6-digit OTP and set their password.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[#172B4D]">
                  Doctor Portal Sign-In Link
                </div>
                <div className="flex items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F8FAFE] p-2.5">
                  <code className="min-w-0 flex-1 break-all font-mono text-[11.5px] text-[#10235D]">
                    {data.loginUrl}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleCopy}
                    className="h-8 shrink-0 rounded-lg px-2.5 text-xs"
                  >
                    {copied ? (
                      <>
                        <CheckCircle2 className="mr-1 h-3.5 w-3.5 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="mr-1 h-3.5 w-3.5" />
                        Copy
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {data.delivery && (
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <div className="flex items-center gap-1.5 rounded-lg border border-[#E6ECF7] bg-white px-2.5 py-2 text-[#4A5975]">
                  <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                  <span>
                    SMS:{' '}
                    <strong className={data.delivery.sms.sent ? 'text-emerald-700' : 'text-[#4A5975]'}>
                      {data.delivery.sms.sent ? 'Sent' : 'Logged / Copy link'}
                    </strong>
                  </span>
                </div>
                <div className="flex items-center gap-1.5 rounded-lg border border-[#E6ECF7] bg-white px-2.5 py-2 text-[#4A5975]">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-[#315CEB]" />
                  <span>
                    Email:{' '}
                    <strong className={data.delivery.email.sent ? 'text-emerald-700' : 'text-[#4A5975]'}>
                      {data.delivery.email.sent
                        ? 'Sent'
                        : data.delivery.email.attempted
                          ? 'Failed'
                          : 'Not configured'}
                    </strong>
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          {data?.setupUrl && (
            <a
              href={data.setupUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[#DCE6F7] px-3 text-xs font-semibold text-[#172C83] hover:bg-[#F4F8FF]"
            >
              Open Setup Page
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          <Button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl bg-[#172C83] px-4 text-xs font-semibold text-white hover:bg-[#10235D]"
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
