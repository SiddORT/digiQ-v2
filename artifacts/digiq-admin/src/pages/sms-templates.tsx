import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MessageSquareText, Eye, Pencil, Save, ShieldCheck, Sparkles, ArrowLeft, Hash, Smartphone, Send, CheckCircle2,
  Search, Building2, Stethoscope, User, AlertTriangle,
} from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState, EmptyState } from '@/components/kit';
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
  renderSmsTemplateWithSample,
  toggleTemplateStatusRequest,
} from '@/lib/template-catalog';

import { useAdminPermission } from '@/components/app-shell';

export type SmsTemplateItem = CommunicationTemplateItem;

const QUERY_KEY = ['communication-templates', 'sms'] as const;

function AudienceIcon({ role, className = 'h-3 w-3' }: { role: AudienceRole; className?: string }) {
  if (role === 'clinic') return <Building2 className={className} />;
  if (role === 'doctor') return <Stethoscope className={className} />;
  if (role === 'patient') return <User className={className} />;
  return <ShieldCheck className={className} />;
}

function smsSegments(text: string): { chars: number; segments: number } {
  const chars = text.length;
  if (chars === 0) return { chars: 0, segments: 0 };
  const segments = chars <= 160 ? 1 : Math.ceil(chars / 153);
  return { chars, segments };
}

async function fetchSmsTemplates(): Promise<SmsTemplateItem[]> {
  const data = await adminFetchJson<{ items?: SmsTemplateItem[] }>(
    `${COMMUNICATION_TEMPLATES_API}?channel=sms`,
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
    `${COMMUNICATION_TEMPLATES_API}/${id}`,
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
    `${COMMUNICATION_TEMPLATES_API}/${id}/test-sms`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    'Failed to send test SMS.',
  );
}

function SmsPhonePreview({ body, dltTemplateId }: { body: string; dltTemplateId: string }) {
  const rendered = renderSmsTemplateWithSample(body);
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
        <div className="pl-1 text-[10px] text-[#718096]">
          Just now · {chars} chars ({segments} SMS {segments === 1 ? 'segment' : 'segments'})
        </div>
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
  const canToggleStatus = canStatusSmsTpl || canEditSmsTpl;

  const { data: templates = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchSmsTemplates,
  });

  const [audienceFilter, setAudienceFilter] = useState<AudienceFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);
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
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bodySelectionRef = useRef<TextareaSelection | null>(null);
  const pendingSelectionRef = useRef<number | null>(null);

  useEffect(() => {
    bodySelectionRef.current = null;
    pendingSelectionRef.current = null;
  }, [editing?.id]);

  useLayoutEffect(() => {
    const nextCursor = pendingSelectionRef.current;
    const el = bodyTextareaRef.current;
    if (nextCursor === null || !el) return;
    pendingSelectionRef.current = null;
    el.focus();
    el.setSelectionRange(nextCursor, nextCursor);
    bodySelectionRef.current = { start: nextCursor, end: nextCursor };
  }, [form.body]);

  const syncBodySelection = (el: HTMLTextAreaElement) => {
    bodySelectionRef.current = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    };
  };

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      toggleTemplateStatusRequest(id, isActive),
    onMutate: ({ id }) => {
      setTogglingId(id);
    },
    onSuccess: (res) => {
      if (res.template) {
        qc.setQueryData<SmsTemplateItem[]>(QUERY_KEY, (prev) =>
          (prev || []).map((item) => (item.id === res.template!.id ? res.template! : item)),
        );
      } else {
        qc.invalidateQueries({ queryKey: QUERY_KEY });
      }
      toast({
        title: res.template?.isActive ? 'SMS template activated' : 'SMS template deactivated',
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
        description: errorMessage(e, 'Failed to update SMS template status.'),
        variant: 'destructive',
      });
    },
    onSettled: () => {
      setTogglingId(null);
    },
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
    const el = bodyTextareaRef.current;
    const activeSelection: TextareaSelection | null =
      el && document.activeElement === el
        ? {
            start: el.selectionStart ?? form.body.length,
            end: el.selectionEnd ?? form.body.length,
          }
        : bodySelectionRef.current;
    const { nextValue, nextCursor } = insertTokenAtSelection(form.body, token, activeSelection);
    bodySelectionRef.current = { start: nextCursor, end: nextCursor };
    if (nextValue === form.body) {
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        bodySelectionRef.current = { start: nextCursor, end: nextCursor };
      }
      return;
    }
    pendingSelectionRef.current = nextCursor;
    setForm((prev) => ({ ...prev, body: nextValue }));
  };

  const audienceCounts = useMemo(() => {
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
        t.description.toLowerCase().includes(q) ||
        t.body.toLowerCase().includes(q) ||
        t.dltTemplateId.toLowerCase().includes(q)
      );
    });
  }, [templates, audienceFilter, statusFilter, search]);

  if (editing) {
    const { chars, segments } = smsSegments(form.body);
    const unrecognizedPlaceholders = findUnrecognizedPlaceholders(form.body, editing.variables);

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
                  <span>{!editing.eventAvailable ? 'Future event — unavailable' : form.isActive ? 'Active (fires on event)' : 'Inactive (paused)'}</span>
                  <Switch
                    checked={form.isActive}
                    disabled={!canToggleStatus || (!editing.eventAvailable && !form.isActive)}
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
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertVariable(v)}
                        title={`Insert {{${v}}} at cursor`}
                        data-testid={`chip-sms-var-${v}`}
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
                    ref={bodyTextareaRef}
                    id="sms-tpl-body"
                    rows={6}
                    value={form.body}
                    onFocus={(e) => syncBodySelection(e.currentTarget)}
                    onClick={(e) => syncBodySelection(e.currentTarget)}
                    onKeyUp={(e) => syncBodySelection(e.currentTarget)}
                    onSelect={(e) => syncBodySelection(e.currentTarget)}
                    onChange={(e) => {
                      syncBodySelection(e.currentTarget);
                      setForm((p) => ({ ...p, body: e.target.value }));
                    }}
                    placeholder="Paste your DLT-approved SMS template text…"
                    className="rounded-xl text-[13.5px] leading-relaxed"
                    data-testid="textarea-sms-tpl-body"
                  />
                </div>

                {unrecognizedPlaceholders.length > 0 && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12.5px] text-amber-900"
                    data-testid="alert-sms-unrecognized-placeholders"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div className="space-y-1.5">
                      <div className="font-semibold">
                        Unrecognized variable placeholder{unrecognizedPlaceholders.length === 1 ? '' : 's'} in SMS body:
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
                        {editing.variables.length > 0
                          ? 'These placeholders will appear as raw text when SMS messages are sent. Use one of the supported variable chips above instead.'
                          : 'This template does not support dynamic variables, so these placeholders will appear as raw text.'}
                      </p>
                    </div>
                  </div>
                )}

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
                    {canToggleStatus && (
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
            <Panel title="Live SMS Preview" subtitle="Rendered with realistic sample values" bodyClass="p-6">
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
                Sends this template draft with realistic sample data via your configured KIT API gateway.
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
        description="Manage DLT-registered SMS templates, toggle event delivery on or off, and configure KIT API Template IDs."
      />

      {/* Filter & Search Bar */}
      <div className="mb-5 flex flex-col gap-3 rounded-2xl border border-[#E2EAF6] bg-white/85 p-3.5 shadow-[0_8px_24px_-16px_rgba(16,35,93,0.14)] backdrop-blur-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: 'All', count: audienceCounts.all },
                { key: 'clinic', label: 'Clinic', count: audienceCounts.clinic },
                { key: 'doctor', label: 'Doctor', count: audienceCounts.doctor },
                { key: 'patient', label: 'Patient', count: audienceCounts.patient },
                { key: 'admin', label: 'Admin', count: audienceCounts.admin },
              ] as { key: AudienceFilter; label: string; count: number }[]
            ).map((tab) => {
              const active = audienceFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setAudienceFilter(tab.key)}
                  data-testid={`filter-sms-audience-${tab.key}`}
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
                  data-testid={`filter-sms-status-${st.key}`}
                  className={cn(
                    'rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-all',
                    statusFilter === st.key ? 'bg-white text-[#172C83] shadow-sm' : 'text-[#64748B] hover:text-[#172B4D]',
                  )}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search SMS templates or DLT ID…"
                className="h-9 rounded-xl pl-9 text-[13px]"
                data-testid="input-search-sms-templates"
              />
            </div>
          </div>
        </div>
      </div>

      {isLoading ? (
        <Panel bodyClass="p-6 space-y-4">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </Panel>
      ) : isError ? (
        <Panel>
          <ErrorState
            message={errorMessage(error, 'Failed to load SMS templates.')}
            onRetry={() => refetch()}
          />
        </Panel>
      ) : filteredTemplates.length === 0 ? (
        <Panel>
          <EmptyState
            title="No SMS templates match"
            description="Try adjusting your audience, status, or search filters."
          />
        </Panel>
      ) : (
        <div className="grid gap-4" data-testid="list-sms-templates">
          {filteredTemplates.map((t) => {
            const { chars, segments } = smsSegments(t.body);
            const role = inferTemplateAudience(t);
            const isRowToggling = togglingId === t.id;
            return (
              <Panel key={t.id} bodyClass="p-5">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex min-w-0 items-start gap-3.5">
                    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-[#EAF3FF] text-[#315CEB]">
                      <MessageSquareText className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[15px] font-bold text-[#172B4D]">{t.name}</h3>
                        <StatusPill tone={audiencePillTone(role)} dot={false}>
                          <AudienceIcon role={role} />
                          {role}
                        </StatusPill>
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
                      {!t.eventAvailable && <p className="mt-1 text-xs text-amber-700">{t.eventUnavailableReason} Edit, preview, and test are available.</p>}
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

                  <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                    <label
                      className={cn(
                        'inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] font-semibold transition-colors',
                        t.isActive
                          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                          : 'border-[#E2EAF6] bg-[#F8FAFE] text-[#64748B]',
                        canToggleStatus ? 'cursor-pointer' : 'cursor-not-allowed opacity-70',
                      )}
                      title={
                        !t.eventAvailable ? t.eventUnavailableReason || 'Future event'
                          : t.isActive
                          ? 'Active — SMS will send when this event occurs'
                          : 'Inactive — SMS delivery is paused for this event'
                      }
                    >
                      <span>{!t.eventAvailable ? 'Future event' : t.isActive ? 'Fires on event' : 'Paused'}</span>
                      <Switch
                        checked={t.isActive}
                        disabled={!canToggleStatus || isRowToggling || (!t.eventAvailable && !t.isActive)}
                        onCheckedChange={(checked) =>
                          toggleStatusMutation.mutate({ id: t.id, isActive: checked })
                        }
                        data-testid={`toggle-sms-active-${t.templateKey}`}
                      />
                    </label>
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
              Rendered with realistic sample values for every template variable.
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
              Sends {testTarget?.name || 'this template'} with realistic sample data via your configured KIT API gateway.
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
