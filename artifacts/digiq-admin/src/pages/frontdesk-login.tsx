import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'wouter';
import {
  Activity,
  Eye,
  EyeOff,
  Headset,
  Loader2,
  Lock,
  ShieldAlert,
  UserRound,
} from 'lucide-react';
import { PortalSplitLayout } from '@/components/portal-split-layout';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ClinicApiError } from '@/lib/clinic-api';
import { frontDeskAuthApi } from '@/lib/frontdesk-api';

const CLINIC_BG_SRC = `${import.meta.env.BASE_URL}clinic-login-bg.jpg`;

export default function FrontDeskLoginPage() {
  const [, setLocation] = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    frontDeskAuthApi
      .me()
      .then((res) => {
        if (res) setLocation('/frontdesk-portal');
      })
      .catch(() => {
        // Not signed in
      });
  }, [setLocation]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cleanedUsername = username.trim().toLowerCase();
    if (!cleanedUsername || !password) {
      setError('Please enter your username and password.');
      return;
    }
    setLoading(true);
    try {
      await frontDeskAuthApi.login({
        username: cleanedUsername,
        password,
        rememberMe,
      });
      setLocation('/frontdesk-portal');
    } catch (err) {
      setError(
        err instanceof ClinicApiError
          ? err.message
          : 'Unable to sign in. Please check your credentials and try again.',
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <PortalSplitLayout
      orientation="form-left"
      theme="royal"
      imageSrc={CLINIC_BG_SRC}
      imageAlt="Front desk reception managing live OPD patient queues"
      badge="Front Desk Portal"
      badgeIcon={<Headset className="h-3 w-3" />}
      title="Front Desk Sign In"
      subtitle="Sign in with the username and password issued by your Clinic Administrator to manage your assigned doctors' live OPD queues."
      mobileHeroBadge={
        <div className="inline-flex items-center gap-2 rounded-full border border-white/30 bg-[#0B1B4D]/55 px-3 py-1.5 text-[11px] font-semibold text-white backdrop-blur-md">
          <span className="live-dot h-2 w-2 rounded-full bg-[#38BDF8]" />
          <span>Front Desk</span>
          <span className="text-white/75">· Assigned OPD Queues</span>
        </div>
      }
      photoHighlight={
        <div className="max-w-md space-y-4">
          <div className="inline-flex items-center gap-3.5 rounded-2xl border border-white/35 bg-white/95 px-4 py-3 text-[#172B4D] shadow-[0_18px_40px_-14px_rgba(7,18,56,0.55)] backdrop-blur-md">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-xs">
              <Activity className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[#172C83]">
                <span className="live-dot h-2 w-2 rounded-full bg-[#10B981]" />
                Live Queue Desk
              </div>
              <div className="mt-0.5 text-[13.5px] font-bold text-[#172B4D]">
                Focused workspace for assigned doctors' queues
              </div>
            </div>
          </div>
          <p className="text-[13px] leading-relaxed text-white/85">
            Check in arriving patients, issue walk-in or phone tokens, manage OPD sessions and rooms, and coordinate waiting room displays in real time.
          </p>
        </div>
      }
      footer={
        <div className="text-center text-xs text-[#718096] lg:text-left">
          Forgot your password or need access to another doctor? Contact your Clinic Administrator.
        </div>
      }
    >
      {error && (
        <div
          className="mb-4 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800"
          role="alert"
          data-testid="alert-frontdesk-login-error"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="frontdesk-username" className="text-xs font-semibold text-[#172B4D]">
            Username
          </Label>
          <div className="relative">
            <UserRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              id="frontdesk-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. sunrise.desk1"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              className="h-11 rounded-xl border-[#D8E2F2] pl-9 font-mono text-sm"
              data-testid="input-frontdesk-login-username"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="frontdesk-password" className="text-xs font-semibold text-[#172B4D]">
            Password
          </Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#718096]" />
            <Input
              id="frontdesk-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your Front Desk password"
              autoComplete="current-password"
              className="h-11 rounded-xl border-[#D8E2F2] pl-9 pr-10 text-sm"
              data-testid="input-frontdesk-login-password"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[#718096] hover:text-[#172B4D]"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Checkbox
            id="frontdesk-remember-me"
            checked={rememberMe}
            onCheckedChange={(v) => setRememberMe(Boolean(v))}
          />
          <Label htmlFor="frontdesk-remember-me" className="cursor-pointer text-xs text-[#4A5975]">
            Keep me signed in on this device for 7 days
          </Label>
        </div>

        <Button
          type="submit"
          disabled={loading}
          className="h-11 w-full rounded-xl bg-gradient-to-r from-[#172C83] to-[#315CEB] text-sm font-bold text-white shadow-md hover:from-[#10235D] hover:to-[#172C83]"
          data-testid="button-frontdesk-login-submit"
        >
          {loading ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Signing in...
            </>
          ) : (
            'Sign In to Front Desk Portal'
          )}
        </Button>
      </form>
    </PortalSplitLayout>
  );
}
