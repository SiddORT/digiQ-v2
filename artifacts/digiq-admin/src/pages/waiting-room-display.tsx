import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearch } from 'wouter';
import {
  AlertCircle,
  Ban,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock,
  DoorOpen,
  Maximize2,
  Megaphone,
  Minimize2,
  OctagonX,
  PauseCircle,
  RefreshCw,
  Stethoscope,
  Tv,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { DigiQMark } from '@/components/brand-logo';
import {
  clinicApi,
  ClinicApiError,
  type DayOfWeek,
  type QueueSessionStatus,
  type WaitingRoomDisplayOpd,
  type WaitingRoomDisplayResponse,
  type WaitingRoomDisplayStatus,
} from '@/lib/clinic-api';
import { formatTime12h } from '@/lib/schedule-utils';
import { cn } from '@/lib/utils';
import {
  createWaitingRoomAudioEngine,
  isSpeechSynthesisSupported,
  loadWaitingRoomAudioPrefs,
  saveWaitingRoomAudioPrefs,
  type TokenAnnouncementItem,
  type WaitingRoomAudioEngine,
  type WaitingRoomAudioPrefs,
} from '@/lib/waiting-room-audio';

const DEFAULT_POLL_INTERVAL_MS = 5000;
const HIGHLIGHT_DURATION_MS = 6500;

const FULL_DAY_NAMES: Record<DayOfWeek, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
};

function formatLiveClock(now: Date): { time: string; period: string; dateLine: string } {
  const hours24 = now.getHours();
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  const mins = String(now.getMinutes()).padStart(2, '0');
  const secs = String(now.getSeconds()).padStart(2, '0');
  const dateLine = now.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  return {
    time: `${String(hours12).padStart(2, '0')}:${mins}:${secs}`,
    period,
    dateLine,
  };
}

function getStatusBadge(
  status: WaitingRoomDisplayStatus,
  sessionStatus?: QueueSessionStatus,
): {
  label: string;
  className: string;
  dotClass: string;
  pulse?: boolean;
} {
  switch (status) {
    case 'serving':
      return {
        label: 'Live',
        className: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
        dotClass: 'bg-emerald-500',
        pulse: true,
      };
    case 'active':
      return {
        label: 'Live',
        className: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
        dotClass: 'bg-emerald-500',
        pulse: true,
      };
    case 'paused':
      return {
        label: 'Paused',
        className: 'bg-amber-500/15 text-amber-800 border-amber-500/40',
        dotClass: 'bg-amber-500',
      };
    case 'not_started':
      return {
        label: 'Not Started',
        className: 'bg-sky-500/12 text-sky-800 border-sky-500/30',
        dotClass: 'bg-sky-500',
      };
    case 'ended':
      if (sessionStatus === 'stopped') {
        return {
          label: 'Queue Stopped',
          className: 'bg-rose-500/12 text-rose-700 border-rose-500/30',
          dotClass: 'bg-rose-500',
        };
      }
      return {
        label: 'Queue Ended',
        className: 'bg-slate-200 text-slate-700 border-slate-300',
        dotClass: 'bg-slate-500',
      };
    case 'unavailable':
      return {
        label: 'Doctor Unavailable',
        className: 'bg-rose-500/12 text-rose-700 border-rose-500/30',
        dotClass: 'bg-rose-500',
      };
  }
}

export default function WaitingRoomDisplayPage() {
  const params = useParams<{ slug: string }>();
  const search = useSearch();
  const queryBranch = useMemo(() => new URLSearchParams(search).get('branch'), [search]);
  const querySlot = useMemo(
    () => new URLSearchParams(search).get('slot')?.trim() || null,
    [search],
  );

  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(queryBranch);
  const [data, setData] = useState<WaitingRoomDisplayResponse | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<'live' | 'reconnecting'>('live');
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [highlightedKeys, setHighlightedKeys] = useState<Record<string, number>>({});
  const [audioPrefs, setAudioPrefs] = useState<WaitingRoomAudioPrefs>(() =>
    loadWaitingRoomAudioPrefs(),
  );
  const [isAnnouncing, setIsAnnouncing] = useState<boolean>(false);
  const speechSupported = useMemo(() => isSpeechSynthesisSupported(), []);

  const previousTokensRef = useRef<Map<string, string | null>>(new Map());
  const hasLoadedOnceRef = useRef(false);
  const highlightTimersRef = useRef<Map<string, number>>(new Map());
  const audioPrefsRef = useRef<WaitingRoomAudioPrefs>(audioPrefs);
  audioPrefsRef.current = audioPrefs;
  const audioEngineRef = useRef<WaitingRoomAudioEngine | null>(null);

  useEffect(() => {
    const engine = createWaitingRoomAudioEngine();
    audioEngineRef.current = engine;
    return () => {
      engine.dispose();
      audioEngineRef.current = null;
    };
  }, []);

  // If audio was previously unmuted in localStorage, unlock AudioContext on first user interaction
  useEffect(() => {
    if (!audioPrefs.soundEnabled) return;
    const handleUnlock = () => {
      void audioEngineRef.current?.unlock();
    };
    window.addEventListener('pointerdown', handleUnlock, { once: true });
    window.addEventListener('keydown', handleUnlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
    };
  }, [audioPrefs.soundEnabled]);

  useEffect(() => {
    setSelectedBranchId(queryBranch);
  }, [queryBranch]);

  // Live 1-second digital clock
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Update page title cleanly
  useEffect(() => {
    const prevTitle = document.title;
    if (data?.clinic.clinicName) {
      const branchSuffix = data.selectedBranch ? ` — ${data.selectedBranch.branchName}` : '';
      const slotSuffix = data.selectedSlot
        ? ` · ${data.selectedSlot.doctorName} (${data.selectedSlot.timeRangeDisplay})`
        : '';
      document.title = `${data.clinic.clinicName}${branchSuffix}${slotSuffix} · Waiting Room Display | DigiQ`;
    } else {
      document.title = 'Waiting Room Display | DigiQ';
    }
    return () => {
      document.title = prevTitle;
    };
  }, [data?.clinic.clinicName, data?.selectedBranch, data?.selectedSlot]);

  // Cleanup highlight timers on unmount
  useEffect(() => {
    const timers = highlightTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const triggerHighlight = useCallback((opdKey: string) => {
    const existing = highlightTimersRef.current.get(opdKey);
    if (existing) window.clearTimeout(existing);

    setHighlightedKeys((prev) => ({ ...prev, [opdKey]: Date.now() }));
    const timerId = window.setTimeout(() => {
      highlightTimersRef.current.delete(opdKey);
      setHighlightedKeys((prev) => {
        if (!(opdKey in prev)) return prev;
        const next = { ...prev };
        delete next[opdKey];
        return next;
      });
    }, HIGHLIGHT_DURATION_MS);
    highlightTimersRef.current.set(opdKey, timerId);
  }, []);

  const fetchDisplay = useCallback(
    async (opts?: { isInitial?: boolean; signal?: AbortSignal }) => {
      if (!params.slug) return;
      if (opts?.isInitial) {
        setInitialLoading(true);
        setFatalError(null);
      }

      try {
        const res = await clinicApi.getPublicWaitingRoomDisplay(
          params.slug,
          selectedBranchId,
          opts?.signal,
          querySlot,
        );
        if (opts?.signal?.aborted) return;

        // Detect newly called tokens across polls without triggering on first load
        const prevMap = previousTokensRef.current;
        const newlyCalled: TokenAnnouncementItem[] = [];
        if (hasLoadedOnceRef.current) {
          for (const opd of res.opds) {
            const prevCode = prevMap.get(opd.key) ?? null;
            const nextCode = opd.nowServing?.tokenCode ?? null;
            if (nextCode && nextCode !== prevCode) {
              triggerHighlight(opd.key);
              newlyCalled.push({
                tokenCode: nextCode,
                roomLabel: opd.roomName || opd.label || 'OPD Consultation',
              });
            }
          }
        }
        if (newlyCalled.length > 0 && audioPrefsRef.current.soundEnabled) {
          audioEngineRef.current?.announceTokens(newlyCalled, {
            voiceEnabled: audioPrefsRef.current.voiceEnabled,
            onSpeakingChange: setIsAnnouncing,
          });
        }
        const nextMap = new Map<string, string | null>();
        for (const opd of res.opds) {
          nextMap.set(opd.key, opd.nowServing?.tokenCode ?? null);
        }
        previousTokensRef.current = nextMap;
        hasLoadedOnceRef.current = true;

        setData(res);
        setFatalError(null);
        setConnectionState('live');
        setLastSyncedAt(new Date());
      } catch (err) {
        if (opts?.signal?.aborted) return;
        const isNotFound = err instanceof ClinicApiError && err.status === 404;
        if (isNotFound || !hasLoadedOnceRef.current) {
          setFatalError(
            err instanceof Error
              ? err.message
              : 'Unable to load the waiting room display.',
          );
        } else {
          // Keep existing TV cards on screen during transient network blips
          setConnectionState('reconnecting');
        }
      } finally {
        if (!opts?.signal?.aborted && opts?.isInitial) {
          setInitialLoading(false);
        }
      }
    },
    [params.slug, selectedBranchId, querySlot, triggerHighlight],
  );

  // Initial load + flicker-free polling loop
  useEffect(() => {
    hasLoadedOnceRef.current = false;
    previousTokensRef.current = new Map();
    const controller = new AbortController();
    fetchDisplay({ isInitial: true, signal: controller.signal });

    const intervalMs = Math.max(
      3000,
      (data?.refreshIntervalSeconds ?? 5) * 1000 || DEFAULT_POLL_INTERVAL_MS,
    );
    const pollId = window.setInterval(() => {
      fetchDisplay({ isInitial: false });
    }, intervalMs);

    return () => {
      controller.abort();
      window.clearInterval(pollId);
    };
  }, [params.slug, selectedBranchId, querySlot, fetchDisplay, data?.refreshIntervalSeconds]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked by iframe or browser policy
    }
  };

  const toggleAudioSound = async () => {
    const nextEnabled = !audioPrefs.soundEnabled;
    const nextPrefs: WaitingRoomAudioPrefs = {
      ...audioPrefs,
      soundEnabled: nextEnabled,
    };
    setAudioPrefs(nextPrefs);
    saveWaitingRoomAudioPrefs(nextPrefs);

    if (nextEnabled) {
      await audioEngineRef.current?.unlock();
      void audioEngineRef.current?.playChime();
    } else {
      audioEngineRef.current?.stopAll();
      setIsAnnouncing(false);
    }
  };

  const toggleVoiceAnnouncement = () => {
    const nextVoice = !audioPrefs.voiceEnabled;
    const nextPrefs: WaitingRoomAudioPrefs = {
      ...audioPrefs,
      voiceEnabled: nextVoice,
    };
    setAudioPrefs(nextPrefs);
    saveWaitingRoomAudioPrefs(nextPrefs);

    if (!nextVoice) {
      audioEngineRef.current?.stopSpeech();
      setIsAnnouncing(false);
    }
  };

  const isSingleSessionMode = Boolean(querySlot || data?.selectedSlot);

  // Visible OPDs for the TV board (in clinic-wide mode keep active/serving/paused/not_started;
  // in single-session mode keep the selected session visible even if stopped, ended, or unavailable)
  const visibleOpds = useMemo(() => {
    if (!data) return [];
    if (isSingleSessionMode) return data.opds;
    return data.opds.filter(
      (o) =>
        o.displayStatus === 'serving' ||
        o.displayStatus === 'active' ||
        o.displayStatus === 'paused' ||
        o.displayStatus === 'not_started',
    );
  }, [data, isSingleSessionMode]);

  const count = visibleOpds.length;
  const gridClass = useMemo(() => {
    if (count === 1) return 'grid-cols-1 max-w-3xl w-full mx-auto';
    if (count === 2) return 'grid-cols-1 lg:grid-cols-2 max-w-[1620px] w-full mx-auto';
    if (count === 3) return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 w-full';
    if (count === 4) return 'grid-cols-1 md:grid-cols-2 max-w-[1680px] w-full mx-auto';
    if (count <= 6) return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 w-full';
    return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 w-full';
  }, [count]);

  const tokenSizeClass = useMemo(() => {
    if (count === 1) return 'text-[clamp(2rem,7vw,5.5rem)]';
    if (count === 2) return 'text-[clamp(1.85rem,4.5vw,4.2rem)]';
    if (count === 3) return 'text-[clamp(1.75rem,3.2vw,3.2rem)]';
    if (count === 4) return 'text-[clamp(1.85rem,4.2vw,4rem)]';
    return 'text-[clamp(1.65rem,2.6vw,2.75rem)]';
  }, [count]);

  const clock = formatLiveClock(now);
  const showBranchBadgeOnCard = Boolean(
    data && data.clinic.clinicType === 'group' && !data.selectedBranch,
  );

  return (
    <div
      className="relative flex min-h-[100dvh] flex-col overflow-x-hidden bg-[#081230] text-white selection:bg-[#12BFD0]/30"
      data-testid="waiting-room-display-page"
    >
      {/* Subtle DigiQ ambient royal-blue / teal radial backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute -left-32 -top-32 h-[440px] w-[440px] rounded-full bg-[#315CEB]/22 blur-[120px]" />
        <div className="absolute -right-24 top-1/4 h-[380px] w-[380px] rounded-full bg-[#12BFD0]/16 blur-[120px]" />
        <div className="absolute bottom-0 left-1/3 h-[320px] w-[520px] rounded-full bg-[#087DE5]/14 blur-[130px]" />
      </div>

      {/* Top TV Header Bar */}
      <header className="relative z-10 border-b border-white/10 bg-[#0B173D]/90 px-5 py-4 backdrop-blur-md sm:px-8 lg:px-10">
        <div className="mx-auto flex max-w-[1880px] flex-wrap items-center justify-between gap-4">
          {/* Left: Clinic Identity */}
          <div className="flex min-w-0 items-center gap-3.5 sm:gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/15 sm:h-14 sm:w-14">
              <DigiQMark className="h-9 w-9 sm:h-10 sm:w-10" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1
                  className="truncate text-xl font-extrabold tracking-tight text-white sm:text-2xl lg:text-3xl"
                  data-testid="tv-clinic-name"
                >
                  {data?.clinic.clinicName ?? 'Waiting Room Display'}
                </h1>
                {data?.selectedBranch && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#12BFD0]/40 bg-[#12BFD0]/15 px-3 py-1 text-xs font-bold text-[#7CECF6] sm:text-sm"
                    data-testid="tv-branch-badge"
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    {data.selectedBranch.branchName}
                  </span>
                )}
                {data?.selectedSlot && (
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#5CA4FF]/45 bg-[#315CEB]/25 px-3 py-1 text-xs font-bold text-[#D9EAFF] sm:text-sm"
                    data-testid="tv-session-badge"
                  >
                    <Clock className="h-3.5 w-3.5 text-[#7CECF6]" />
                    <span>
                      {data.selectedSlot.doctorName} · {data.selectedSlot.timeRangeDisplay}
                      {data.selectedSlot.label ? ` (${data.selectedSlot.label})` : ''}
                    </span>
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-[#A9BCE2] sm:text-sm">
                <span className="inline-flex items-center gap-1.5">
                  <Tv className="h-3.5 w-3.5 text-[#12BFD0]" />
                  Live OPD Queue Display
                </span>
                {data?.clinic.city && (
                  <>
                    <span className="opacity-40">•</span>
                    <span>
                      {[data.selectedBranch?.city || data.clinic.city, data.clinic.state]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                  </>
                )}
                {data && data.summary.liveOpds > 0 && (
                  <>
                    <span className="opacity-40">•</span>
                    <span className="text-[#7CECF6]">
                      {data.summary.liveOpds} Live OPD{data.summary.liveOpds === 1 ? '' : 's'}
                    </span>
                  </>
                )}
                {data && data.summary.notStartedCount > 0 && (
                  <>
                    <span className="opacity-40">•</span>
                    <span className="text-sky-300">
                      {data.summary.notStartedCount} Not Started
                    </span>
                  </>
                )}
                {data && data.summary.totalWaiting > 0 && (
                  <>
                    <span className="opacity-40">•</span>
                    <span className="inline-flex items-center gap-1 text-white/90">
                      <Users className="h-3.5 w-3.5 text-[#5CA4FF]" />
                      {data.summary.totalWaiting} Waiting
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Right: Live Status, Optional Branch Picker (group all-view), Digital Clock, Fullscreen */}
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            {/* Connection Indicator */}
            <div
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold tracking-wide',
                connectionState === 'live'
                  ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                  : 'border-amber-400/45 bg-amber-500/18 text-amber-200',
              )}
              data-testid="tv-connection-status"
            >
              {connectionState === 'live' ? (
                <>
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  </span>
                  <Wifi className="h-3.5 w-3.5" />
                  <span>LIVE</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3.5 w-3.5 animate-pulse" />
                  <span>RECONNECTING…</span>
                </>
              )}
            </div>

            {/* Live Clock */}
            <div
              className="flex items-center gap-3 rounded-2xl border border-white/12 bg-white/[0.06] px-4 py-2"
              data-testid="tv-live-clock"
            >
              <Clock className="hidden h-5 w-5 text-[#12BFD0] sm:block" />
              <div className="text-right leading-tight">
                <div className="flex items-baseline justify-end gap-1.5 font-mono text-xl font-extrabold tabular-nums tracking-tight text-white sm:text-2xl">
                  <span>{clock.time}</span>
                  <span className="text-xs font-bold text-[#7CECF6] sm:text-sm">
                    {clock.period}
                  </span>
                </div>
                <div className="text-[11px] font-semibold text-[#A9BCE2] sm:text-xs">
                  {clock.dateLine}
                </div>
              </div>
            </div>

            {/* Audio Chime & Voice Announcement Controls */}
            <div className="flex items-center gap-2" data-testid="tv-audio-controls">
              <button
                type="button"
                onClick={toggleAudioSound}
                aria-pressed={audioPrefs.soundEnabled}
                title={
                  audioPrefs.soundEnabled
                    ? 'Mute token call chime and announcements'
                    : 'Unmute token call chime and announcements'
                }
                aria-label={
                  audioPrefs.soundEnabled
                    ? 'Mute token call audio'
                    : 'Unmute token call audio'
                }
                className={cn(
                  'inline-flex h-11 items-center gap-2 rounded-2xl border px-3.5 text-xs font-bold tracking-wide transition-colors focus:outline-none focus:ring-2 focus:ring-[#12BFD0] sm:text-sm',
                  audioPrefs.soundEnabled
                    ? 'border-[#12BFD0]/45 bg-[#12BFD0]/15 text-[#7CECF6] hover:bg-[#12BFD0]/25'
                    : 'border-white/15 bg-white/[0.08] text-white/85 hover:bg-white/[0.16]',
                  isAnnouncing && audioPrefs.soundEnabled && 'tv-audio-announcing',
                )}
                data-testid="button-tv-audio-toggle"
              >
                {audioPrefs.soundEnabled ? (
                  <Volume2 className="h-4 w-4 shrink-0" />
                ) : (
                  <VolumeX className="h-4 w-4 shrink-0 text-[#A9BCE2]" />
                )}
                <span>{audioPrefs.soundEnabled ? 'Sound On' : 'Sound Off'}</span>
              </button>

              {audioPrefs.soundEnabled && speechSupported && (
                <button
                  type="button"
                  onClick={toggleVoiceAnnouncement}
                  aria-pressed={audioPrefs.voiceEnabled}
                  title={
                    audioPrefs.voiceEnabled
                      ? 'Voice announcements enabled (click for chime only)'
                      : 'Chime only (click to enable voice announcements)'
                  }
                  aria-label={
                    audioPrefs.voiceEnabled
                      ? 'Disable voice announcements'
                      : 'Enable voice announcements'
                  }
                  className={cn(
                    'inline-flex h-11 items-center gap-1.5 rounded-2xl border px-3 text-xs font-bold tracking-wide transition-colors focus:outline-none focus:ring-2 focus:ring-[#12BFD0]',
                    audioPrefs.voiceEnabled
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-white/15 bg-white/[0.06] text-[#A9BCE2] hover:bg-white/[0.14]',
                  )}
                  data-testid="button-tv-voice-toggle"
                >
                  <Megaphone className="h-3.5 w-3.5 shrink-0" />
                  <span>{audioPrefs.voiceEnabled ? 'Voice On' : 'Chime Only'}</span>
                </button>
              )}
            </div>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-white/15 bg-white/[0.08] text-white transition-colors hover:bg-white/[0.16] focus:outline-none focus:ring-2 focus:ring-[#12BFD0]"
              data-testid="button-tv-fullscreen"
            >
              {isFullscreen ? (
                <Minimize2 className="h-5 w-5" />
              ) : (
                <Maximize2 className="h-5 w-5" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Waiting Room Board */}
      <main className="relative z-10 flex flex-1 flex-col justify-center px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
        <div className="mx-auto w-full max-w-[1880px]">
          {initialLoading ? (
            <div
              className="flex flex-col items-center justify-center py-24 text-center"
              data-testid="tv-loading-state"
            >
              <div className="flex h-16 w-16 items-center justify-center rounded-3xl border border-white/15 bg-white/[0.07]">
                <RefreshCw className="h-8 w-8 animate-spin text-[#12BFD0]" />
              </div>
              <p className="mt-5 text-lg font-bold text-white">
                Connecting to Live OPD Queues…
              </p>
              <p className="mt-1 text-sm text-[#A9BCE2]">
                Fetching active consultation rooms and token numbers.
              </p>
            </div>
          ) : fatalError ? (
            <div
              className="mx-auto max-w-xl rounded-3xl border border-rose-400/30 bg-[#121F4B]/90 p-8 text-center shadow-2xl"
              data-testid="tv-error-state"
            >
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/20 text-rose-300">
                <AlertCircle className="h-7 w-7" />
              </div>
              <h2 className="mt-4 text-2xl font-extrabold text-white">
                Waiting Room Display Unavailable
              </h2>
              <p className="mt-2 text-sm text-[#BFD0EE]">{fatalError}</p>
              <button
                type="button"
                onClick={() => fetchDisplay({ isInitial: true })}
                className="mt-6 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#315CEB] to-[#087DE5] px-5 py-2.5 text-sm font-bold text-white shadow-lg transition hover:opacity-95"
                data-testid="button-tv-retry"
              >
                <RefreshCw className="h-4 w-4" />
                Retry Connection
              </button>
            </div>
          ) : visibleOpds.length === 0 ? (
            data?.selectedSlot && !data.selectedSlot.isScheduledToday ? (
              <div
                className="mx-auto max-w-2xl rounded-3xl border border-white/15 bg-white/[0.06] px-8 py-14 text-center shadow-2xl backdrop-blur-md sm:px-12"
                data-testid="tv-session-not-today"
              >
                <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#315CEB]/30 to-[#12BFD0]/25 ring-1 ring-white/20">
                  <CalendarClock className="h-10 w-10 text-[#7CECF6]" />
                </div>
                <h2 className="mt-6 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                  This OPD Session Is Not Scheduled Today
                </h2>
                <p className="mx-auto mt-3 max-w-lg text-base leading-relaxed text-[#BFD0EE]">
                  <span className="font-bold text-white">{data.selectedSlot.doctorName}</span>
                  {data.selectedSlot.label ? ` (${data.selectedSlot.label})` : ''} is scheduled on{' '}
                  <span className="font-bold text-[#7CECF6]">
                    {FULL_DAY_NAMES[data.selectedSlot.dayOfWeek] ?? data.selectedSlot.dayOfWeek}s
                  </span>{' '}
                  from{' '}
                  <span className="font-bold text-white">
                    {data.selectedSlot.timeRangeDisplay}
                  </span>
                  {data.selectedSlot.roomName ? ` in ${data.selectedSlot.roomName}` : ''}.
                </p>
                <div className="mt-8 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-4 py-2 text-xs font-semibold text-[#A9BCE2]">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  Today is {FULL_DAY_NAMES[data.dayOfWeek] ?? data.dayOfWeek} · Auto-refreshing every{' '}
                  {data.refreshIntervalSeconds ?? 5} seconds
                </div>
              </div>
            ) : (
              <div
                className="mx-auto max-w-2xl rounded-3xl border border-white/15 bg-white/[0.06] px-8 py-14 text-center shadow-2xl backdrop-blur-md sm:px-12"
                data-testid="tv-empty-state"
              >
                <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#315CEB]/30 to-[#12BFD0]/25 ring-1 ring-white/20">
                  <Stethoscope className="h-10 w-10 text-[#7CECF6]" />
                </div>
                <h2 className="mt-6 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                  {data && data.opds.length > 0
                    ? 'All OPDs for Today Have Concluded'
                    : 'No OPDs Are Currently Running'}
                </h2>
                <p className="mx-auto mt-3 max-w-lg text-base leading-relaxed text-[#BFD0EE]">
                  {data && data.opds.length > 0
                    ? 'Today’s scheduled consultations have finished. Please check with the reception desk for upcoming timings.'
                    : 'There are no active OPD sessions running at the moment. This display updates automatically as soon as a consultation room opens.'}
                </p>
                <div className="mt-8 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-4 py-2 text-xs font-semibold text-[#A9BCE2]">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" />
                  Auto-refreshing every {data?.refreshIntervalSeconds ?? 5} seconds
                </div>
              </div>
            )
          ) : (
            <div
              className={cn('grid gap-5 lg:gap-6', gridClass)}
              data-testid="tv-opd-grid"
            >
              {visibleOpds.map((opd) => (
                <OpdDisplayCard
                  key={opd.key}
                  opd={opd}
                  tokenSizeClass={tokenSizeClass}
                  isHighlighted={Boolean(highlightedKeys[opd.key])}
                  showBranchBadge={showBranchBadgeOnCard}
                  compact={count >= 5}
                />
              ))}
            </div>
          )}
        </div>
      </main>

      {/* Subtle Footer Ticker */}
      <footer className="relative z-10 border-t border-white/10 bg-[#07102B]/90 px-5 py-3 text-xs text-[#9BB0D8] sm:px-8 lg:px-10">
        <div className="mx-auto flex max-w-[1880px] flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-white/85">
            <span className="inline-block h-2 w-2 rounded-full bg-[#12BFD0]" />
            <span>
              Please keep your token code ready and proceed to the assigned OPD room when called.
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-medium text-[#8FA5CE]">
            {lastSyncedAt && (
              <span>
                Updated {lastSyncedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
            )}
            <span className="opacity-40">•</span>
            <span className="font-bold tracking-wide text-white/80">
              Powered by DigiQ · Know. Plan. Arrive. Consult.
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

function OpdDisplayCard({
  opd,
  tokenSizeClass,
  isHighlighted,
  showBranchBadge,
  compact,
}: {
  opd: WaitingRoomDisplayOpd;
  tokenSizeClass: string;
  isHighlighted: boolean;
  showBranchBadge: boolean;
  compact: boolean;
}) {
  const statusBadge = getStatusBadge(opd.displayStatus, opd.sessionStatus);
  const isServing = opd.displayStatus === 'serving' && Boolean(opd.nowServing);
  const isPaused = opd.displayStatus === 'paused';
  const isNotStarted = opd.displayStatus === 'not_started';
  const isUnavailable = opd.displayStatus === 'unavailable';
  const isStopped = opd.displayStatus === 'ended' && opd.sessionStatus === 'stopped';
  const isEnded = opd.displayStatus === 'ended' && opd.sessionStatus !== 'stopped';
  const isStarted = Boolean(opd.isStarted || opd.startedAt || isServing);
  const lateStartMinutes = opd.lateStartMinutes ?? 0;
  const hasLateStart = isStarted && lateStartMinutes > 0;

  const roomLabel = opd.roomName || opd.label || 'OPD Consultation';

  return (
    <article
      className={cn(
        'flex flex-col justify-between overflow-hidden rounded-3xl border-2 bg-white text-[#10235D] shadow-[0_22px_50px_-18px_rgba(4,12,38,0.65)] transition-all duration-300',
        isHighlighted
          ? 'tv-token-called-card border-[#12BFD0] ring-4 ring-[#12BFD0]/35'
          : isUnavailable || isStopped
            ? 'border-rose-300/90'
            : isEnded
              ? 'border-slate-300/90'
              : isPaused
                ? 'border-amber-400/90'
                : isServing
                  ? 'border-[#315CEB]/55'
                  : isNotStarted
                    ? 'border-sky-300/80'
                    : 'border-white/90',
      )}
      data-testid={`tv-opd-card-${opd.slotId}`}
    >
      {/* Top Room & Doctor Header */}
      <div className={cn('px-5 pt-5 sm:px-6 sm:pt-6', compact && 'px-4 pt-4')}>
        <div className="flex items-start justify-between gap-2">
          {/* Room Pill + optional floor */}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span
              className="inline-flex max-w-full items-center gap-1.5 rounded-xl bg-[#172C83] px-3 py-1.5 text-sm font-extrabold tracking-wide text-white shadow-sm"
              data-testid={`tv-opd-room-${opd.slotId}`}
            >
              <DoorOpen className="h-4 w-4 shrink-0 text-[#12BFD0]" />
              <span className="truncate">{roomLabel}</span>
              {opd.roomCode && opd.roomCode !== opd.roomName && (
                <span className="shrink-0 rounded-md bg-white/15 px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#9BF4FC]">
                  {opd.roomCode}
                </span>
              )}
            </span>
            {opd.floorOrWing && (
              <span className="rounded-lg border border-[#D7E3F7] bg-[#F2F6FD] px-2 py-1 text-[11px] font-bold text-[#4A5975]">
                {opd.floorOrWing}
              </span>
            )}
          </div>

          {/* Session Status Pill */}
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-extrabold uppercase tracking-wider',
              statusBadge.className,
            )}
            data-testid={`tv-opd-status-${opd.slotId}`}
          >
            <span
              className={cn(
                'h-2 w-2 rounded-full',
                statusBadge.dotClass,
                statusBadge.pulse && 'animate-pulse',
              )}
            />
            {statusBadge.label}
          </span>
        </div>

        {/* Doctor Name & Specialization */}
        <div className={cn('mt-3.5', compact && 'mt-2.5')}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              className={cn(
                'font-extrabold leading-tight tracking-tight text-[#10235D]',
                compact ? 'text-xl sm:text-2xl' : 'text-2xl sm:text-[1.75rem]',
              )}
              data-testid={`tv-opd-doctor-${opd.slotId}`}
            >
              {opd.doctorName}
            </h2>
            {showBranchBadge && opd.branchName && (
              <span className="inline-flex items-center gap-1 rounded-lg bg-[#EAF3FF] px-2.5 py-0.5 text-xs font-bold text-[#315CEB]">
                <Building2 className="h-3 w-3" />
                {opd.branchName}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-sm font-semibold text-[#526586]">
            <span>{opd.specialization}</span>
            <span className="text-[#CBD5E1]">•</span>
            <span className="text-xs font-bold text-[#315CEB] sm:text-sm">
              {opd.timeRangeDisplay}
            </span>
          </div>
          {(hasLateStart || (isStarted && opd.startedAtDisplay)) && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {hasLateStart && (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-extrabold text-amber-900"
                  data-testid={`tv-opd-late-start-${opd.slotId}`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>Delayed · Started {lateStartMinutes} min late</span>
                </span>
              )}
              {isStarted && opd.startedAtDisplay && (
                <span
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-800"
                  data-testid={`tv-opd-started-at-${opd.slotId}`}
                >
                  Started at {opd.startedAtDisplay}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Hero Now Serving Callout */}
      <div className={cn('px-5 py-4 sm:px-6 sm:py-5', compact && 'px-4 py-3.5')}>
        <div
          className={cn(
            'relative overflow-hidden rounded-2xl px-5 py-6 text-center transition-colors sm:py-7',
            compact && 'py-5',
            isServing
              ? isHighlighted
                ? 'bg-gradient-to-br from-[#0F2C8C] via-[#1B57DF] to-[#0B9EB0] text-white shadow-inner'
                : 'bg-gradient-to-br from-[#0F1F5C] via-[#172C83] to-[#1245A8] text-white shadow-inner'
              : isUnavailable || isStopped
                ? 'border border-rose-200 bg-rose-50 text-rose-950'
                : isEnded
                  ? 'border border-slate-200 bg-slate-100 text-slate-800'
                  : isPaused
                    ? 'border border-amber-300 bg-amber-50 text-amber-950'
                    : isNotStarted
                      ? 'border border-sky-200 bg-sky-50/75 text-[#172C83]'
                      : 'border border-[#DCE6F7] bg-[#F4F8FF] text-[#172C83]',
          )}
          data-testid={`tv-now-serving-${opd.slotId}`}
        >
          <div className="flex items-center justify-center gap-2">
            <span
              className={cn(
                'text-xs font-extrabold uppercase tracking-[0.2em] sm:text-sm',
                isServing
                  ? 'text-[#7CECF6]'
                  : isUnavailable || isStopped
                    ? 'text-rose-700'
                    : isEnded
                      ? 'text-slate-600'
                      : isPaused
                        ? 'text-amber-700'
                        : isNotStarted
                          ? 'text-sky-700'
                          : 'text-[#526586]',
              )}
            >
              {isUnavailable
                ? 'Doctor Unavailable'
                : isStopped
                  ? 'Queue Stopped'
                  : isEnded
                    ? 'Queue Ended'
                    : isPaused
                      ? 'OPD Temporarily Paused'
                      : isNotStarted
                        ? 'Queue Not Started'
                        : 'Now Serving'}
            </span>
            {isHighlighted && isServing && (
              <span
                className="rounded-full bg-[#12BFD0] px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-[#081230] shadow-sm"
                data-testid={`tv-just-called-${opd.slotId}`}
              >
                Just Called
              </span>
            )}
          </div>

          {isServing && opd.nowServing ? (
            <div
              className={cn(
                'mt-2.5 break-all font-mono font-black leading-none tracking-tight tabular-nums text-white drop-shadow-[0_4px_14px_rgba(4,12,38,0.35)] sm:break-normal sm:whitespace-nowrap',
                tokenSizeClass,
              )}
              data-testid={`tv-now-serving-code-${opd.slotId}`}
            >
              {opd.nowServing.tokenCode}
            </div>
          ) : isUnavailable ? (
            <div className="mt-2.5 flex flex-col items-center" data-testid={`tv-status-callout-${opd.slotId}`}>
              <Ban className="h-9 w-9 text-rose-600" />
              <p className="mt-1.5 text-lg font-extrabold text-rose-950 sm:text-xl">
                {opd.statusReason || 'The doctor is unavailable for this OPD session'}
              </p>
              <p className="mt-1 text-xs font-semibold text-rose-700 sm:text-sm">
                Please check with the reception desk for assistance
              </p>
            </div>
          ) : isStopped ? (
            <div className="mt-2.5 flex flex-col items-center" data-testid={`tv-status-callout-${opd.slotId}`}>
              <OctagonX className="h-9 w-9 text-rose-600" />
              <p className="mt-1.5 text-lg font-extrabold text-rose-950 sm:text-xl">
                {opd.statusReason || 'This OPD queue has been stopped'}
              </p>
              <p className="mt-1 text-xs font-semibold text-rose-700 sm:text-sm">
                Please check with the reception desk for further updates
              </p>
            </div>
          ) : isEnded ? (
            <div className="mt-2.5 flex flex-col items-center" data-testid={`tv-status-callout-${opd.slotId}`}>
              <CheckCircle2 className="h-9 w-9 text-slate-500" />
              <p className="mt-1.5 text-lg font-extrabold text-slate-800 sm:text-xl">
                {opd.statusReason || 'This OPD session has concluded for today'}
              </p>
              <p className="mt-1 text-xs font-semibold text-slate-600 sm:text-sm">
                Please check with the reception desk for upcoming timings
              </p>
            </div>
          ) : isPaused ? (
            <div className="mt-2.5 flex flex-col items-center">
              <PauseCircle className="h-9 w-9 text-amber-600" />
              <p className="mt-1.5 text-lg font-extrabold text-amber-950 sm:text-xl">
                {opd.statusReason || 'Resuming shortly — please wait in the lobby'}
              </p>
            </div>
          ) : isNotStarted ? (
            <div className="mt-2.5">
              <div className="font-mono text-2xl font-extrabold text-[#172C83] sm:text-3xl">
                {opd.windowState === 'upcoming'
                  ? `Starts at ${formatTime12h(opd.startTime)}`
                  : 'Waiting to Start'}
              </div>
              <p className="mt-1 text-xs font-semibold text-[#5F6F86] sm:text-sm">
                {opd.windowState === 'upcoming'
                  ? 'OPD has not started yet — please wait in the lobby'
                  : `Scheduled for ${formatTime12h(opd.startTime)} · Queue will begin shortly`}
              </p>
            </div>
          ) : (
            <div className="mt-2.5">
              <div className="font-mono text-3xl font-extrabold tracking-wide text-[#315CEB] sm:text-4xl">
                — —
              </div>
              <p className="mt-1 text-xs font-semibold text-[#5F6F86] sm:text-sm">
                Waiting for next token to be called
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Next Up Queue Strip */}
      <div
        className={cn(
          'border-t border-[#E4ECF8] bg-[#F8FAFE] px-5 py-4 sm:px-6',
          compact && 'px-4 py-3',
        )}
        data-testid={`tv-next-up-${opd.slotId}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-extrabold uppercase tracking-[0.14em] text-[#526586]">
            Next Up
          </span>
          <span className="text-xs font-bold text-[#172C83]">
            {opd.waitingCount} waiting
            {opd.arrivedCount > 0 ? ` · ${opd.arrivedCount} arrived` : ''}
          </span>
        </div>

        {opd.nextUp.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {opd.nextUp.map((token, idx) => (
              <span
                key={token.tokenCode}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 font-mono font-extrabold tabular-nums',
                  compact ? 'text-base' : 'text-lg sm:text-xl',
                  idx === 0
                    ? 'border-[#315CEB]/55 bg-[#EAF3FF] text-[#172C83] shadow-xs'
                    : 'border-[#DCE6F7] bg-white text-[#2B3F66]',
                )}
                data-testid={`tv-next-token-${opd.slotId}-${idx}`}
              >
                {token.arrived && (
                  <span
                    className="h-2 w-2 rounded-full bg-emerald-500"
                    title="Arrived at clinic"
                  />
                )}
                {token.tokenCode}
              </span>
            ))}
            {opd.waitingCount > opd.nextUp.length && (
              <span className="rounded-xl bg-[#EAF1FB] px-2.5 py-1.5 text-xs font-bold text-[#4A5975]">
                +{opd.waitingCount - opd.nextUp.length} more
              </span>
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm font-medium text-[#718096]">
            No tokens waiting in queue
          </p>
        )}
      </div>
    </article>
  );
}
