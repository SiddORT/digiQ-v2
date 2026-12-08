import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Mail, Eye, Pencil, Save, Monitor, Smartphone, ShieldCheck, Code2, Sparkles, ArrowLeft,
} from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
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
  otp: '482916',
  expiry_minutes: '10',
};

function renderWithSample(text: string): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => SAMPLE_VALUES[key] ?? `{{${key}}}`);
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

export default function EmailTemplatesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: templates = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchEmailTemplates,
  });

  const [previewTemplate, setPreviewTemplate] = useState<EmailTemplateItem | null>(null);
  const [previewViewport, setPreviewViewport] = useState<'desktop' | 'mobile'>('desktop');

  const [editing, setEditing] = useState<EmailTemplateItem | null>(null);
  const [editTab, setEditTab] = useState<'editor' | 'preview'>('editor');
  const [form, setForm] = useState({
    name: '',
    description: '',
    subject: '',
    body: '',
    isActive: true,
  });

  const openEdit = (t: EmailTemplateItem) => {
    setEditing(t);
    setEditTab('editor');
    setForm({
      name: t.name,
      description: t.description,
      subject: t.subject,
      body: t.body,
      isActive: t.isActive,
    });
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      updateEmailTemplate(id, payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: 'Email template saved',
        description: res.message || 'Changes recorded in the Super Admin audit trail.',
      });
      if (res.template) {
        setEditing(res.template);
      }
    },
    onError: (e: Error) => {
      toast({ title: 'Could not save template', description: e.message, variant: 'destructive' });
    },
  });

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    saveMutation.mutate({
      id: editing.id,
      payload: {
        name: form.name,
        description: form.description,
        subject: form.subject,
        body: form.body,
        isActive: form.isActive,
      },
    });
  };

  const insertVariable = (variable: string) => {
    const token = `{{${variable}}}`;
    setForm((prev) => ({ ...prev, body: prev.body + token }));
  };

  if (editing) {
    const renderedSubject = renderWithSample(form.subject);
    const renderedHtml = renderWithSample(form.body);

    return (
      <div>
        <PageHeader
          eyebrow="Communications · Email Templates"
          title={`Edit — ${editing.name}`}
          description={`Template key: ${editing.templateKey}`}
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditing(null)}
              className="rounded-xl"
              data-testid="button-back-email-templates"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to templates
            </Button>
          }
        />

        <Panel
          title="Template Editor & Live Preview"
          subtitle={editing.updatedAt ? `Last updated ${fmtDateTime(editing.updatedAt)}` : undefined}
          actions={
            <div className="flex items-center gap-3">
              <div className="inline-flex rounded-xl border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                <button
                  type="button"
                  onClick={() => setEditTab('editor')}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                    editTab === 'editor' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#5A6B89] hover:text-[#172B4D]',
                  )}
                  data-testid="tab-email-edit-code"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  Edit HTML
                </button>
                <button
                  type="button"
                  onClick={() => setEditTab('preview')}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all',
                    editTab === 'preview' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#5A6B89] hover:text-[#172B4D]',
                  )}
                  data-testid="tab-email-edit-preview"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Live Preview
                </button>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-[#172B4D]">
                <span>{form.isActive ? 'Active' : 'Inactive'}</span>
                <Switch
                  checked={form.isActive}
                  onCheckedChange={(v) => setForm((p) => ({ ...p, isActive: v }))}
                  data-testid="switch-email-template-active"
                />
              </label>
            </div>
          }
          bodyClass="p-6"
        >
          <form onSubmit={handleSave} className="space-y-5">
            {editTab === 'editor' ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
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

                {editing.variables.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#DCE6F7] bg-[#F7FAFF] px-3.5 py-2.5">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#455E87]">
                      <Sparkles className="h-3.5 w-3.5 text-[#315CEB]" />
                      Variables:
                    </span>
                    {editing.variables.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => insertVariable(v)}
                        title={`Append {{${v}}} to HTML body`}
                        className="rounded-lg border border-[#C8DDF8] bg-white px-2 py-0.5 font-mono text-[12px] font-medium text-[#172C83] transition-colors hover:bg-[#EAF3FF]"
                      >
                        {`{{${v}}}`}
                      </button>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="email-tpl-body">HTML Email Body</Label>
                  <Textarea
                    id="email-tpl-body"
                    rows={16}
                    value={form.body}
                    onChange={(e) => setForm((p) => ({ ...p, body: e.target.value }))}
                    className="rounded-xl font-mono text-[12.5px] leading-relaxed"
                    data-testid="textarea-email-tpl-body"
                  />
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2EAF6] bg-[#F8FAFE] px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#718096]">Rendered Subject (Sample Data)</div>
                    <div className="truncate text-[14px] font-semibold text-[#172B4D]">{renderedSubject}</div>
                  </div>
                  <div className="inline-flex rounded-lg border border-[#DCE6F7] bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setPreviewViewport('desktop')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                        previewViewport === 'desktop' ? 'bg-[#EAF3FF] text-[#172C83]' : 'text-[#64748B]',
                      )}
                    >
                      <Monitor className="h-3.5 w-3.5" /> Desktop
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewViewport('mobile')}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                        previewViewport === 'mobile' ? 'bg-[#EAF3FF] text-[#172C83]' : 'text-[#64748B]',
                      )}
                    >
                      <Smartphone className="h-3.5 w-3.5" /> Mobile
                    </button>
                  </div>
                </div>
                <div className="flex justify-center rounded-2xl border border-[#E2EAF6] bg-[#EEF3FB] p-4">
                  <iframe
                    title="Email live preview"
                    sandbox=""
                    srcDoc={renderedHtml}
                    className={cn(
                      'h-[520px] rounded-xl border border-[#DCE6F7] bg-white shadow-sm transition-all',
                      previewViewport === 'mobile' ? 'w-[375px]' : 'w-full',
                    )}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
              <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                Saved to PostgreSQL and logged to the Super Admin audit trail.
              </span>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(null)} className="rounded-xl">
                  Cancel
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
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Communications"
        title="Email Templates"
        description="Manage transactional HTML email templates for clinic onboarding, verification OTPs, and operational alerts."
      />

      {isLoading ? (
        <Panel bodyClass="p-6 space-y-4">
          <Skeleton className="h-24 w-full rounded-xl" />
        </Panel>
      ) : isError ? (
        <Panel>
          <ErrorState message={(error as Error)?.message || 'Failed to load email templates.'} onRetry={() => refetch()} />
        </Panel>
      ) : (
        <div className="grid gap-4">
          {templates.map((t) => (
            <Panel key={t.id} bodyClass="p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-3.5">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
                    <Mail className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15px] font-bold text-[#172B4D]">{t.name}</h3>
                      <StatusPill tone={t.isActive ? 'success' : 'expired'}>
                        {t.isActive ? 'Active' : 'Inactive'}
                      </StatusPill>
                      <span className="rounded-md bg-[#F4F7FC] px-2 py-0.5 font-mono text-[11px] text-[#5A6B89]">
                        {t.templateKey}
                      </span>
                    </div>
                    {t.description && (
                      <p className="mt-1 text-[13px] text-[#64748B]">{t.description}</p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#5A6B89]">
                      <span>
                        <strong className="font-semibold text-[#172B4D]">Subject:</strong> {t.subject}
                      </span>
                      {t.updatedAt && (
                        <span>Updated {fmtDateTime(t.updatedAt)}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPreviewViewport('desktop');
                      setPreviewTemplate(t);
                    }}
                    className="rounded-xl"
                    data-testid={`button-preview-email-${t.templateKey}`}
                  >
                    <Eye className="mr-1.5 h-4 w-4" />
                    Preview
                  </Button>
                  <Button
                    type="button"
                    onClick={() => openEdit(t)}
                    className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                    data-testid={`button-edit-email-${t.templateKey}`}
                  >
                    <Pencil className="mr-1.5 h-4 w-4" />
                    Edit
                  </Button>
                </div>
              </div>
            </Panel>
          ))}
        </div>
      )}

      <Dialog open={Boolean(previewTemplate)} onOpenChange={(o) => !o && setPreviewTemplate(null)}>
        <DialogContent className="max-w-3xl rounded-2xl">
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <div>
                <DialogTitle className="text-[#172B4D]">{previewTemplate?.name} — Preview</DialogTitle>
                <DialogDescription className="mt-0.5">
                  Subject: {previewTemplate ? renderWithSample(previewTemplate.subject) : ''}
                </DialogDescription>
              </div>
              <div className="inline-flex rounded-lg border border-[#DCE6F7] bg-[#F4F7FC] p-0.5">
                <button
                  type="button"
                  onClick={() => setPreviewViewport('desktop')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium',
                    previewViewport === 'desktop' ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B]',
                  )}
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
                >
                  <Smartphone className="h-3.5 w-3.5" /> Mobile
                </button>
              </div>
            </div>
          </DialogHeader>
          <div className="flex justify-center rounded-xl border border-[#E2EAF6] bg-[#EEF3FB] p-3">
            <iframe
              title="Email preview modal"
              sandbox=""
              srcDoc={previewTemplate ? renderWithSample(previewTemplate.body) : ''}
              className={cn(
                'h-[480px] rounded-xl border border-[#DCE6F7] bg-white shadow-sm transition-all',
                previewViewport === 'mobile' ? 'w-[375px]' : 'w-full',
              )}
            />
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-[#718096]">
              Sample values: clinic_name = Apex Care Clinic, otp = 482916, expiry_minutes = 10
            </span>
            {previewTemplate && (
              <Button
                type="button"
                onClick={() => {
                  const t = previewTemplate;
                  setPreviewTemplate(null);
                  openEdit(t);
                }}
                className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
              >
                <Pencil className="mr-1.5 h-4 w-4" />
                Edit Template
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
