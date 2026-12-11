import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useRoute } from 'wouter';
import {
  Mail, Save, Monitor, Smartphone, ShieldCheck, Code2, Sparkles, Type, Send, CheckCircle2,
  ArrowLeft, Search, Building2, Stethoscope, User, Pencil, LayoutGrid, List,
  CalendarClock, RefreshCw, AlertTriangle,
} from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState, EmptyState } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import {
  adminFetchJson,
  errorMessage,
  fmtDateTime,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';
import { cn } from '@/lib/utils';
import {
  type AudienceFilter,
  type AudienceRole,
  type CommunicationTemplateItem,
  type StatusFilter,
  type TextareaSelection,
  COMMUNICATION_TEMPLATES_API,
  audiencePillTone,
  findUnrecognizedPlaceholders,
  inferTemplateAudience,
  insertTokenAtSelection,
  renderTemplateWithSample,
  toggleTemplateStatusRequest,
} from '@/lib/template-catalog';

import { useAdminPermission } from '@/components/app-shell';

export type EmailTemplateItem = CommunicationTemplateItem;

const API_BASE = COMMUNICATION_TEMPLATES_API;
const QUERY_KEY = ['communication-templates', 'email'] as const;
const DAILY_SUMMARY_TEMPLATE_KEYS = new Set([
  'clinic_daily_summary',
  'clinic_group_daily_summary',
  'doctor_daily_summary',
]);

type DailySummaryDispatchMode = 'send_and_retry' | 'retry_failed_only';

interface DailySummaryFailedItem {
  id: string;
  recipientType: string;
  recipientEmail: string;
  templateKey: string;
  errorMessage: string;
  dispatchedAt: string | null;
}

interface DailySummaryStatusResponse {
  summaryDate: string;
  smtpEnabled: boolean;
  templatesActive: Record<string, boolean>;
  anyTemplateActive: boolean;
  ready: boolean;
  counts: {
    total: number;
    sent: number;
    failed: number;
    claimed: number;
  };
  failedDispatches: DailySummaryFailedItem[];
}

interface DailySummaryDispatchResponse {
  message: string;
  summaryDate: string;
  mode: DailySummaryDispatchMode;
  stats: {
    clinicsSent: number;
    branchesSent: number;
    groupsSent: number;
    doctorsSent: number;
    totalSent: number;
    skippedDuplicate: number;
    failed: number;
  };
  status: DailySummaryStatusResponse;
}

function getTodayIstDateString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function fetchDailySummaryStatus(summaryDate: string): Promise<DailySummaryStatusResponse> {
  const qs = summaryDate ? `?summaryDate=${encodeURIComponent(summaryDate)}` : '';
  return adminFetchJson<DailySummaryStatusResponse>(
    `${API_BASE}/daily-summaries/status${qs}`,
    {},
    'Failed to load daily summary dispatch status.',
  );
}

async function dispatchDailySummariesRequest(payload: {
  summaryDate: string;
  mode: DailySummaryDispatchMode;
}): Promise<DailySummaryDispatchResponse> {
  return adminFetchJson<DailySummaryDispatchResponse>(
    `${API_BASE}/daily-summaries/dispatch`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    'Failed to dispatch daily summary emails.',
  );
}

function AudienceIcon({ role, className = 'h-3 w-3' }: { role: AudienceRole; className?: string }) {
  if (role === 'clinic') return <Building2 className={className} />;
  if (role === 'doctor') return <Stethoscope className={className} />;
  if (role === 'patient') return <User className={className} />;
  return <ShieldCheck className={className} />;
}

function sanitizeEmailPreviewHtml(html: string): string {
  if (!html || typeof window === 'undefined') return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form').forEach((el) => el.remove());
    doc.body?.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on') || val.startsWith('javascript:')) {
          el.removeAttribute(attr.name);
        }
      }
    });
    return doc.body ? doc.body.innerHTML : html;
  } catch {
    return '';
  }
}

function htmlToPlainText(html: string): string {
  if (!html) return '';
  if (!/<[a-z][\s\S]*>/i.test(html)) return html.trim();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style, script, title').forEach((el) => el.remove());
  const raw = doc.body?.innerText || doc.body?.textContent || '';
  return raw
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
    .join('\n')
    .trim();
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plainTextToBrandedHtml(text: string, title = 'DigiQ Doctors'): string {
  const lines = text.split('\n');
  const blocks: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\{\{\s*otp\s*\}\}$/i.test(line)) {
      blocks.push(
        `<div style="margin:20px 0;padding:20px;border-radius:14px;background-color:#F0F6FF;border:1px solid #C8DDF8;text-align:center;">
          <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#315CEB;margin-bottom:8px;">Your Verification OTP</div>
          <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:800;letter-spacing:0.24em;color:#10235D;">{{otp}}</div>
        </div>`,
      );
    } else {
      const formatted = escapeHtml(line).replace(
        /(\{\{\s*[a-zA-Z0-9_]+\s*\}\})/g,
        '<strong style="color:#10235D;">$1</strong>',
      );
      blocks.push(`<p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#334155;">${formatted}</p>`);
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F7FC;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#172B4D;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F4F7FC;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E2EAF6;overflow:hidden;box-shadow:0 12px 32px -16px rgba(16,35,93,0.16);">
          <tr>
            <td style="background:linear-gradient(135deg,#10235D 0%,#172C83 58%,#087DE5 100%);padding:26px 32px;text-align:center;">
              <div style="font-size:22px;font-weight:800;letter-spacing:-0.02em;color:#FFFFFF;">DigiQ Doctors</div>
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Healthcare Operations Platform</div>
            </td>
          </tr>
          <tr>
            <td style="padding:32px;">
              ${blocks.join('\n              ')}
            </td>
          </tr>
          <tr>
            <td style="background-color:#F8FAFE;border-top:1px solid #E6ECF7;padding:18px 32px;text-align:center;font-size:11px;color:#718096;">
              DigiQ Healthcare Operations Platform · Know. Plan. Arrive. Consult.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function fetchEmailTemplates(): Promise<EmailTemplateItem[]> {
  const data = await adminFetchJson<{ items?: EmailTemplateItem[] }>(
    `${API_BASE}?channel=email`,
    {},
    'Failed to load email templates.',
  );
  return data.items || [];
}

async function updateEmailTemplate(
  id: string,
  payload: Record<string, unknown>,
): Promise<{ message?: string; template?: EmailTemplateItem }> {
  return adminFetchJson<{ message?: string; template?: EmailTemplateItem }>(
    `${API_BASE}/${id}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    'Failed to save email template.',
  );
}

async function sendTestEmailRequest(
  id: string,
  payload: { toEmail: string; subject: string; body: string },
): Promise<{ message?: string }> {
  return adminFetchJson<{ message?: string }>(
    `${API_BASE}/${id}/test-email`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    'Failed to send test email.',
  );
}

function DailySummaryDispatchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const todayIst = useMemo(() => getTodayIstDateString(), []);
  const [summaryDate, setSummaryDate] = useState<string>(todayIst);
  const [mode, setMode] = useState<DailySummaryDispatchMode>('send_and_retry');
  const [lastResult, setLastResult] = useState<DailySummaryDispatchResponse | null>(null);

  useEffect(() => {
    if (open) {
      setLastResult(null);
    }
  }, [open, summaryDate]);

  const statusQuery = useQuery({
    queryKey: ['daily-summary-dispatch-status', summaryDate],
    queryFn: () => fetchDailySummaryStatus(summaryDate),
    enabled: open && Boolean(summaryDate),
  });

  const dispatchMutation = useMutation({
    mutationFn: () => dispatchDailySummariesRequest({ summaryDate, mode }),
    onSuccess: (res) => {
      setLastResult(res);
      qc.setQueryData(['daily-summary-dispatch-status', summaryDate], res.status);
      toast({
        title: res.stats.failed > 0 ? 'Daily summary sweep finished with failures' : 'Daily summary sweep completed',
        description: res.message,
        variant: res.stats.failed > 0 && res.stats.totalSent === 0 ? 'destructive' : 'default',
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Daily summary dispatch failed',
        description: errorMessage(e, 'Failed to dispatch daily summary emails.'),
        variant: 'destructive',
      });
    },
  });

  const status = statusQuery.data;
  const failedCount = status?.counts.failed ?? 0;
  const sentCount = status?.counts.sent ?? 0;
  const claimedCount = status?.counts.claimed ?? 0;
  const cannotRun =
    dispatchMutation.isPending ||
    statusQuery.isLoading ||
    !summaryDate ||
    (status ? !status.ready : false) ||
    (mode === 'retry_failed_only' && status !== undefined && failedCount === 0);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (cannotRun) return;
    dispatchMutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
            <CalendarClock className="h-5 w-5" />
          </div>
          <DialogTitle className="text-[#172B4D]">Send / Retry Daily Summaries</DialogTitle>
          <DialogDescription>
            Run the end-of-day OPD &amp; token summary sweep for a chosen date, or retry only failed deliveries. Already-sent recipients are never duplicated.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="daily-summary-date">Summary Date (IST)</Label>
            <Input
              id="daily-summary-date"
              type="date"
              required
              max={todayIst}
              value={summaryDate}
              onChange={(e) => setSummaryDate(e.target.value)}
              className="h-10 rounded-xl"
              data-testid="input-daily-summary-date"
            />
          </div>

          {/* Dispatch Status for Selected Date */}
          <div className="rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#455E87]">
                Dispatch Status · {summaryDate}
              </span>
              <button
                type="button"
                onClick={() => statusQuery.refetch()}
                disabled={statusQuery.isFetching}
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#315CEB] hover:text-[#172C83] disabled:opacity-50"
                data-testid="button-refresh-daily-summary-status"
              >
                <RefreshCw className={cn('h-3 w-3', statusQuery.isFetching && 'animate-spin')} />
                Refresh
              </button>
            </div>

            {statusQuery.isLoading ? (
              <div className="grid grid-cols-3 gap-2">
                <Skeleton className="h-14 rounded-xl" />
                <Skeleton className="h-14 rounded-xl" />
                <Skeleton className="h-14 rounded-xl" />
              </div>
            ) : statusQuery.isError ? (
              <p className="text-xs text-rose-700">
                {errorMessage(statusQuery.error, 'Could not load dispatch status for this date.')}
              </p>
            ) : status ? (
              <>
                {!status.smtpEnabled && (
                  <div
                    className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                    data-testid="alert-daily-summary-smtp-disabled"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>SMTP is disabled or not configured. Enable SMTP in Communication Settings before dispatching.</span>
                  </div>
                )}
                {status.smtpEnabled && !status.anyTemplateActive && (
                  <div
                    className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
                    data-testid="alert-daily-summary-no-templates"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>All three daily summary email templates are currently paused. Activate at least one template first.</span>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2" data-testid="daily-summary-status-counts">
                  <div className="rounded-xl border border-emerald-200/80 bg-white px-3 py-2">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">Sent</div>
                    <div className="mt-0.5 text-lg font-bold text-emerald-700" data-testid="text-daily-summary-sent-count">
                      {sentCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-rose-200/80 bg-white px-3 py-2">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">Failed</div>
                    <div className="mt-0.5 text-lg font-bold text-rose-700" data-testid="text-daily-summary-failed-count">
                      {failedCount}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[#DCE6F7] bg-white px-3 py-2">
                    <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#64748B]">In Progress</div>
                    <div className="mt-0.5 text-lg font-bold text-[#172C83]" data-testid="text-daily-summary-claimed-count">
                      {claimedCount}
                    </div>
                  </div>
                </div>

                {status.failedDispatches.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-rose-800">
                      Failed deliveries ({failedCount})
                    </div>
                    <div className="max-h-36 space-y-1.5 overflow-y-auto rounded-xl border border-rose-200/80 bg-white p-2">
                      {status.failedDispatches.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-lg bg-rose-50/60 px-2.5 py-1.5 text-[11.5px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-semibold text-[#172B4D]">{item.recipientEmail}</span>
                            <span className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#5A6B89]">
                              {item.recipientType}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-rose-700" title={item.errorMessage}>
                            {item.errorMessage}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : null}
          </div>

          {/* Mode Selection */}
          <div className="space-y-2">
            <Label>Dispatch Action</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setMode('send_and_retry')}
                data-testid="button-mode-send-and-retry"
                className={cn(
                  'rounded-xl border p-3 text-left transition-all',
                  mode === 'send_and_retry'
                    ? 'border-[#315CEB] bg-[#F0F6FF] ring-1 ring-[#315CEB]/30'
                    : 'border-[#DCE6F7] bg-white hover:border-[#B6CCF4]',
                )}
              >
                <div className="text-[12.5px] font-bold text-[#172B4D]">Send unsent &amp; retry failed</div>
                <p className="mt-0.5 text-[11.5px] leading-snug text-[#5A6B89]">
                  Dispatches to any unsent recipient and retries failed rows. Already-sent emails are skipped.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setMode('retry_failed_only')}
                data-testid="button-mode-retry-failed-only"
                className={cn(
                  'rounded-xl border p-3 text-left transition-all',
                  mode === 'retry_failed_only'
                    ? 'border-[#315CEB] bg-[#F0F6FF] ring-1 ring-[#315CEB]/30'
                    : 'border-[#DCE6F7] bg-white hover:border-[#B6CCF4]',
                )}
              >
                <div className="text-[12.5px] font-bold text-[#172B4D]">Retry failed only</div>
                <p className="mt-0.5 text-[11.5px] leading-snug text-[#5A6B89]">
                  Re-attempts only the failed dispatches recorded for this date. Leaves unsent recipients alone.
                </p>
              </button>
            </div>
          </div>

          {lastResult && (
            <div
              className={cn(
                'rounded-xl border px-3.5 py-2.5 text-xs space-y-1',
                lastResult.stats.failed > 0
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-900',
              )}
              data-testid="panel-daily-summary-dispatch-result"
            >
              <div className="font-semibold">{lastResult.message}</div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] opacity-90">
                <span>Clinics: {lastResult.stats.clinicsSent}</span>
                <span>Branches: {lastResult.stats.branchesSent}</span>
                <span>Groups: {lastResult.stats.groupsSent}</span>
                <span>Doctors: {lastResult.stats.doctorsSent}</span>
                <span>Already sent: {lastResult.stats.skippedDuplicate}</span>
                <span>Failed: {lastResult.stats.failed}</span>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="rounded-xl"
            >
              Close
            </Button>
            <Button
              type="submit"
              disabled={cannotRun}
              className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
              data-testid="button-submit-daily-summary-dispatch"
            >
              <RefreshCw className={cn('mr-1.5 h-4 w-4', dispatchMutation.isPending && 'animate-spin')} />
              {dispatchMutation.isPending
                ? 'Dispatching…'
                : mode === 'retry_failed_only'
                  ? 'Retry Failed Summaries'
                  : 'Send / Retry Summaries'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmailTemplateEditorView({
  template,
  onBack,
  onOpenTest,
  onOpenDailySummaryDispatch,
}: {
  template: EmailTemplateItem;
  onBack: () => void;
  onOpenTest: (draft: { id: string; name: string; subject: string; body: string }) => void;
  onOpenDailySummaryDispatch: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canEditEmailTpl = can('email_templates', 'edit');
  const canStatusEmailTpl = can('email_templates', 'status');
  const [editorMode, setEditorMode] = useState<'textual' | 'html'>('textual');
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [form, setForm] = useState({
    name: template.name,
    description: template.description,
    subject: template.subject,
    htmlBody: template.body,
    textBody: htmlToPlainText(template.body),
    isActive: template.isActive,
  });
  const textTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const htmlTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectionRef = useRef<TextareaSelection | null>(null);
  const pendingSelectionRef = useRef<{ mode: 'textual' | 'html'; pos: number } | null>(null);

  useEffect(() => {
    selectionRef.current = null;
    pendingSelectionRef.current = null;
  }, [template.id, editorMode]);

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    if (!pending || pending.mode !== editorMode) return;
    const el = editorMode === 'textual' ? textTextareaRef.current : htmlTextareaRef.current;
    if (!el) return;
    pendingSelectionRef.current = null;
    el.focus();
    el.setSelectionRange(pending.pos, pending.pos);
    selectionRef.current = { start: pending.pos, end: pending.pos };
  }, [editorMode, form.textBody, form.htmlBody]);

  const syncSelection = (el: HTMLTextAreaElement) => {
    selectionRef.current = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    };
  };

  useEffect(() => {
    setForm({
      name: template.name,
      description: template.description,
      subject: template.subject,
      htmlBody: template.body,
      textBody: htmlToPlainText(template.body),
      isActive: template.isActive,
    });
  }, [template.id, template.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) => updateEmailTemplate(template.id, payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: 'Email template saved',
        description: res.message || 'Changes recorded in the Super Admin audit trail.',
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not save template',
        description: errorMessage(e, 'Failed to save email template.'),
        variant: 'destructive',
      });
    },
  });

  const handleTextChange = (nextText: string) => {
    setForm((prev) => ({
      ...prev,
      textBody: nextText,
      htmlBody: plainTextToBrandedHtml(nextText, prev.name || 'DigiQ Doctors'),
    }));
  };

  const handleHtmlChange = (nextHtml: string) => {
    setForm((prev) => ({ ...prev, htmlBody: nextHtml }));
  };

  const switchMode = (nextMode: 'textual' | 'html') => {
    if (nextMode === 'textual' && editorMode === 'html') {
      setForm((prev) => ({ ...prev, textBody: htmlToPlainText(prev.htmlBody) }));
    }
    setEditorMode(nextMode);
  };

  const insertVariable = (variable: string) => {
    const token = `{{${variable}}}`;
    const isTextual = editorMode === 'textual';
    const el = isTextual ? textTextareaRef.current : htmlTextareaRef.current;
    const currentValue = isTextual ? form.textBody : form.htmlBody;
    const activeSelection: TextareaSelection | null =
      el && document.activeElement === el
        ? {
            start: el.selectionStart ?? currentValue.length,
            end: el.selectionEnd ?? currentValue.length,
          }
        : selectionRef.current;
    const { nextValue, nextCursor } = insertTokenAtSelection(currentValue, token, activeSelection);
    selectionRef.current = { start: nextCursor, end: nextCursor };
    if (nextValue === currentValue) {
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        selectionRef.current = { start: nextCursor, end: nextCursor };
      }
      return;
    }
    pendingSelectionRef.current = { mode: editorMode, pos: nextCursor };
    if (isTextual) {
      handleTextChange(nextValue);
    } else {
      handleHtmlChange(nextValue);
    }
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    saveMutation.mutate({
      name: form.name,
      description: form.description,
      subject: form.subject,
      body: form.htmlBody,
      isActive: form.isActive,
    });
  };

  const role = inferTemplateAudience(template);
  const renderedSubject = renderTemplateWithSample(form.subject);
  const renderedHtml = renderTemplateWithSample(form.htmlBody);
  const safePreviewHtml = sanitizeEmailPreviewHtml(renderedHtml);
  const unrecognizedSubjectPlaceholders = useMemo(
    () => findUnrecognizedPlaceholders(form.subject, template.variables),
    [form.subject, template.variables],
  );
  const unrecognizedBodyPlaceholders = useMemo(
    () => findUnrecognizedPlaceholders(form.htmlBody, template.variables),
    [form.htmlBody, template.variables],
  );
  const unrecognizedPlaceholders = useMemo(
    () => findUnrecognizedPlaceholders([form.subject, form.htmlBody], template.variables),
    [form.subject, form.htmlBody, template.variables],
  );
  const unrecognizedLocationLabel =
    unrecognizedSubjectPlaceholders.length > 0 && unrecognizedBodyPlaceholders.length > 0
      ? 'email subject and body'
      : unrecognizedSubjectPlaceholders.length > 0
        ? 'email subject'
        : 'email body';

  return (
    <div>
      <PageHeader
        eyebrow="Communications · Email Templates"
        title={form.name || template.name}
        description={`Template key: ${template.templateKey} · Audience: ${role.charAt(0).toUpperCase() + role.slice(1)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              className="rounded-xl"
              data-testid="button-back-email-templates"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              All Templates
            </Button>
            {canEditEmailTpl && DAILY_SUMMARY_TEMPLATE_KEYS.has(template.templateKey) && (
              <Button
                type="button"
                variant="outline"
                onClick={onOpenDailySummaryDispatch}
                className="rounded-xl border-[#C8DDF8] bg-white text-[#172C83] hover:bg-[#EAF3FF]"
                data-testid="button-open-daily-summary-dispatch-editor"
              >
                <CalendarClock className="mr-1.5 h-4 w-4" />
                Send / Retry Daily Summaries
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                onOpenTest({
                  id: template.id,
                  name: form.name || template.name,
                  subject: form.subject,
                  body: form.htmlBody,
                })
              }
              className="rounded-xl border-[#C8DDF8] bg-white text-[#172C83] hover:bg-[#EAF3FF]"
              data-testid="button-open-test-email"
            >
              <Send className="mr-1.5 h-4 w-4" />
              Test Email
            </Button>
          </div>
        }
      />

      <div className="grid items-start gap-5 xl:grid-cols-12">
        {/* LEFT: Editor (Textual + HTML) */}
        <div className="xl:col-span-6">
          <Panel
            title="Edit Email Template"
            subtitle={template.updatedAt ? `Last updated ${fmtDateTime(template.updatedAt)}` : undefined}
            actions={
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                  <button
                    type="button"
                    onClick={() => switchMode('textual')}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all',
                      editorMode === 'textual' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#5A6B89] hover:text-[#172B4D]',
                    )}
                    data-testid="tab-email-mode-textual"
                  >
                    <Type className="h-3.5 w-3.5" />
                    Textual
                  </button>
                  <button
                    type="button"
                    onClick={() => switchMode('html')}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all',
                      editorMode === 'html' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#5A6B89] hover:text-[#172B4D]',
                    )}
                    data-testid="tab-email-mode-html"
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    HTML
                  </button>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold text-[#172B4D]">
                  <span className="hidden sm:inline">{!template.eventAvailable ? 'Future event' : form.isActive ? 'Active' : 'Inactive'}</span>
                  <Switch
                    checked={form.isActive}
                    disabled={!(canEditEmailTpl || canStatusEmailTpl) || (!template.eventAvailable && !form.isActive)}
                    onCheckedChange={(v) => setForm((p) => ({ ...p, isActive: v }))}
                    data-testid="switch-email-template-active"
                  />
                </label>
              </div>
            }
            bodyClass="p-5"
          >
            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="email-tpl-name">Template Name</Label>
                  <Input
                    id="email-tpl-name"
                    required
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                    className="h-10 rounded-xl"
                    data-testid="input-email-tpl-name"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email-tpl-subject">Email Subject</Label>
                  <Input
                    id="email-tpl-subject"
                    required
                    value={form.subject}
                    onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))}
                    placeholder="Verify your DigiQ Clinic Registration — OTP {{otp}}"
                    className="h-10 rounded-xl"
                    data-testid="input-email-tpl-subject"
                  />
                </div>
              </div>

              {template.variables.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3 py-2">
                  <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#455E87]">
                    <Sparkles className="h-3.5 w-3.5 text-[#315CEB]" />
                    Insert variable:
                  </span>
                  {template.variables.map((v) => (
                    <button
                      key={v}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertVariable(v)}
                      title={`Insert {{${v}}} at cursor`}
                      data-testid={`chip-email-var-${v}`}
                      className="rounded-lg border border-[#C8DDF8] bg-white px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#172C83] transition-colors hover:bg-[#EAF3FF]"
                    >
                      {`{{${v}}}`}
                    </button>
                  ))}
                </div>
              )}

              {editorMode === 'textual' ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <Label htmlFor="email-tpl-text">Email Message (Textual)</Label>
                    <span className="text-[11px] text-[#718096]">
                      Put <code className="font-mono text-[#172C83]">{'{{otp}}'}</code> on its own line for the highlight box
                    </span>
                  </div>
                  <Textarea
                    ref={textTextareaRef}
                    id="email-tpl-text"
                    rows={14}
                    value={form.textBody}
                    onFocus={(e) => syncSelection(e.currentTarget)}
                    onClick={(e) => syncSelection(e.currentTarget)}
                    onKeyUp={(e) => syncSelection(e.currentTarget)}
                    onSelect={(e) => syncSelection(e.currentTarget)}
                    onChange={(e) => {
                      syncSelection(e.currentTarget);
                      handleTextChange(e.target.value);
                    }}
                    placeholder="Write your email copy in plain text…"
                    className="rounded-xl text-[13.5px] leading-relaxed"
                    data-testid="textarea-email-tpl-text"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="email-tpl-body">HTML Email Source</Label>
                  <Textarea
                    ref={htmlTextareaRef}
                    id="email-tpl-body"
                    rows={16}
                    value={form.htmlBody}
                    onFocus={(e) => syncSelection(e.currentTarget)}
                    onClick={(e) => syncSelection(e.currentTarget)}
                    onKeyUp={(e) => syncSelection(e.currentTarget)}
                    onSelect={(e) => syncSelection(e.currentTarget)}
                    onChange={(e) => {
                      syncSelection(e.currentTarget);
                      handleHtmlChange(e.target.value);
                    }}
                    className="rounded-xl font-mono text-[12px] leading-relaxed"
                    data-testid="textarea-email-tpl-body"
                  />
                </div>
              )}

              {unrecognizedPlaceholders.length > 0 && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12.5px] text-amber-900"
                  data-testid="alert-email-unrecognized-placeholders"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="space-y-1.5">
                    <div className="font-semibold">
                      Unrecognized variable placeholder{unrecognizedPlaceholders.length === 1 ? '' : 's'} in {unrecognizedLocationLabel}:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {unrecognizedPlaceholders.map((key) => (
                        <code
                          key={key}
                          className="rounded-md border border-amber-300 bg-white/80 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-amber-950"
                        >
                          {`{{${key}}}`}
                        </code>
                      ))}
                    </div>
                    <p className="text-[11.5px] text-amber-800">
                      {template.variables.length > 0
                        ? 'These placeholders will appear as raw text when emails are sent. Use one of the supported variable chips above instead.'
                        : 'This template does not support dynamic variables, so these placeholders will appear as raw text.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                  <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                  Logged to audit trail on save.
                </span>
                <div className="flex items-center gap-2">
                  {canEditEmailTpl && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        onOpenTest({
                          id: template.id,
                          name: form.name || template.name,
                          subject: form.subject,
                          body: form.htmlBody,
                        })
                      }
                      className="rounded-xl"
                      data-testid="button-test-email-inline"
                    >
                      <Send className="mr-1.5 h-4 w-4" />
                      Send Test
                    </Button>
                  )}
                  {(canEditEmailTpl || canStatusEmailTpl) && (
                    <Button
                      type="submit"
                      disabled={saveMutation.isPending}
                      className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                      data-testid="button-save-email-template"
                    >
                      <Save className="mr-1.5 h-4 w-4" />
                      {saveMutation.isPending ? 'Saving…' : 'Save Template'}
                    </Button>
                  )}
                </div>
              </div>
            </form>
          </Panel>
        </div>

        {/* RIGHT: Live Preview */}
        <div className="xl:col-span-6">
          <Panel
            title="Live Email Preview"
            subtitle="Rendered with realistic sample values"
            actions={
              <div className="inline-flex rounded-lg border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                <button
                  type="button"
                  onClick={() => setPreviewViewport('desktop')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                    previewViewport === 'desktop' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B]',
                  )}
                  data-testid="button-preview-desktop"
                >
                  <Monitor className="h-3.5 w-3.5" /> Desktop
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewViewport('mobile')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                    previewViewport === 'mobile' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B]',
                  )}
                  data-testid="button-preview-mobile"
                >
                  <Smartphone className="h-3.5 w-3.5" /> Mobile
                </button>
              </div>
            }
            bodyClass="p-4 space-y-3"
          >
            <div className="rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] px-3.5 py-2.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#718096]">Subject</div>
              <div className="truncate text-[13.5px] font-semibold text-[#172B4D]" data-testid="text-preview-subject">
                {renderedSubject || <span className="italic text-[#94A3B8]">No subject</span>}
              </div>
            </div>
            <div className="flex justify-center rounded-xl border border-[#E2EAF6] bg-[#EEF3FB] p-3">
              <div
                data-testid="email-live-preview-canvas"
                className={cn(
                  'min-h-[520px] max-h-[600px] overflow-auto rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] shadow-sm transition-all',
                  previewViewport === 'mobile' ? 'w-full max-w-[375px]' : 'w-full',
                )}
                dangerouslySetInnerHTML={{
                  __html:
                    safePreviewHtml ||
                    '<div style="padding:40px;text-align:center;color:#94A3B8;font-size:13px;">Email preview will appear here…</div>',
                }}
              />
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

export default function EmailTemplatesPage() {
  const qc = useQueryClient();
  const [, setLocation] = useLocation();
  const [matchedEdit, params] = useRoute('/email-templates/:id');
  const editingId = matchedEdit ? params?.id : null;

  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canEditEmailTpl = can('email_templates', 'edit');
  const canToggleStatus = can('email_templates', 'status') || canEditEmailTpl;
  const [audienceFilter, setAudienceFilter] = useState<AudienceFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'list'>('cards');
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [testDraft, setTestDraft] = useState<{ id: string; name: string; subject: string; body: string } | null>(null);
  const [testEmail, setTestEmail] = useState('');
  const [dailySummaryDialogOpen, setDailySummaryDialogOpen] = useState(false);

  const { data: templates = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchEmailTemplates,
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      toggleTemplateStatusRequest(id, isActive),
    onMutate: ({ id }) => {
      setTogglingId(id);
    },
    onSuccess: (res) => {
      if (res.template) {
        qc.setQueryData<EmailTemplateItem[]>(QUERY_KEY, (prev) =>
          (prev || []).map((item) => (item.id === res.template!.id ? res.template! : item)),
        );
      } else {
        qc.invalidateQueries({ queryKey: QUERY_KEY });
      }
      toast({
        title: res.template?.isActive ? 'Email template activated' : 'Email template deactivated',
        description: res.message || 'Event delivery status updated.',
      });
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not update status',
        description: errorMessage(e, 'Failed to update email template status.'),
        variant: 'destructive',
      });
    },
    onSettled: () => {
      setTogglingId(null);
    },
  });

  const testMutation = useMutation({
    mutationFn: ({ id, toEmail, subject, body }: { id: string; toEmail: string; subject: string; body: string }) =>
      sendTestEmailRequest(id, { toEmail, subject, body }),
    onSuccess: (res) => {
      toast({
        title: 'Test email sent',
        description: res.message || `Delivered to ${testEmail}.`,
      });
      setTestDraft(null);
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Test email failed',
        description: errorMessage(e, 'Failed to send test email.'),
        variant: 'destructive',
      });
    },
  });

  const handleSendTest = (e: FormEvent) => {
    e.preventDefault();
    if (!testDraft || !testEmail.trim()) return;
    testMutation.mutate({
      id: testDraft.id,
      toEmail: testEmail.trim(),
      subject: testDraft.subject,
      body: testDraft.body,
    });
  };

  const counts = useMemo(() => {
    const c = { all: templates.length, clinic: 0, doctor: 0, patient: 0, admin: 0 };
    for (const t of templates) {
      c[inferTemplateAudience(t)] += 1;
    }
    return c;
  }, [templates]);

  const statusCounts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (const t of templates) {
      if (t.isActive) active += 1;
      else inactive += 1;
    }
    return { all: templates.length, active, inactive };
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (audienceFilter !== 'all' && inferTemplateAudience(t) !== audienceFilter) return false;
      if (statusFilter === 'active' && !t.isActive) return false;
      if (statusFilter === 'inactive' && t.isActive) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.templateKey.toLowerCase().includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [templates, audienceFilter, statusFilter, search]);

  const editingTemplate = editingId ? templates.find((t) => t.id === editingId) ?? null : null;

  return (
    <>
      {editingId ? (
        isLoading ? (
          <Panel bodyClass="p-6 space-y-4">
            <Skeleton className="h-10 w-64 rounded-xl" />
            <div className="grid gap-4 lg:grid-cols-2">
              <Skeleton className="h-[460px] w-full rounded-xl" />
              <Skeleton className="h-[460px] w-full rounded-xl" />
            </div>
          </Panel>
        ) : isError ? (
          <Panel>
            <ErrorState
              message={errorMessage(error, 'Failed to load email templates.')}
              onRetry={() => refetch()}
            />
          </Panel>
        ) : editingTemplate ? (
          <EmailTemplateEditorView
            template={editingTemplate}
            onBack={() => setLocation('/email-templates')}
            onOpenTest={(draft) => setTestDraft(draft)}
            onOpenDailySummaryDispatch={() => setDailySummaryDialogOpen(true)}
          />
        ) : (
          <Panel>
            <EmptyState
              title="Email template not found"
              description="The requested email template could not be found."
            />
            <div className="flex justify-center pb-6">
              <Button variant="outline" onClick={() => setLocation('/email-templates')} className="rounded-xl">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Back to Email Templates
              </Button>
            </div>
          </Panel>
        )
      ) : (
        <div>
          <PageHeader
            eyebrow="Communications"
            title="Email Templates"
            description="Browse transactional email templates by audience (Clinic, Doctor, Patient, or Admin), toggle event delivery on or off, and edit side by side."
            actions={
              canEditEmailTpl ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDailySummaryDialogOpen(true)}
                  className="rounded-xl border-[#C8DDF8] bg-white text-[#172C83] hover:bg-[#EAF3FF]"
                  data-testid="button-open-daily-summary-dispatch"
                >
                  <CalendarClock className="mr-1.5 h-4 w-4" />
                  Send / Retry Daily Summaries
                </Button>
              ) : undefined
            }
          />

          {/* Filter & View Bar */}
          <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-[#E2EAF6] bg-white/85 p-3.5 shadow-[0_8px_24px_-16px_rgba(16,35,93,0.14)] backdrop-blur-sm xl:flex-row xl:items-center xl:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', label: 'All', count: counts.all },
                  { key: 'clinic', label: 'Clinic', count: counts.clinic },
                  { key: 'doctor', label: 'Doctor', count: counts.doctor },
                  { key: 'patient', label: 'Patient', count: counts.patient },
                  { key: 'admin', label: 'Admin', count: counts.admin },
                ] as { key: AudienceFilter; label: string; count: number }[]
              ).map((tab) => {
                const active = audienceFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setAudienceFilter(tab.key)}
                    data-testid={`filter-email-audience-${tab.key}`}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[12.5px] font-semibold transition-all',
                      active
                        ? 'bg-[#172C83] text-white shadow-sm'
                        : 'bg-[#F4F7FC] text-[#455E87] hover:bg-[#EAF3FF] hover:text-[#172C83]',
                    )}
                  >
                    {tab.key !== 'all' && <AudienceIcon role={tab.key} className="h-3.5 w-3.5" />}
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.2 font-mono text-[10.5px]',
                        active ? 'bg-white/20 text-white' : 'bg-white text-[#5A6B89]',
                      )}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                {(
                  [
                    { key: 'all', label: `All (${statusCounts.all})` },
                    { key: 'active', label: `Active (${statusCounts.active})` },
                    { key: 'inactive', label: `Inactive (${statusCounts.inactive})` },
                  ] as { key: StatusFilter; label: string }[]
                ).map((st) => (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => setStatusFilter(st.key)}
                    data-testid={`filter-email-status-${st.key}`}
                    className={cn(
                      'rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all',
                      statusFilter === st.key ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B] hover:text-[#172B4D]',
                    )}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              <div className="relative min-w-[200px] flex-1 sm:w-56 sm:flex-none">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search templates or subjects…"
                  className="h-9 rounded-xl pl-9 text-[13px]"
                  data-testid="input-search-email-templates"
                />
              </div>

              <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  aria-label="Cards view"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all',
                    viewMode === 'cards' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B]',
                  )}
                  data-testid="button-view-email-cards"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  Cards
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label="List view"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all',
                    viewMode === 'list' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B]',
                  )}
                  data-testid="button-view-email-list"
                >
                  <List className="h-3.5 w-3.5" />
                  List
                </button>
              </div>
            </div>
          </div>

          {isLoading ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Skeleton className="h-60 w-full rounded-2xl" />
              <Skeleton className="h-60 w-full rounded-2xl" />
            </div>
          ) : isError ? (
            <Panel>
              <ErrorState
                message={errorMessage(error, 'Failed to load email templates.')}
                onRetry={() => refetch()}
              />
            </Panel>
          ) : filteredTemplates.length === 0 ? (
            <Panel>
              <EmptyState
                title="No email templates match"
                description="Try adjusting your audience, status, or search filters."
              />
            </Panel>
          ) : viewMode === 'cards' ? (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="grid-email-template-cards">
              {filteredTemplates.map((t) => {
                const role = inferTemplateAudience(t);
                const isCardToggling = togglingId === t.id;
                return (
                  <div
                    key={t.id}
                    className="glass-card rise group flex flex-col justify-between overflow-hidden rounded-2xl border border-[#E2EAF6] bg-white p-5 transition-all duration-200 hover:-translate-y-0.5 hover:border-[#315CEB]/35 hover:shadow-[0_14px_32px_-16px_rgba(23,44,131,0.28)]"
                    data-testid={`card-email-tpl-${t.templateKey}`}
                  >
                    <div>
                      <div className="mb-3 flex items-start justify-between gap-2">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#315CEB]">
                          <Mail className="h-5 w-5" />
                        </span>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <StatusPill tone={audiencePillTone(role)} dot={false}>
                            <AudienceIcon role={role} />
                            {role}
                          </StatusPill>
                          <StatusPill tone={t.isActive ? 'success' : 'expired'}>
                            {t.isActive ? 'Active' : 'Inactive'}
                          </StatusPill>
                        </div>
                      </div>

                      <h3 className="text-[15.5px] font-bold text-[#172B4D]">{t.name}</h3>
                      <div className="mt-0.5 font-mono text-[11px] text-[#718096]">{t.templateKey}</div>

                      {t.description && (
                        <p className="mt-2 line-clamp-2 text-[12.5px] leading-relaxed text-[#5A6B89]">
                          {t.description}
                        </p>
                      )}
                      {!t.eventAvailable && <p className="mt-2 text-xs text-amber-700">{t.eventUnavailableReason} Edit, preview, and test are available.</p>}

                      <div className="mt-3 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3 py-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[#718096]">Subject</div>
                        <div className="mt-0.5 truncate text-[12.5px] font-medium text-[#172B4D]">{t.subject}</div>
                      </div>

                      {t.variables.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1">
                          {t.variables.slice(0, 4).map((v) => (
                            <span
                              key={v}
                              className="rounded-md bg-[#F0F6FF] px-1.5 py-0.5 font-mono text-[10.5px] text-[#315CEB]"
                            >
                              {`{{${v}}}`}
                            </span>
                          ))}
                          {t.variables.length > 4 && (
                            <span className="rounded-md bg-[#F4F7FC] px-1.5 py-0.5 text-[10.5px] text-[#718096]">
                              +{t.variables.length - 4}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 space-y-3 border-t border-[#EEF2FA] pt-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[#718096]">
                          {t.updatedAt ? `Updated ${fmtDateTime(t.updatedAt)}` : 'Default template'}
                        </span>
                        <label
                          className={cn(
                            'inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                            !t.eventAvailable ? t.eventUnavailableReason || 'Future event'
                              : t.isActive
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                              : 'border-[#E2EAF6] bg-[#F8FAFE] text-[#64748B]',
                            canToggleStatus ? 'cursor-pointer' : 'cursor-not-allowed opacity-70',
                          )}
                          title={
                            t.isActive
                              ? 'Active — Email will send when this event occurs'
                              : 'Inactive — Email delivery is paused for this event'
                          }
                        >
                          <span>{!t.eventAvailable ? 'Future event' : t.isActive ? 'Fires on event' : 'Paused'}</span>
                          <Switch
                            checked={t.isActive}
                            disabled={!canToggleStatus || isCardToggling || (!t.eventAvailable && !t.isActive)}
                            onCheckedChange={(checked) =>
                              toggleStatusMutation.mutate({ id: t.id, isActive: checked })
                            }
                            data-testid={`toggle-email-active-${t.templateKey}`}
                          />
                        </label>
                      </div>

                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setTestDraft({
                              id: t.id,
                              name: t.name,
                              subject: t.subject,
                              body: t.body,
                            })
                          }
                          className="h-8 rounded-lg px-2.5 text-xs"
                          data-testid={`button-test-email-${t.templateKey}`}
                        >
                          <Send className="mr-1 h-3.5 w-3.5" />
                          Test
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setLocation(`/email-templates/${t.id}`)}
                          className="h-8 rounded-lg bg-[#172C83] px-3 text-xs hover:bg-[#10235D]"
                          data-testid={`button-edit-email-${t.templateKey}`}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          Edit & Preview
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid gap-3" data-testid="list-email-templates">
              {filteredTemplates.map((t) => {
                const role = inferTemplateAudience(t);
                const isRowToggling = togglingId === t.id;
                return (
                  <Panel key={t.id} bodyClass="p-4">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#EAF3FF] text-[#315CEB]">
                          <Mail className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-[14.5px] font-bold text-[#172B4D]">{t.name}</h3>
                            <StatusPill tone={audiencePillTone(role)} dot={false}>
                              <AudienceIcon role={role} />
                              {role}
                            </StatusPill>
                            <StatusPill tone={t.isActive ? 'success' : 'expired'}>
                              {t.isActive ? 'Active' : 'Inactive'}
                            </StatusPill>
                            <span className="rounded-md bg-[#F4F7FC] px-2 py-0.5 font-mono text-[11px] text-[#5A6B89]">
                              {t.templateKey}
                            </span>
                          </div>
                          <div className="mt-1 truncate text-[12.5px] text-[#5A6B89]">
                            <strong className="font-semibold text-[#172B4D]">Subject:</strong> {t.subject}
                          </div>
                          {!t.eventAvailable && <p className="mt-1 text-xs text-amber-700">{t.eventUnavailableReason} Edit, preview, and test are available.</p>}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <label
                          className={cn(
                            'inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                            t.isActive
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                              : 'border-[#E2EAF6] bg-[#F8FAFE] text-[#64748B]',
                            canToggleStatus ? 'cursor-pointer' : 'cursor-not-allowed opacity-70',
                          )}
                        >
                          <span>{!t.eventAvailable ? 'Future event' : t.isActive ? 'Fires on event' : 'Paused'}</span>
                          <Switch
                            checked={t.isActive}
                            disabled={!canToggleStatus || isRowToggling || (!t.eventAvailable && !t.isActive)}
                            onCheckedChange={(checked) =>
                              toggleStatusMutation.mutate({ id: t.id, isActive: checked })
                            }
                            data-testid={`toggle-email-active-${t.templateKey}`}
                          />
                        </label>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setTestDraft({ id: t.id, name: t.name, subject: t.subject, body: t.body })
                          }
                          className="h-8 rounded-lg text-xs"
                        >
                          <Send className="mr-1 h-3.5 w-3.5" />
                          Test
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setLocation(`/email-templates/${t.id}`)}
                          className="h-8 rounded-lg bg-[#172C83] text-xs hover:bg-[#10235D]"
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          Edit & Preview
                        </Button>
                      </div>
                    </div>
                  </Panel>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Send / Retry Daily Summaries Dialog */}
      <DailySummaryDispatchDialog
        open={dailySummaryDialogOpen}
        onOpenChange={setDailySummaryDialogOpen}
      />

      {/* Send Test Email Dialog */}
      <Dialog open={Boolean(testDraft)} onOpenChange={(o) => !o && setTestDraft(null)}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
              <Send className="h-5 w-5" />
            </div>
            <DialogTitle className="text-[#172B4D]">Send Test Email</DialogTitle>
            <DialogDescription>
              Sends {testDraft?.name || 'this template'} with realistic sample data using your configured SMTP settings.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSendTest} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="test-email-to">Recipient Email Address</Label>
              <Input
                id="test-email-to"
                type="email"
                required
                value={testEmail}
                onChange={(e) => setTestEmail(e.target.value)}
                placeholder="you@example.com"
                className="h-11 rounded-xl"
                data-testid="input-test-email-to"
              />
            </div>
            <div className="flex items-start gap-2 rounded-xl bg-[#F4F7FC] px-3 py-2.5 text-[12px] text-[#5A6B89]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#12BFD0]" />
              <span>Uses your saved SMTP relay from Communication Settings and records the attempt in Communication Logs.</span>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setTestDraft(null)} className="rounded-xl">
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={testMutation.isPending}
                className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                data-testid="button-submit-test-email"
              >
                <Send className="mr-1.5 h-4 w-4" />
                {testMutation.isPending ? 'Sending…' : 'Send Test Email'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
