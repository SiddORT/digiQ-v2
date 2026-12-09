import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MessageSquareText, Eye, Pencil, Save, ShieldCheck, Sparkles, ArrowLeft, Hash, Smartphone, Send, CheckCircle2,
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
import {
  adminFetchJson,
  errorMessage,
  fmtDateTime,
  isUnauthorized,
  triggerUnauthorized,
} from '@/lib/auth';

import { useAdminPermission } from '@/components/app-shell';

export interface SmsTemplateItem {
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
const QUERY_KEY = ['communication-templates', 'sms'] as const;

const SAMPLE_VALUES: Record<string, string> = {
  clinic_name: 'Apex Care Clinic',
  otp: '482916',
  expiry_minutes: '10',
};

function renderWithSample(text: string): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => SAMPLE_VALUES[key] ?? `{{${key}}}`);
}

function smsSegments(text: string): { chars: number; segments: number } {
  const chars = text.length;
  if (chars === 0) return { chars: 0, segments: 0 };
  const segments = chars <= 160 ? 1 : Math.ceil(chars / 153);
  return { chars, segments };
}

async function fetchSmsTemplates(): Promise<SmsTemplateItem[]> {
  const data = await adminFetchJson<{ items?: SmsTemplateItem[] }>(
    `${API_BASE}?channel=sms`,
    {},
    'Failed to load SMS templates.',
  );
  return data.items || [];
}

async function updateSmsTemplate(
  id: string,
  payload: Record<string, unknown>,
): Promise<{ message?: string; template?: SmsTemplateItem }> {
  return adminFetchJson<{ message?: string; template?: SmsTemplateItem }>(
    `${API_BASE}/${id}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
    'Failed to save SMS template.',
  );
}

async function sendTestSmsRequest(
  id: string,
  payload: { toPhone: string; body: string; dltTemplateId: string },
): Promise<{ message?: string }> {
  return adminFetchJson<{ message?: string }>(
    `${API_BASE}/${id}/test-sms`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    'Failed to send test SMS.',
  );
}

function SmsPhonePreview({ body, dltTemplateId }: { body: string; dltTemplateId: string }) {
  const rendered = renderWithSample(body);
  const { chars, segments } = smsSegments(rendered);
  return (
    <div className="mx-auto w-full max-w-[340px] rounded-[28px] border-4 border-[#1B2B4B] bg-[#F4F7FC] p-3 shadow-lg">
      <div className="mx-auto mb-3 h-1.5 w-16 rounded-full bg-[#CBD5E1]" />
      <div className="mb-3 flex items-center justify-between border-b border-[#E2EAF6] pb-2.5 px-1">
        <div className="flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-[#172C83] text-[11px] font-bold text-white">
            DQ
          </span>
          <div>
            <div className="text-[12px] font-bold text-[#172B4D]">DIGIQU</div>
            <div className="text-[10px] text-[#718096]">KIT API · Transactional SMS</div>
          </div>
        </div>
        <Smartphone className="h-4 w-4 text-[#718096]" />
      </div>

      <div className="min-h-[140px] space-y-2 px-1 py-2">
        <div className="max-w-[92%] rounded-2xl rounded-tl-sm bg-white px-3.5 py-2.5 text-[13px] leading-relaxed text-[#172B4D] shadow-sm ring-1 ring-[#E2EAF6]">
          {rendered || <span className="italic text-[#94A3B8]">SMS message preview will appear here…</span>}
        </div>
        <div className="pl-1 text-[10px] text-[#718096]">Just now · {chars} chars ({segments} SMS {segments === 1 ? 'segment' : 'segments'})</div>
      </div>

      <div className="mt-2 rounded-xl bg-white/80 px-3 py-2 text-[11px] text-[#5A6B89] ring-1 ring-[#E2EAF6]">
        <span className="font-semibold text-[#172B4D]">DLT ID:</span>{' '}
        <span className="font-mono">{dltTemplateId || 'Not set yet'}</span>
      </div>
    </div>
  );
}

export default function SmsTemplatesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canEditSmsTpl = can('sms_templates', 'edit');
  const canStatusSmsTpl = can('sms_templates', 'status');

  const { data: templates = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchSmsTemplates,
  });

  const [previewTemplate, setPreviewTemplate] = useState<SmsTemplateItem | null>(null);
  const [editing, setEditing] = useState<SmsTemplateItem | null>(null);
  const [testTarget, setTestTarget] = useState<{ id: string; name: string; body: string; dltTemplateId: string } | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [form, setForm] = useState({
    name: '',
    description: '',
    dltTemplateId: '',
    body: '',
    isActive: true,
  });

  const testMutation = useMutation({
    mutationFn: ({ id, toPhone, body, dltTemplateId }: { id: string; toPhone: string; body: string; dltTemplateId: string }) =>
      sendTestSmsRequest(id, { toPhone, body, dltTemplateId }),
    onSuccess: (res) => {
      toast({
        title: 'Test SMS sent',
        description: res.message || `Delivered to ${testPhone}.`,
      });
      setTestTarget(null);
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Test SMS failed',
        description: errorMessage(e, 'Failed to send test SMS.'),
        variant: 'destructive',
      });
    },
  });

  const handleSendTest = (e: FormEvent) => {
    e.preventDefault();
    if (!testTarget || !testPhone.trim()) return;
    testMutation.mutate({
      id: testTarget.id,
      toPhone: testPhone.trim(),
      body: testTarget.body,
      dltTemplateId: testTarget.dltTemplateId,
    });
  };

  const openEdit = (t: SmsTemplateItem) => {
    setEditing(t);
    setForm({
      name: t.name,
      description: t.description,
      dltTemplateId: t.dltTemplateId,
      body: t.body,
      isActive: t.isActive,
    });
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      updateSmsTemplate(id, payload),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: 'SMS template saved',
        description: res.message || 'Changes recorded in the Super Admin audit trail.',
      });
      if (res.template) {
        setEditing(res.template);
      }
    },
    onError: (e: unknown) => {
      if (isUnauthorized(e)) {
        triggerUnauthorized();
        return;
      }
      toast({
        title: 'Could not save template',
        description: errorMessage(e, 'Failed to save SMS template.'),
        variant: 'destructive',
      });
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
        dltTemplateId: form.dltTemplateId,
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
    const { chars, segments } = smsSegments(form.body);

    return (
      <div>
        <PageHeader
          eyebrow="Communications · SMS Templates"
          title={`Edit — ${editing.name}`}
          description={`Template key: ${editing.templateKey}`}
          actions={
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditing(null)}
              className="rounded-xl"
              data-testid="button-back-sms-templates"
            >
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to templates
            </Button>
          }
        />

        <div className="grid gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <Panel
              title="SMS Template & DLT Configuration"
              subtitle={editing.updatedAt ? `Last updated ${fmtDateTime(editing.updatedAt)}` : undefined}
              actions={
                <label className="flex cursor-pointer items-center gap-2 text-[13px] font-semibold text-[#172B4D]">
                  <span>{form.isActive ? 'Active' : 'Inactive'}</span>
                  <Switch
                    checked={form.isActive}
                    onCheckedChange={(v) => setForm((p) => ({ ...p, isActive: v }))}
                    data-testid="switch-sms-template-active"
                  />
                </label>
              }
              bodyClass="p-6"
            >
              <form onSubmit={handleSave} className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="sms-tpl-name">Template Name</Label>
                    <Input
                      id="sms-tpl-name"
                      required
                      value={form.name}
                      onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                      className="h-10 rounded-xl"
                      data-testid="input-sms-tpl-name"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sms-tpl-dlt">DLT Template ID</Label>
                    <Input
                      id="sms-tpl-dlt"
                      value={form.dltTemplateId}
                      onChange={(e) => setForm((p) => ({ ...p, dltTemplateId: e.target.value }))}
                      placeholder="Enter TRAI DLT Template ID"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-sms-tpl-dlt"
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
                        title={`Append {{${v}}} to SMS text`}
                        className="rounded-lg border border-[#C8DDF8] bg-white px-2 py-0.5 font-mono text-[12px] font-medium text-[#172C83] transition-colors hover:bg-[#EAF3FF]"
                      >
                        {`{{${v}}}`}
                      </button>
                    ))}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="sms-tpl-body">SMS Message Template</Label>
                    <span className="font-mono text-[11px] text-[#718096]">
                      {chars} chars · {segments} {segments === 1 ? 'segment' : 'segments'}
                    </span>
                  </div>
                  <Textarea
                    id="sms-tpl-body"
                    rows={6}
                    value={form.body}
                    onChange={(e) => setForm((p) => ({ ...p, body: e.target.value }))}
                    placeholder="Paste your DLT-approved SMS template text using {{otp}}…"
                    className="rounded-xl text-[13.5px] leading-relaxed"
                    data-testid="textarea-sms-tpl-body"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                  <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                    <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                    Saved to PostgreSQL and logged to the audit trail.
                  </span>
                  <div className="flex items-center gap-2">
                    {canEditSmsTpl && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setTestTarget({
                            id: editing.id,
                            name: form.name,
                            body: form.body,
                            dltTemplateId: form.dltTemplateId,
                          })
                        }
                        className="rounded-xl"
                        data-testid="button-test-sms-inline"
                      >
                        <Send className="mr-1.5 h-4 w-4" />
                        Send Test
                      </Button>
                    )}
                    <Button type="button" variant="outline" onClick={() => setEditing(null)} className="rounded-xl">
                      Cancel
                    </Button>
                    {(canEditSmsTpl || canStatusSmsTpl) && (
                      <Button
                        type="submit"
                        disabled={saveMutation.isPending}
                        className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                        data-testid="button-save-sms-template"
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

          <div className="lg:col-span-5">
            <Panel title="Live SMS Preview" subtitle="Rendered with sample OTP (482916)" bodyClass="p-6">
              <SmsPhonePreview body={form.body} dltTemplateId={form.dltTemplateId} />
            </Panel>
          </div>
        </div>

        <Dialog open={Boolean(testTarget)} onOpenChange={(o) => !o && setTestTarget(null)}>
          <DialogContent className="rounded-2xl sm:max-w-md">
            <DialogHeader>
              <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
                <Send className="h-5 w-5" />
              </div>
              <DialogTitle className="text-[#172B4D]">Send Test SMS</DialogTitle>
              <DialogDescription>
                Sends this template draft with sample OTP (482916) via your configured KIT API gateway.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSendTest} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="test-sms-phone-edit">Recipient Mobile Number</Label>
                <Input
                  id="test-sms-phone-edit"
                  type="tel"
                  required
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  placeholder="e.g. 9876543210"
                  className="h-11 rounded-xl font-mono"
                  data-testid="input-test-sms-phone"
                />
              </div>
              <div className="flex items-start gap-2 rounded-xl bg-[#F4F7FC] px-3 py-2.5 text-[12px] text-[#5A6B89]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#12BFD0]" />
                <span>
                  Uses KIT API credentials from Communication Settings
                  {testTarget?.dltTemplateId ? ` · DLT ID: ${testTarget.dltTemplateId}` : ' · No DLT ID set yet'}.
                </span>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => setTestTarget(null)} className="rounded-xl">
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={testMutation.isPending}
                  className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                  data-testid="button-submit-test-sms"
                >
                  <Send className="mr-1.5 h-4 w-4" />
                  {testMutation.isPending ? 'Sending…' : 'Send Test SMS'}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Communications"
        title="SMS Templates"
        description="Manage DLT-registered SMS templates and Template IDs used with the KIT API gateway."
      />

      {isLoading ? (
        <Panel bodyClass="p-6 space-y-4">
          <Skeleton className="h-24 w-full rounded-xl" />
        </Panel>
      ) : isError ? (
        <Panel>
          <ErrorState
            message={errorMessage(error, 'Failed to load SMS templates.')}
            onRetry={() => refetch()}
          />
        </Panel>
      ) : (
        <div className="grid gap-4">
          {templates.map((t) => {
            const { chars, segments } = smsSegments(t.body);
            return (
              <Panel key={t.id} bodyClass="p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3.5">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
                      <MessageSquareText className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-bold text-[#172B4D]">{t.name}</h3>
                        <StatusPill tone={t.isActive ? 'success' : 'expired'}>
                          {t.isActive ? 'Active' : 'Inactive'}
                        </StatusPill>
                        <StatusPill tone={t.dltTemplateId ? 'info' : 'warning'} dot={false}>
                          <Hash className="h-3 w-3" />
                          {t.dltTemplateId ? `DLT: ${t.dltTemplateId}` : 'DLT ID not set'}
                        </StatusPill>
                      </div>
                      {t.description && (
                        <p className="mt-1 text-[13px] text-[#64748B]">{t.description}</p>
                      )}
                      <p className="mt-2 line-clamp-2 rounded-xl bg-[#F8FAFE] px-3 py-2 text-[12.5px] text-[#334155] ring-1 ring-[#E6ECF7]">
                        {t.body}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[#718096]">
                        <span className="font-mono">{t.templateKey}</span>
                        <span>{chars} chars · {segments} SMS {segments === 1 ? 'segment' : 'segments'}</span>
                        {t.updatedAt && <span>Updated {fmtDateTime(t.updatedAt)}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setTestTarget({
                          id: t.id,
                          name: t.name,
                          body: t.body,
                          dltTemplateId: t.dltTemplateId,
                        })
                      }
                      className="rounded-xl border-[#C8DDF8] text-[#172C83] hover:bg-[#EAF3FF]"
                      data-testid={`button-test-sms-${t.templateKey}`}
                    >
                      <Send className="mr-1.5 h-4 w-4" />
                      Test
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setPreviewTemplate(t)}
                      className="rounded-xl"
                      data-testid={`button-preview-sms-${t.templateKey}`}
                    >
                      <Eye className="mr-1.5 h-4 w-4" />
                      Preview
                    </Button>
                    <Button
                      type="button"
                      onClick={() => openEdit(t)}
                      className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                      data-testid={`button-edit-sms-${t.templateKey}`}
                    >
                      <Pencil className="mr-1.5 h-4 w-4" />
                      Edit
                    </Button>
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      <Dialog open={Boolean(previewTemplate)} onOpenChange={(o) => !o && setPreviewTemplate(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-[#172B4D]">{previewTemplate?.name} — Preview</DialogTitle>
            <DialogDescription>
              Rendered with sample values (OTP: 482916, expiry: 10 minutes).
            </DialogDescription>
          </DialogHeader>
          {previewTemplate && (
            <div className="py-2">
              <SmsPhonePreview body={previewTemplate.body} dltTemplateId={previewTemplate.dltTemplateId} />
            </div>
          )}
          <div className="flex justify-end">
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
                Edit Template & DLT ID
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(testTarget)} onOpenChange={(o) => !o && setTestTarget(null)}>
        <DialogContent className="rounded-2xl sm:max-w-md">
          <DialogHeader>
            <div className="mb-2 grid h-11 w-11 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
              <Send className="h-5 w-5" />
            </div>
            <DialogTitle className="text-[#172B4D]">Send Test SMS</DialogTitle>
            <DialogDescription>
              Sends {testTarget?.name || 'this template'} with sample OTP (482916) via your configured KIT API gateway.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSendTest} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="test-sms-phone">Recipient Mobile Number</Label>
              <Input
                id="test-sms-phone"
                type="tel"
                required
                value={testPhone}
                onChange={(e) => setTestPhone(e.target.value)}
                placeholder="e.g. 9876543210"
                className="h-11 rounded-xl font-mono"
                data-testid="input-test-sms-phone"
              />
            </div>
            <div className="flex items-start gap-2 rounded-xl bg-[#F4F7FC] px-3 py-2.5 text-[12px] text-[#5A6B89]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#12BFD0]" />
              <span>
                Uses KIT API credentials from Communication Settings
                {testTarget?.dltTemplateId ? ` · DLT ID: ${testTarget.dltTemplateId}` : ' · No DLT ID set yet'}.
              </span>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setTestTarget(null)} className="rounded-xl">
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={testMutation.isPending}
                className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                data-testid="button-submit-test-sms"
              >
                <Send className="mr-1.5 h-4 w-4" />
                {testMutation.isPending ? 'Sending…' : 'Send Test SMS'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
