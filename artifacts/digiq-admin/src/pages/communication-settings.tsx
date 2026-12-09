import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquareText, MessageCircle, Mail, Save, Eye, EyeOff, CheckCircle2, ShieldCheck } from 'lucide-react';
import { PageHeader, Panel, StatusPill, ErrorState } from '@/components/kit';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { useAdminPermission } from '@/components/app-shell';
import { fmtDateTime } from '@/lib/auth';
import { cn } from '@/lib/utils';

type ChannelKey = 'sms' | 'waba' | 'smtp';

const DEFAULT_KIT_SMS_URL = 'https://api.keepintouch.life/kitversion01/api/DripMaster/SendSMS';

interface SmsSettings {
  enabled: boolean;
  provider: string;
  senderId: string;
  apiBaseUrl: string;
  hasBearerToken: boolean;
  hasClientKey: boolean;
  hasApiKey: boolean;
  updatedAt: string | null;
}

interface WabaSettings {
  enabled: boolean;
  provider: string;
  phoneNumberId: string;
  businessAccountId: string;
  apiVersion: string;
  displayPhoneNumber: string;
  hasAccessToken: boolean;
  hasWebhookVerifyToken: boolean;
  updatedAt: string | null;
}

interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  encryption: 'starttls' | 'ssl_tls' | 'none';
  username: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  hasPassword: boolean;
  updatedAt: string | null;
}

interface CommunicationSettingsResponse {
  sms: SmsSettings;
  waba: WabaSettings;
  smtp: SmtpSettings;
}

const API_BASE = `${import.meta.env.BASE_URL}api/communication-settings`;
const QUERY_KEY = ['communication-settings'] as const;

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)digiq_csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function fetchCommSettings(): Promise<CommunicationSettingsResponse> {
  const res = await fetch(API_BASE, { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'Failed to load communication settings.');
  }
  return res.json();
}

async function saveChannelSettings(channel: ChannelKey, payload: Record<string, unknown>) {
  const csrf = readCsrfCookie();
  const res = await fetch(`${API_BASE}/${channel}`, {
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
    throw new Error(body.error || `Failed to save ${channel.toUpperCase()} settings.`);
  }
  return body;
}

function SecretInput({
  id,
  value,
  onChange,
  hasExisting,
  placeholder,
  testId,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  hasExisting: boolean;
  placeholder: string;
  testId: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="space-y-1">
      <div className="relative">
        <Input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={hasExisting ? 'Configured — enter new value to rotate' : placeholder}
          className="h-10 rounded-xl pr-10 font-mono text-[13px]"
          autoComplete="off"
          data-testid={testId}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? 'Hide secret' : 'Show secret'}
          className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-lg text-[#718096] hover:bg-[#F4F7FC]"
        >
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {hasExisting && (
        <p className="flex items-center gap-1 text-[11px] text-emerald-700">
          <CheckCircle2 className="h-3 w-3" />
          Credential stored securely. Leave blank to keep existing value.
        </p>
      )}
    </div>
  );
}

export default function CommunicationSettingsPage() {
  const [tab, setTab] = useState<ChannelKey>('sms');
  const qc = useQueryClient();
  const { toast } = useToast();
  const { can } = useAdminPermission();
  const canEditCommSettings = can('communication_settings', 'edit');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: fetchCommSettings,
  });

  // SMS form state
  const [sms, setSms] = useState({
    enabled: false,
    provider: 'kit_api',
    senderId: '',
    apiBaseUrl: DEFAULT_KIT_SMS_URL,
    bearerToken: '',
    clientKey: '',
    apiKey: '',
  });

  // WABA form state
  const [waba, setWaba] = useState({
    enabled: false,
    provider: 'meta_cloud',
    phoneNumberId: '',
    businessAccountId: '',
    apiVersion: 'v21.0',
    displayPhoneNumber: '',
    accessToken: '',
    webhookVerifyToken: '',
  });

  // SMTP form state
  const [smtp, setSmtp] = useState({
    enabled: false,
    host: '',
    port: '587',
    encryption: 'starttls' as 'starttls' | 'ssl_tls' | 'none',
    username: '',
    password: '',
    fromName: 'DigiQ Doctors',
    fromEmail: '',
    replyToEmail: '',
  });

  useEffect(() => {
    if (!data) return;
    setSms({
      enabled: data.sms.enabled,
      provider: data.sms.provider || 'kit_api',
      senderId: data.sms.senderId,
      apiBaseUrl: data.sms.apiBaseUrl || (data.sms.provider === 'kit_api' ? DEFAULT_KIT_SMS_URL : ''),
      bearerToken: '',
      clientKey: '',
      apiKey: '',
    });
    setWaba({
      enabled: data.waba.enabled,
      provider: data.waba.provider,
      phoneNumberId: data.waba.phoneNumberId,
      businessAccountId: data.waba.businessAccountId,
      apiVersion: data.waba.apiVersion,
      displayPhoneNumber: data.waba.displayPhoneNumber,
      accessToken: '',
      webhookVerifyToken: '',
    });
    setSmtp({
      enabled: data.smtp.enabled,
      host: data.smtp.host,
      port: String(data.smtp.port || 587),
      encryption: data.smtp.encryption,
      username: data.smtp.username,
      password: '',
      fromName: data.smtp.fromName,
      fromEmail: data.smtp.fromEmail,
      replyToEmail: data.smtp.replyToEmail,
    });
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: ({ channel, payload }: { channel: ChannelKey; payload: Record<string, unknown> }) =>
      saveChannelSettings(channel, payload),
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      toast({
        title: `${vars.channel.toUpperCase()} settings updated`,
        description: res.message || 'Configuration saved and recorded in the audit log.',
      });
    },
    onError: (e: Error) => {
      toast({ title: 'Could not save settings', description: e.message, variant: 'destructive' });
    },
  });

  const submitSms = (e: FormEvent) => {
    e.preventDefault();
    saveMutation.mutate({
      channel: 'sms',
      payload: {
        enabled: sms.enabled,
        provider: sms.provider,
        senderId: sms.senderId,
        apiBaseUrl: sms.apiBaseUrl,
        bearerToken: sms.bearerToken || undefined,
        clientKey: sms.clientKey || undefined,
        apiKey: sms.apiKey || undefined,
      },
    });
  };

  const submitWaba = (e: FormEvent) => {
    e.preventDefault();
    saveMutation.mutate({
      channel: 'waba',
      payload: {
        enabled: waba.enabled,
        provider: waba.provider,
        phoneNumberId: waba.phoneNumberId,
        businessAccountId: waba.businessAccountId,
        apiVersion: waba.apiVersion,
        displayPhoneNumber: waba.displayPhoneNumber,
        accessToken: waba.accessToken || undefined,
        webhookVerifyToken: waba.webhookVerifyToken || undefined,
      },
    });
  };

  const submitSmtp = (e: FormEvent) => {
    e.preventDefault();
    saveMutation.mutate({
      channel: 'smtp',
      payload: {
        enabled: smtp.enabled,
        host: smtp.host,
        port: Number(smtp.port) || 587,
        encryption: smtp.encryption,
        username: smtp.username,
        password: smtp.password || undefined,
        fromName: smtp.fromName,
        fromEmail: smtp.fromEmail,
        replyToEmail: smtp.replyToEmail,
      },
    });
  };

  const tabs: { key: ChannelKey; label: string; subtitle: string; icon: typeof Mail; enabled?: boolean }[] = [
    { key: 'sms', label: 'SMS Gateway', subtitle: 'Transactional & OTP SMS', icon: MessageSquareText, enabled: data?.sms.enabled },
    { key: 'waba', label: 'WABA (WhatsApp)', subtitle: 'WhatsApp Business API', icon: MessageCircle, enabled: data?.waba.enabled },
    { key: 'smtp', label: 'SMTP Email', subtitle: 'Outbound email relay', icon: Mail, enabled: data?.smtp.enabled },
  ];

  return (
    <div>
      <PageHeader
        eyebrow="Communications"
        title="Communication Settings"
        description="Configure SMS, WhatsApp Business API (WABA), and SMTP channels for DigiQ notifications and alerts."
      />

      {/* Channel selector cards */}
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {tabs.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              data-testid={`tab-comm-${t.key}`}
              className={cn(
                'flex items-center justify-between gap-3 rounded-2xl border p-4 text-left transition-all',
                active
                  ? 'border-[#315CEB]/40 bg-white shadow-[0_10px_28px_-14px_rgba(49,92,235,0.35)] ring-1 ring-[#315CEB]/20'
                  : 'border-[#E2EAF6] bg-white/75 hover:bg-white',
              )}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={cn(
                    'grid h-10 w-10 shrink-0 place-items-center rounded-xl',
                    active ? 'bg-[#EAF3FF] text-[#315CEB]' : 'bg-[#F4F7FC] text-[#718096]',
                  )}
                >
                  <t.icon className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-bold text-[#172B4D]">{t.label}</div>
                  <div className="truncate text-[12px] text-[#718096]">{t.subtitle}</div>
                </div>
              </div>
              {!isLoading && (
                <StatusPill tone={t.enabled ? 'success' : 'expired'}>
                  {t.enabled ? 'Active' : 'Inactive'}
                </StatusPill>
              )}
            </button>
          );
        })}
      </div>

      {isLoading ? (
        <Panel bodyClass="p-6 space-y-4">
          <Skeleton className="h-6 w-48" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
            <Skeleton className="h-10 w-full rounded-xl" />
          </div>
        </Panel>
      ) : isError ? (
        <Panel>
          <ErrorState message={(error as Error)?.message || 'Failed to load settings.'} onRetry={() => refetch()} />
        </Panel>
      ) : (
        <>
          {tab === 'sms' && (
            <Panel
              title="SMS Gateway Configuration"
              subtitle={data?.sms.updatedAt ? `Last updated ${fmtDateTime(data.sms.updatedAt)}` : 'Not configured yet'}
              actions={
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-[#172B4D]">
                  <span>{sms.enabled ? 'Active' : 'Enable SMS'}</span>
                  <Switch
                    checked={sms.enabled}
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    onCheckedChange={(v) => {
                      setSms((p) => ({ ...p, enabled: v }));
                      saveMutation.mutate({
                        channel: 'sms',
                        payload: {
                          enabled: v,
                          provider: sms.provider,
                          senderId: sms.senderId,
                          apiBaseUrl: sms.apiBaseUrl,
                          bearerToken: sms.bearerToken || undefined,
                          clientKey: sms.clientKey || undefined,
                          apiKey: sms.apiKey || undefined,
                        },
                      });
                    }}
                    data-testid="switch-sms-enabled"
                  />
                </label>
              }
              bodyClass="p-6"
            >
              <form onSubmit={submitSms} className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="sms-provider">SMS System / Provider</Label>
                    <Select
                      value={sms.provider}
                      onValueChange={(v) =>
                        setSms((p) => ({
                          ...p,
                          provider: v,
                          apiBaseUrl: v === 'kit_api' && !p.apiBaseUrl ? DEFAULT_KIT_SMS_URL : p.apiBaseUrl,
                        }))
                      }
                    >
                      <SelectTrigger id="sms-provider" className="h-10 rounded-xl" data-testid="select-sms-provider">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="kit_api">KIT API (KeepInTouch)</SelectItem>
                        <SelectItem value="msg91">MSG91</SelectItem>
                        <SelectItem value="twilio">Twilio</SelectItem>
                        <SelectItem value="gupshup">Gupshup</SelectItem>
                        <SelectItem value="aws_sns">AWS SNS</SelectItem>
                        <SelectItem value="custom">Custom HTTP Gateway</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sms-sender">Sender ID</Label>
                    <Input
                      id="sms-sender"
                      value={sms.senderId}
                      onChange={(e) => setSms((p) => ({ ...p, senderId: e.target.value }))}
                      placeholder="e.g. DIGIQD"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-sms-sender"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="sms-url">API Endpoint URL</Label>
                    <Input
                      id="sms-url"
                      value={sms.apiBaseUrl}
                      onChange={(e) => setSms((p) => ({ ...p, apiBaseUrl: e.target.value }))}
                      placeholder={DEFAULT_KIT_SMS_URL}
                      className="h-10 rounded-xl font-mono text-[13px]"
                      data-testid="input-sms-url"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="sms-bearer-token">Bearer Token</Label>
                    <SecretInput
                      id="sms-bearer-token"
                      value={sms.bearerToken}
                      onChange={(v) => setSms((p) => ({ ...p, bearerToken: v }))}
                      hasExisting={Boolean(data?.sms.hasBearerToken)}
                      placeholder="Enter KIT API Bearer Token"
                      testId="input-sms-bearer-token"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sms-client-key">Client Key</Label>
                    <SecretInput
                      id="sms-client-key"
                      value={sms.clientKey}
                      onChange={(v) => setSms((p) => ({ ...p, clientKey: v }))}
                      hasExisting={Boolean(data?.sms.hasClientKey)}
                      placeholder="Enter KIT API Client Key"
                      testId="input-sms-client-key"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sms-api-key">API Key</Label>
                    <SecretInput
                      id="sms-api-key"
                      value={sms.apiKey}
                      onChange={(v) => setSms((p) => ({ ...p, apiKey: v }))}
                      hasExisting={Boolean(data?.sms.hasApiKey)}
                      placeholder="Enter KIT API Key"
                      testId="input-sms-api-key"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                  <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                    <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                    Changes are logged to the Super Admin audit trail.
                  </span>
                  <Button
                    type="submit"
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                    data-testid="button-save-sms"
                  >
                    <Save className="mr-1.5 h-4 w-4" />
                    {saveMutation.isPending ? 'Saving…' : 'Save SMS Settings'}
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          {tab === 'waba' && (
            <Panel
              title="WABA (WhatsApp Business API) Configuration"
              subtitle={data?.waba.updatedAt ? `Last updated ${fmtDateTime(data.waba.updatedAt)}` : 'Not configured yet'}
              actions={
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-[#172B4D]">
                  <span>{waba.enabled ? 'Active' : 'Enable WABA'}</span>
                  <Switch
                    checked={waba.enabled}
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    onCheckedChange={(v) => {
                      setWaba((p) => ({ ...p, enabled: v }));
                      saveMutation.mutate({
                        channel: 'waba',
                        payload: {
                          enabled: v,
                          provider: waba.provider,
                          phoneNumberId: waba.phoneNumberId,
                          businessAccountId: waba.businessAccountId,
                          apiVersion: waba.apiVersion,
                          displayPhoneNumber: waba.displayPhoneNumber,
                          accessToken: waba.accessToken || undefined,
                          webhookVerifyToken: waba.webhookVerifyToken || undefined,
                        },
                      });
                    }}
                    data-testid="switch-waba-enabled"
                  />
                </label>
              }
              bodyClass="p-6"
            >
              <form onSubmit={submitWaba} className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="waba-provider">WABA Provider</Label>
                    <Select value={waba.provider} onValueChange={(v) => setWaba((p) => ({ ...p, provider: v }))}>
                      <SelectTrigger id="waba-provider" className="h-10 rounded-xl" data-testid="select-waba-provider">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="meta_cloud">Meta Cloud API</SelectItem>
                        <SelectItem value="gupshup">Gupshup</SelectItem>
                        <SelectItem value="interakt">Interakt</SelectItem>
                        <SelectItem value="aisensy">AiSensy</SelectItem>
                        <SelectItem value="twilio">Twilio WhatsApp</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="waba-version">Graph API Version</Label>
                    <Input
                      id="waba-version"
                      value={waba.apiVersion}
                      onChange={(e) => setWaba((p) => ({ ...p, apiVersion: e.target.value }))}
                      placeholder="v21.0"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-waba-version"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="waba-phone-id">Phone Number ID</Label>
                    <Input
                      id="waba-phone-id"
                      value={waba.phoneNumberId}
                      onChange={(e) => setWaba((p) => ({ ...p, phoneNumberId: e.target.value }))}
                      placeholder="Meta Phone Number ID"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-waba-phone-id"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="waba-account-id">WhatsApp Business Account ID (WABA ID)</Label>
                    <Input
                      id="waba-account-id"
                      value={waba.businessAccountId}
                      onChange={(e) => setWaba((p) => ({ ...p, businessAccountId: e.target.value }))}
                      placeholder="WABA Business Account ID"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-waba-account-id"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="waba-display-phone">Display Phone Number</Label>
                    <Input
                      id="waba-display-phone"
                      value={waba.displayPhoneNumber}
                      onChange={(e) => setWaba((p) => ({ ...p, displayPhoneNumber: e.target.value }))}
                      placeholder="+91 98765 43210"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-waba-display-phone"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="waba-token">Permanent Access Token</Label>
                    <SecretInput
                      id="waba-token"
                      value={waba.accessToken}
                      onChange={(v) => setWaba((p) => ({ ...p, accessToken: v }))}
                      hasExisting={Boolean(data?.waba.hasAccessToken)}
                      placeholder="Enter System User permanent access token"
                      testId="input-waba-token"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="waba-webhook-token">Webhook Verify Token</Label>
                    <SecretInput
                      id="waba-webhook-token"
                      value={waba.webhookVerifyToken}
                      onChange={(v) => setWaba((p) => ({ ...p, webhookVerifyToken: v }))}
                      hasExisting={Boolean(data?.waba.hasWebhookVerifyToken)}
                      placeholder="Enter webhook verification token"
                      testId="input-waba-webhook-token"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                  <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                    <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                    Tokens are stored server-side and never returned in plaintext.
                  </span>
                  <Button
                    type="submit"
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                    data-testid="button-save-waba"
                  >
                    <Save className="mr-1.5 h-4 w-4" />
                    {saveMutation.isPending ? 'Saving…' : 'Save WABA Settings'}
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          {tab === 'smtp' && (
            <Panel
              title="SMTP Email Configuration"
              subtitle={data?.smtp.updatedAt ? `Last updated ${fmtDateTime(data.smtp.updatedAt)}` : 'Not configured yet'}
              actions={
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-[#172B4D]">
                  <span>{smtp.enabled ? 'Active' : 'Enable SMTP'}</span>
                  <Switch
                    checked={smtp.enabled}
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    onCheckedChange={(v) => {
                      setSmtp((p) => ({ ...p, enabled: v }));
                      saveMutation.mutate({
                        channel: 'smtp',
                        payload: {
                          enabled: v,
                          host: smtp.host,
                          port: Number(smtp.port) || 587,
                          encryption: smtp.encryption,
                          username: smtp.username,
                          password: smtp.password || undefined,
                          fromName: smtp.fromName,
                          fromEmail: smtp.fromEmail,
                          replyToEmail: smtp.replyToEmail,
                        },
                      });
                    }}
                    data-testid="switch-smtp-enabled"
                  />
                </label>
              }
              bodyClass="p-6"
            >
              <form onSubmit={submitSmtp} className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-host">SMTP Host</Label>
                    <Input
                      id="smtp-host"
                      value={smtp.host}
                      onChange={(e) => setSmtp((p) => ({ ...p, host: e.target.value }))}
                      placeholder="smtp.mailgun.org"
                      className="h-10 rounded-xl font-mono"
                      data-testid="input-smtp-host"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="smtp-port">Port</Label>
                      <Input
                        id="smtp-port"
                        type="number"
                        min={1}
                        max={65535}
                        value={smtp.port}
                        onChange={(e) => setSmtp((p) => ({ ...p, port: e.target.value }))}
                        className="h-10 rounded-xl font-mono"
                        data-testid="input-smtp-port"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="smtp-enc">Encryption</Label>
                      <Select
                        value={smtp.encryption}
                        onValueChange={(v) => setSmtp((p) => ({ ...p, encryption: v as 'starttls' | 'ssl_tls' | 'none' }))}
                      >
                        <SelectTrigger id="smtp-enc" className="h-10 rounded-xl" data-testid="select-smtp-encryption">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="starttls">STARTTLS</SelectItem>
                          <SelectItem value="ssl_tls">SSL / TLS</SelectItem>
                          <SelectItem value="none">None</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-user">SMTP Username</Label>
                    <Input
                      id="smtp-user"
                      value={smtp.username}
                      onChange={(e) => setSmtp((p) => ({ ...p, username: e.target.value }))}
                      placeholder="postmaster@digi-q.in"
                      className="h-10 rounded-xl"
                      data-testid="input-smtp-username"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-pass">SMTP Password</Label>
                    <SecretInput
                      id="smtp-pass"
                      value={smtp.password}
                      onChange={(v) => setSmtp((p) => ({ ...p, password: v }))}
                      hasExisting={Boolean(data?.smtp.hasPassword)}
                      placeholder="Enter SMTP password or app password"
                      testId="input-smtp-password"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-from-name">From Name</Label>
                    <Input
                      id="smtp-from-name"
                      value={smtp.fromName}
                      onChange={(e) => setSmtp((p) => ({ ...p, fromName: e.target.value }))}
                      placeholder="DigiQ Doctors"
                      className="h-10 rounded-xl"
                      data-testid="input-smtp-from-name"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-from-email">From Email</Label>
                    <Input
                      id="smtp-from-email"
                      type="email"
                      value={smtp.fromEmail}
                      onChange={(e) => setSmtp((p) => ({ ...p, fromEmail: e.target.value }))}
                      placeholder="no-reply@digi-q.in"
                      className="h-10 rounded-xl"
                      data-testid="input-smtp-from-email"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="smtp-reply-to">Reply-To Email (optional)</Label>
                    <Input
                      id="smtp-reply-to"
                      type="email"
                      value={smtp.replyToEmail}
                      onChange={(e) => setSmtp((p) => ({ ...p, replyToEmail: e.target.value }))}
                      placeholder="support@digi-q.in"
                      className="h-10 rounded-xl"
                      data-testid="input-smtp-reply-to"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF2FA] pt-4">
                  <span className="flex items-center gap-1.5 text-[12px] text-[#718096]">
                    <ShieldCheck className="h-4 w-4 text-[#12BFD0]" />
                    Changes are logged to the Super Admin audit trail.
                  </span>
                  <Button
                    type="submit"
                    disabled={saveMutation.isPending || !canEditCommSettings}
                    className="rounded-xl bg-[#172C83] hover:bg-[#10235D]"
                    data-testid="button-save-smtp"
                  >
                    <Save className="mr-1.5 h-4 w-4" />
                    {saveMutation.isPending ? 'Saving…' : 'Save SMTP Settings'}
                  </Button>
                </div>
              </form>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
