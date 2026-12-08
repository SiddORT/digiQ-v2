import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Mail, Save, Monitor, Smartphone, ShieldCheck, Code2, Sparkles, Type, Send, CheckCircle2,
} from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { fmtDateTime } from '@/lib/auth';
import { cn } from '@/lib/utils';

export interface EmailTemplateItem {
  id: string;
  channel: 'email' | 'sms';
  templateKey: string;
  name: string;
  description: string;
  subject: string;
  body: string;
  dltTemplateId: string;
  variables: string[];
  isActive: boolean;
  updatedAt: string | null;
}

const API_BASE = `${import.meta.env.BASE_URL}api/communication-templates`;
const QUERY_KEY = ['communication-templates', 'email'] as const;

const SAMPLE_VALUES: Record<string, string> = {
  clinic_name: 'Apex Care Clinic',
  clinic_slug: 'apex-care-clinic',
  login_url: 'https://app.digi-q.in/clinic-login',
  otp: '482916',
  expiry_minutes: '10',
};

function renderWithSample(text: string): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => SAMPLE_VALUES[key] ?? `{{${key}}}`);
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
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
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
              <div style="margin-top:4px;font-size:11px;font-weight:600;letter-spacing:0.16em;text-transform:uppercase;color:#9DEAF2;">Clinic Onboarding Verification</div>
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

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function fetchEmailTemplates(): Promise<EmailTemplateItem[]> {
  const res = await fetch(`${API_BASE}?channel=email`, { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to load email templates.');
  }
  const data = await res.json();
  return data.items || [];
}

async function updateEmailTemplate(id: string, payload: Record<string, unknown>) {
  const csrf = readCsrfCookie();
  const res = await fetch(`${API_BASE}/${id}`, {
    method: 'PUT',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || 'Failed to save email template.');
  }
  return body;
}

async function sendTestEmailRequest(id: string, payload: { toEmail: string; subject: string; body: string }) {
  const csrf = readCsrfCookie();
  const res = await fetch(`${API_BASE}/${id}/test-email`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || 'Failed to send test email.');
  }
  return body;
}

export default function EmailTemplatesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: templates = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchEmailTemplates,
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<'textual' | 'html'>('textual');
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testEmail, setTestEmail] = useState('');

  const [form, setForm] = useState({
    name: '',
    description: '',
    subject: '',
    htmlBody: '',
    textBody: '',
    isActive: true,
  });

  const activeTemplate = templates.find((t) => t.id === selectedId) || templates[0] || null;

  useEffect(() => {
    if (!activeTemplate) return;
    if (selectedId !== activeTemplate.id) {
      setSelectedId(activeTemplate.id);
    }
    setForm({
      name: activeTemplate.name,
      description: activeTemplate.description,
      subject: activeTemplate.subject,
      htmlBody: activeTemplate.body,
      textBody: htmlToPlainText(activeTemplate.body),
      isActive: activeTemplate.isActive,
    });
  }, [activeTemplate?.id, activeTemplate?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      updateEmailTemplate(id, payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: 'Email template saved',
        description: res.message || 'Changes recorded in the Super Admin audit trail.',
      });
    },
    onError: (e: Error) => {
      toast({ title: 'Could not save template', description: e.message, variant: 'destructive' });
    },
  });

  const testMutation = useMutation({
    mutationFn: ({ id, toEmail }: { id: string; toEmail: string }) =>
      sendTestEmailRequest(id, {
        toEmail,
        subject: form.subject,
        body: form.htmlBody,
      }),
    onSuccess: (res) => {
      toast({
        title: 'Test email sent',
        description: res.message || `Delivered to ${testEmail}.`,
      });
      setTestModalOpen(false);
    },
    onError: (e: Error) => {
      toast({ title: 'Test email failed', description: e.message, variant: 'destructive' });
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
    setForm((prev) => ({
      ...prev,
      htmlBody: nextHtml,
    }));
  };

  const switchMode = (nextMode: 'textual' | 'html') => {
    if (nextMode === 'textual' && editorMode === 'html') {
      setForm((prev) => ({
        ...prev,
        textBody: htmlToPlainText(prev.htmlBody),
      }));
    }
    setEditorMode(nextMode);
  };

  const insertVariable = (variable: string) => {
    const token = `{{${variable}}}`;
    if (editorMode === 'textual') {
      const nextText = form.textBody ? `${form.textBody} ${token}` : token;
      handleTextChange(nextText);
    } else {
      handleHtmlChange(form.htmlBody + token);
    }
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (!activeTemplate) return;
    saveMutation.mutate({
      id: activeTemplate.id,
      payload: {
        name: form.name,
        description: form.description,
        subject: form.subject,
        body: form.htmlBody,
        isActive: form.isActive,
      },
    });
  };

  const handleSendTest = (e: FormEvent) => {
    e.preventDefault();
    if (!activeTemplate || !testEmail.trim()) return;
    testMutation.mutate({ id: activeTemplate.id, toEmail: testEmail.trim() });
  };

  const renderedSubject = renderWithSample(form.subject);
  const renderedHtml = renderWithSample(form.htmlBody);
  const safePreviewHtml = sanitizeEmailPreviewHtml(renderedHtml);

  return (
    <div>
      <PageHeader
        eyebrow="Communications"
        title="Email Templates"
        description="Edit email copy in Textual or HTML mode with real-time preview side by side, and send live test emails via your configured SMTP relay."
        actions={
          activeTemplate ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setTestModalOpen(true)}
              className="rounded-xl border-[#C8DDF8] bg-white text-[#172C83] hover:bg-[#EAF3FF]"
              data-testid="button-open-test-email"
            >
              <Send className="mr-1.5 h-4 w-4" />
              Test Email
            </Button>
          ) : undefined
        }
      />

      {isLoading ? (
        <Panel bodyClass="p-6 space-y-4">
          <Skeleton className="h-12 w-full rounded-xl" />
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-[460px] w-full rounded-xl" />
            <Skeleton className="h-[460px] w-full rounded-xl" />
          </div>
        </Panel>
      ) : isError ? (
        <Panel>
          <ErrorState message={(error as Error)?.message || 'Failed to load email templates.'} onRetry={() => refetch()} />
        </Panel>
      ) : (
        <>
          {/* Template selector pills */}
          {templates.length > 0 && (
            <div className="mb-5 flex flex-wrap items-center gap-2.5">
              {templates.map((t) => {
                const selected = activeTemplate?.id === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedId(t.id)}
                    data-testid={`select-email-tpl-${t.templateKey}`}
                    className={cn(
                      'flex items-center gap-2.5 rounded-2xl border px-4 py-2.5 text-left transition-all',
                      selected
                        ? 'border-[#315CEB]/40 bg-white shadow-[0_8px_22px_-12px_rgba(49,92,235,0.35)] ring-1 ring-[#315CEB]/20'
                        : 'border-[#E2EAF6] bg-white/75 hover:bg-white',
                    )}
                  >
                    <span
                      className={cn(
                        'grid h-8 w-8 place-items-center rounded-xl',
                        selected ? 'bg-[#EAF3FF] text-[#315CEB]' : 'bg-[#F4F7FC] text-[#718096]',
                      )}
                    >
                      <Mail className="h-4 w-4" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-bold text-[#172B4D]">{t.name}</span>
                        <StatusPill tone={t.isActive ? 'success' : 'expired'}>
                          {t.isActive ? 'Active' : 'Inactive'}
                        </StatusPill>
                      </div>
                      <div className="font-mono text-[11px] text-[#718096]">{t.templateKey}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {activeTemplate && (
            <div className="grid items-start gap-5 xl:grid-cols-12">
              {/* LEFT: Editor (Textual + HTML) */}
              <div className="xl:col-span-6">
                <Panel
                  title="Edit Email Template"
                  subtitle={activeTemplate.updatedAt ? `Last updated ${fmtDateTime(activeTemplate.updatedAt)}` : undefined}
                  actions={
                    <div className="flex items-center gap-3">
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
                        <span className="hidden sm:inline">{form.isActive ? 'Active' : 'Inactive'}</span>
                        <Switch
                          checked={form.isActive}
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

                    {activeTemplate.variables.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3 py-2">
                        <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#455E87]">
                          <Sparkles className="h-3.5 w-3.5 text-[#315CEB]" />
                          Insert variable:
                        </span>
                        {activeTemplate.variables.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => insertVariable(v)}
                            title={`Append {{${v}}}`}
                            className="rounded-lg border border-[#C8DDF8] bg-white px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#172C83] transition-colors hover:bg-[#EAF3FF]"
                          >
                            {`{{${v}}}`}
                          </button>
                        ))}
                      </div>
                    )}

                    {editorMode === 'textual' ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label htmlFor="email-tpl-text">Email Message (Textual)</Label>
                          <span className="text-[11px] text-[#718096]">
                            Put <code className="font-mono text-[#172C83]">{'{{otp}}'}</code> on its own line for the highlight box
                          </span>
                        </div>
                        <Textarea
                          id="email-tpl-text"
                          rows={14}
                          value={form.textBody}
                          onChange={(e) => handleTextChange(e.target.value)}
                          placeholder="Write your email copy in plain text…"
                          className="rounded-xl text-[13.5px] leading-relaxed"
                          data-testid="textarea-email-tpl-text"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <Label htmlFor="email-tpl-body">HTML Email Source</Label>
                        <Textarea
                          id="email-tpl-body"
                          rows={16}
                          value={form.htmlBody}
                          onChange={(e) => handleHtmlChange(e.target.value)}
                          className="rounded-xl font-mono text-[12px] leading-relaxed"
                          data-testid="textarea-email-tpl-body"
                        />
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                      <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                        <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                        Logged to audit trail on save.
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setTestModalOpen(true)}
                          className="rounded-xl"
                          data-testid="button-test-email-inline"
                        >
                          <Send className="mr-1.5 h-4 w-4" />
                          Send Test
                        </Button>
                        <Button
                          type="submit"
                          disabled={saveMutation.isPending}
                          className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                          data-testid="button-save-email-template"
                        >
                          <Save className="mr-1.5 h-4 w-4" />
                          {saveMutation.isPending ? 'Saving…' : 'Save Template'}
                        </Button>
                      </div>
                    </div>
                  </form>
                </Panel>
              </div>

              {/* RIGHT: Live Preview */}
              <div className="xl:col-span-6">
                <Panel
                  title="Live Email Preview"
                  subtitle="Sample values: Apex Care Clinic · OTP 482916 · 10 min"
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
                        previewViewport === 'mobile' ? 'w-[375px]' : 'w-full',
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
          )}
        </>
      )}

      {/* Send Test Email Dialog */}
      <Dialog open={testModalOpen} onOpenChange={setTestModalOpen}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
              <Send className="h-5 w-5" />
            </div>
            <DialogTitle className="text-[#172B4D]">Send Test Email</DialogTitle>
            <DialogDescription>
              Sends the current template draft with sample OTP data (482916) using your configured SMTP settings.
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
              <span>Uses your saved SMTP relay from Communication Settings.</span>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setTestModalOpen(false)} className="rounded-xl">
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
    </div>
  );
}
