import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Building2,
  Calendar,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  MapPin,
  QrCode,
  Sparkles,
  Stethoscope,
  Tv,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDoctorName } from '@/lib/doctor-name';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  buildWaitingRoomDisplayUrls,
  type ClinicBranch,
  type ClinicDoctor,
  type ClinicProfile,
} from '@/lib/clinic-api';
import { slugifyFilename } from '@/lib/schedule-utils';
import { DigiQMark } from '@/components/brand-logo';

interface ClinicQrCardProps {
  clinic: ClinicProfile;
  branches: ClinicBranch[];
  doctors: ClinicDoctor[];
  activeDoctorCount: number;
  lockedDoctor?: ClinicDoctor | null;
  initialDoctorId?: string | null;
  lockedBranch?: ClinicBranch | null;
}

type PosterTheme = 'navy' | 'light';
type QrTargetMode = 'clinic' | 'doctor';

const DEFAULT_CLINIC_PROMPT =
  'Scan to view doctors, book an appointment & join the live queue';
const DEFAULT_DOCTOR_PROMPT =
  'Scan to view weekly slots, live availability & book with this doctor';

function formatAddress(
  clinic: ClinicProfile,
  branch: ClinicBranch | null,
): string | null {
  if (branch) {
    const parts = [
      branch.addressLine1,
      branch.addressLine2,
      branch.city,
      branch.state,
      branch.pincode,
    ].filter(Boolean);
    return parts.length ? parts.join(', ') : null;
  }
  const parts = [
    clinic.addressLine1,
    clinic.addressLine2,
    clinic.city,
    clinic.state,
    clinic.pincode,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function wrapCanvasUrl(
  ctx: CanvasRenderingContext2D,
  url: string,
  maxWidth: number,
): string[] {
  if (!url) return [];
  if (ctx.measureText(url).width <= maxWidth) return [url];

  const tokens = url.split(/(?<=[/?&=\-_])/);
  const lines: string[] = [];
  let current = '';

  const pushLongSegment = (segment: string) => {
    let chunk = current;
    for (const ch of segment) {
      const test = chunk + ch;
      if (ctx.measureText(test).width > maxWidth && chunk) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = test;
      }
    }
    current = chunk;
  };

  for (const token of tokens) {
    const test = current + token;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else if (!current) {
      pushLongSegment(token);
    } else {
      lines.push(current);
      current = '';
      if (ctx.measureText(token).width <= maxWidth) {
        current = token;
      } else {
        pushLongSegment(token);
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function ClinicQrCard({
  clinic,
  branches,
  doctors,
  activeDoctorCount,
  lockedDoctor = null,
  initialDoctorId = null,
  lockedBranch = null,
}: ClinicQrCardProps) {
  const [targetMode, setTargetMode] = useState<QrTargetMode>(
    lockedDoctor || initialDoctorId ? 'doctor' : 'clinic',
  );
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>(
    lockedDoctor?.id || initialDoctorId || doctors[0]?.id || '',
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    lockedBranch ? lockedBranch.id : 'all',
  );
  const [selectedDoctorBranchId, setSelectedDoctorBranchId] = useState<string>(
    lockedBranch ? lockedBranch.id : '',
  );
  const [theme, setTheme] = useState<PosterTheme>('navy');
  const [showAddress, setShowAddress] = useState(true);
  const [scanPrompt, setScanPrompt] = useState(
    lockedDoctor || initialDoctorId ? DEFAULT_DOCTOR_PROMPT : DEFAULT_CLINIC_PROMPT,
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [copiedTv, setCopiedTv] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (lockedBranch) {
      setSelectedBranchId(lockedBranch.id);
      setSelectedDoctorBranchId(lockedBranch.id);
    }
  }, [lockedBranch]);

  useEffect(() => {
    if (lockedDoctor) {
      setTargetMode('doctor');
      setSelectedDoctorId(lockedDoctor.id);
      setScanPrompt(DEFAULT_DOCTOR_PROMPT);
    }
  }, [lockedDoctor]);

  useEffect(() => {
    if (!lockedDoctor && initialDoctorId) {
      setTargetMode('doctor');
      setSelectedDoctorId(initialDoctorId);
      setScanPrompt((prev) =>
        prev === DEFAULT_CLINIC_PROMPT ? DEFAULT_DOCTOR_PROMPT : prev,
      );
    }
  }, [initialDoctorId, lockedDoctor]);

  useEffect(() => {
    if (targetMode === 'doctor' && !selectedDoctorId && doctors.length > 0) {
      setSelectedDoctorId(doctors[0].id);
    }
  }, [targetMode, selectedDoctorId, doctors]);

  const activeDoctor = useMemo(() => {
    if (lockedDoctor) return lockedDoctor;
    if (targetMode !== 'doctor') return null;
    return doctors.find((d) => d.id === selectedDoctorId) ?? doctors[0] ?? null;
  }, [lockedDoctor, targetMode, doctors, selectedDoctorId]);

  const isDoctorMode = Boolean(activeDoctor) && (Boolean(lockedDoctor) || targetMode === 'doctor');

  const doctorMappedBranches = useMemo(() => {
    if (!activeDoctor) return [];
    const mappedIds = new Set(
      (activeDoctor.branchMappings || []).map((m) => m.branchId),
    );
    if (mappedIds.size > 0) {
      return branches.filter((b) => mappedIds.has(b.id));
    }
    if (activeDoctor.branchId) {
      return branches.filter((b) => b.id === activeDoctor.branchId);
    }
    return [];
  }, [activeDoctor, branches]);

  useEffect(() => {
    if (lockedBranch) {
      setSelectedDoctorBranchId(lockedBranch.id);
      return;
    }
    if (isDoctorMode && doctorMappedBranches.length > 0) {
      const stillValid = doctorMappedBranches.some((b) => b.id === selectedDoctorBranchId);
      if (!stillValid) {
        setSelectedDoctorBranchId(doctorMappedBranches[0].id);
      }
    } else if (isDoctorMode) {
      setSelectedDoctorBranchId('');
    }
  }, [lockedBranch, isDoctorMode, doctorMappedBranches, selectedDoctorBranchId]);

  const selectedBranch = useMemo(() => {
    if (lockedBranch) return lockedBranch;
    if (isDoctorMode) {
      if (selectedDoctorBranchId) {
        return (
          doctorMappedBranches.find((b) => b.id === selectedDoctorBranchId) ??
          branches.find((b) => b.id === selectedDoctorBranchId) ??
          null
        );
      }
      if (doctorMappedBranches.length > 0) return doctorMappedBranches[0];
      if (activeDoctor?.branchId) {
        return branches.find((b) => b.id === activeDoctor.branchId) ?? null;
      }
      return null;
    }
    return branches.find((b) => b.id === selectedBranchId) ?? null;
  }, [lockedBranch, branches, doctorMappedBranches, selectedBranchId, selectedDoctorBranchId, isDoctorMode, activeDoctor]);

  const shareUrl = useMemo(() => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://app.digi-q.in';
    const basePrefix = import.meta.env.BASE_URL.replace(/\/$/, '');
    if (isDoctorMode && activeDoctor) {
      const docPath = `${basePrefix}/c/${clinic.slug}/doctors/${encodeURIComponent(activeDoctor.id)}`;
      if (selectedBranch) {
        return `${origin}${docPath}?branch=${encodeURIComponent(selectedBranch.id)}`;
      }
      return `${origin}${docPath}`;
    }
    const path = `${basePrefix}/c/${clinic.slug}`;
    if (selectedBranch) {
      return `${origin}${path}?branch=${encodeURIComponent(selectedBranch.id)}`;
    }
    return `${origin}${path}`;
  }, [clinic.slug, selectedBranch, isDoctorMode, activeDoctor]);

  const publicRelativeHref =
    isDoctorMode && activeDoctor
      ? `${import.meta.env.BASE_URL}c/${clinic.slug}/doctors/${encodeURIComponent(activeDoctor.id)}${selectedBranch ? `?branch=${encodeURIComponent(selectedBranch.id)}` : ''}`
      : selectedBranch
        ? `${import.meta.env.BASE_URL}c/${clinic.slug}?branch=${encodeURIComponent(selectedBranch.id)}`
        : `${import.meta.env.BASE_URL}c/${clinic.slug}`;

  const addressText = useMemo(
    () => formatAddress(clinic, selectedBranch),
    [clinic, selectedBranch],
  );

  function handleSwitchMode(nextMode: QrTargetMode) {
    setTargetMode(nextMode);
    if (nextMode === 'doctor') {
      if (!selectedDoctorId && doctors.length > 0) {
        setSelectedDoctorId(doctors[0].id);
      }
      if (scanPrompt === DEFAULT_CLINIC_PROMPT) {
        setScanPrompt(DEFAULT_DOCTOR_PROMPT);
      }
    } else if (scanPrompt === DEFAULT_DOCTOR_PROMPT) {
      setScanPrompt(DEFAULT_CLINIC_PROMPT);
    }
  }

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(shareUrl, {
      errorCorrectionLevel: 'H',
      margin: 2,
      width: 560,
      color: {
        dark: '#10235D',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [shareUrl]);

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  }

  function buildDownloadBaseName(): string {
    if (isDoctorMode && activeDoctor) {
      return `${clinic.slug}-${slugifyFilename(formatDoctorName(activeDoctor))}-digiq-qr`;
    }
    const suffix = selectedBranch?.branchCode
      ? `-${selectedBranch.branchCode.toLowerCase()}`
      : '';
    return `${clinic.slug}${suffix}-digiq-qr`;
  }

  async function handleDownloadSvg() {
    const svg = await QRCode.toString(shareUrl, {
      type: 'svg',
      errorCorrectionLevel: 'H',
      margin: 2,
      width: 512,
      color: {
        dark: '#10235D',
        light: '#FFFFFF',
      },
    });
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${buildDownloadBaseName()}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadPosterPng() {
    if (!qrDataUrl) return;
    setDownloading(true);
    try {
      const width = 1080;
      const cardX = 72;
      const cardY = 84;
      const cardW = width - 144;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = 1440;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Pre-measure wrapped full destination URL so the poster expands cleanly for long URLs
      const urlFont = '700 20px ui-monospace, SFMono-Regular, Menlo, monospace';
      const urlLineHeight = 28;
      const urlPadY = 20;
      const urlMaxBoxW = cardW - 96;
      const urlMaxTextW = urlMaxBoxW - 48;
      ctx.font = urlFont;
      const urlLines = wrapCanvasUrl(ctx, shareUrl, urlMaxTextW);
      const urlBoxH = Math.max(56, urlLines.length * urlLineHeight + urlPadY * 2);
      const extraUrlHeight = Math.max(0, urlLines.length - 2) * urlLineHeight;

      const height = 1440 + extraUrlHeight;
      canvas.height = height;
      const cardH = height - 168;

      const isNavy = theme === 'navy';

      // Background
      if (isNavy) {
        const bgGrad = ctx.createLinearGradient(0, 0, width, height);
        bgGrad.addColorStop(0, '#0E1F58');
        bgGrad.addColorStop(0.55, '#172C83');
        bgGrad.addColorStop(1, '#087DE5');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, width, height);
      } else {
        ctx.fillStyle = '#F4F7FC';
        ctx.fillRect(0, 0, width, height);
        const topGrad = ctx.createLinearGradient(0, 0, width, 0);
        topGrad.addColorStop(0, '#172C83');
        topGrad.addColorStop(0.55, '#315CEB');
        topGrad.addColorStop(1, '#12BFD0');
        ctx.fillStyle = topGrad;
        ctx.fillRect(0, 0, width, 24);
      }

      // Main card container
      ctx.save();
      roundRectPath(ctx, cardX, cardY, cardW, cardH, 40);
      ctx.fillStyle = isNavy ? 'rgba(255,255,255,0.97)' : '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = isNavy ? 'rgba(255,255,255,0.35)' : '#DCE6F7';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();

      // Header band inside card
      ctx.save();
      roundRectPath(ctx, cardX, cardY, cardW, 200, 40);
      ctx.clip();
      const headGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + 200);
      headGrad.addColorStop(0, '#172C83');
      headGrad.addColorStop(0.6, '#315CEB');
      headGrad.addColorStop(1, '#087DE5');
      ctx.fillStyle = headGrad;
      ctx.fillRect(cardX, cardY, cardW, 200);
      ctx.restore();

      // DigiQ Header Brand text
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.font = '800 54px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText('DigiQ', width / 2, cardY + 92);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '600 22px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText('KNOW. PLAN. ARRIVE. CONSULT.', width / 2, cardY + 142);

      let cursorY = cardY + 275;

      if (isDoctorMode && activeDoctor) {
        // Doctor Name
        ctx.fillStyle = '#172B4D';
        ctx.font = '800 46px Inter, system-ui, -apple-system, sans-serif';
        const docLines = wrapCanvasText(ctx, formatDoctorName(activeDoctor), cardW - 120).slice(0, 2);
        for (const line of docLines) {
          ctx.fillText(line, width / 2, cursorY);
          cursorY += 54;
        }

        // Specialization + Qualification pill
        const specLabel = activeDoctor.qualification
          ? `${activeDoctor.specialization} · ${activeDoctor.qualification}`
          : activeDoctor.specialization;
        ctx.font = '700 24px Inter, system-ui, -apple-system, sans-serif';
        const pillW = Math.min(cardW - 140, ctx.measureText(specLabel).width + 64);
        const pillX = (width - pillW) / 2;
        const pillY = cursorY - 14;
        roundRectPath(ctx, pillX, pillY, pillW, 46, 23);
        ctx.fillStyle = '#EAF3FF';
        ctx.fill();
        ctx.fillStyle = '#172C83';
        ctx.fillText(specLabel, width / 2, pillY + 31);
        cursorY += 54;

        // Clinic name subline
        ctx.fillStyle = '#4A5975';
        ctx.font = '600 24px Inter, system-ui, -apple-system, sans-serif';
        const clinicSub = selectedBranch
          ? `${clinic.clinicName} — ${selectedBranch.branchName}`
          : clinic.clinicName;
        ctx.fillText(clinicSub, width / 2, cursorY);
        cursorY += 28;
      } else {
        // Clinic Name
        ctx.fillStyle = '#172B4D';
        ctx.font = '800 48px Inter, system-ui, -apple-system, sans-serif';
        const nameLines = wrapCanvasText(ctx, clinic.clinicName, cardW - 120).slice(0, 2);
        for (const line of nameLines) {
          ctx.fillText(line, width / 2, cursorY);
          cursorY += 56;
        }

        // Optional Branch pill
        if (selectedBranch) {
          ctx.font = '700 26px Inter, system-ui, -apple-system, sans-serif';
          const branchLabel = `${selectedBranch.branchName} · ${selectedBranch.city}`;
          const pillW = Math.min(cardW - 140, ctx.measureText(branchLabel).width + 64);
          const pillX = (width - pillW) / 2;
          const pillY = cursorY - 12;
          roundRectPath(ctx, pillX, pillY, pillW, 50, 25);
          ctx.fillStyle = '#EAF3FF';
          ctx.fill();
          ctx.fillStyle = '#172C83';
          ctx.fillText(branchLabel, width / 2, pillY + 34);
          cursorY += 64;
        }
      }

      // QR Frame
      const qrSize = 440;
      const qrBoxSize = qrSize + 44;
      const qrBoxX = (width - qrBoxSize) / 2;
      const qrBoxY = Math.max(cursorY + 14, cardY + 410);

      roundRectPath(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 32);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#DCE6F7';
      ctx.lineWidth = 4;
      ctx.stroke();

      const img = new Image();
      img.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('QR image load failed'));
        img.src = qrDataUrl;
      });
      ctx.drawImage(img, qrBoxX + 22, qrBoxY + 22, qrSize, qrSize);

      // Scan prompt
      let belowY = qrBoxY + qrBoxSize + 48;
      ctx.fillStyle = '#172C83';
      ctx.font = '700 27px Inter, system-ui, -apple-system, sans-serif';
      const fallbackPrompt = isDoctorMode ? DEFAULT_DOCTOR_PROMPT : DEFAULT_CLINIC_PROMPT;
      const promptLines = wrapCanvasText(
        ctx,
        scanPrompt.trim() || fallbackPrompt,
        cardW - 140,
      ).slice(0, 2);
      for (const line of promptLines) {
        ctx.fillText(line, width / 2, belowY);
        belowY += 36;
      }

      // Address if enabled
      if (showAddress && addressText) {
        belowY += 8;
        ctx.fillStyle = '#4A5975';
        ctx.font = '500 21px Inter, system-ui, -apple-system, sans-serif';
        const addrLines = wrapCanvasText(ctx, addressText, cardW - 160).slice(0, 2);
        for (const line of addrLines) {
          ctx.fillText(line, width / 2, belowY);
          belowY += 28;
        }
      }

      // Full destination URL box at bottom with multi-line wrapping
      ctx.font = urlFont;
      const urlPillW =
        urlLines.length > 1
          ? urlMaxBoxW
          : Math.min(urlMaxBoxW, Math.max(360, ctx.measureText(urlLines[0] || shareUrl).width + 56));
      const footerPillY = cardY + cardH - 36 - urlBoxH;
      const urlRadius = urlLines.length > 1 ? 22 : 28;
      roundRectPath(ctx, (width - urlPillW) / 2, footerPillY, urlPillW, urlBoxH, urlRadius);
      ctx.fillStyle = '#F4F8FF';
      ctx.fill();
      ctx.strokeStyle = '#D8E5FA';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#315CEB';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const firstLineY = footerPillY + urlPadY + urlLineHeight / 2;
      urlLines.forEach((line, index) => {
        ctx.fillText(line, width / 2, firstLineY + index * urlLineHeight);
      });
      ctx.textBaseline = 'alphabetic';

      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = `${buildDownloadBaseName()}-poster.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-12 lg:gap-6" data-testid="section-clinic-qr">
      {/* Left: Branded QR Poster Preview */}
      <div className="min-w-0 lg:col-span-5">
        <div
          className={cn(
            'rounded-2xl p-3.5 transition-colors sm:p-5 lg:p-6',
            theme === 'navy'
              ? 'bg-gradient-to-br from-[#0E1F58] via-[#172C83] to-[#087DE5] shadow-[0_20px_50px_-15px_rgba(23,44,131,0.45)]'
              : 'border border-[#DCE6F7] bg-[#F4F7FC]',
          )}
        >
          <div className="mx-auto w-full max-w-sm overflow-hidden rounded-2xl border border-[#DCE6F7] bg-white shadow-xl">
            {/* Poster Header */}
            <div className="bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-4 py-4 text-center text-white sm:px-5">
              <div className="inline-flex items-center gap-2">
                <DigiQMark className="h-7 w-7 shrink-0" />
                <span className="text-xl font-extrabold tracking-tight">DigiQ</span>
              </div>
              <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/85">
                Know. Plan. Arrive. Consult.
              </p>
            </div>

            {/* Poster Body */}
            <div className="flex flex-col items-center px-4 py-5 text-center sm:px-6 sm:py-6">
              {isDoctorMode && activeDoctor ? (
                <>
                  <h3
                    className="w-full break-words text-base font-extrabold tracking-tight text-[#172B4D] sm:text-lg"
                    data-testid="qr-poster-doctor-name"
                  >
                    {formatDoctorName(activeDoctor)}
                  </h3>
                  <span className="mt-1.5 inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full bg-[#EAF3FF] px-3 py-1 text-[11px] font-bold text-[#172C83] break-words">
                    <Stethoscope className="h-3 w-3 shrink-0" />
                    <span>
                      {activeDoctor.specialization}
                      {activeDoctor.qualification ? ` · ${activeDoctor.qualification}` : ''}
                    </span>
                  </span>
                  <p className="mt-1.5 w-full break-words text-xs font-semibold text-[#4A5975]">
                    {clinic.clinicName}
                    {selectedBranch ? ` — ${selectedBranch.branchName}` : ''}
                  </p>
                  {activeDoctor.clinicDays && activeDoctor.clinicDays.length > 0 && (
                    <span className="mt-1 inline-flex max-w-full flex-wrap items-center justify-center gap-1 text-[11px] font-medium text-[#718096]">
                      <Calendar className="h-3 w-3 shrink-0 text-[#315CEB]" />
                      <span>{activeDoctor.clinicDays.join(', ')}</span>
                    </span>
                  )}
                </>
              ) : (
                <>
                  <h3
                    className="w-full break-words text-base font-extrabold tracking-tight text-[#172B4D] sm:text-lg"
                    data-testid="qr-poster-clinic-name"
                  >
                    {clinic.clinicName}
                  </h3>
                  {selectedBranch && (
                    <span className="mt-1.5 inline-flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full bg-[#EAF3FF] px-3 py-1 text-[11px] font-bold text-[#172C83] break-words">
                      <MapPin className="h-3 w-3 shrink-0" />
                      <span>
                        {selectedBranch.branchName} · {selectedBranch.city}
                      </span>
                    </span>
                  )}
                </>
              )}

              <div className="mt-4 rounded-2xl border-2 border-[#E6ECF7] bg-white p-2.5 shadow-sm sm:p-3">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={
                      isDoctorMode && activeDoctor
                        ? `QR code for ${formatDoctorName(activeDoctor)}`
                        : `QR code for ${clinic.clinicName}`
                    }
                    className="h-44 w-44 max-w-full object-contain sm:h-52 sm:w-52"
                    data-testid="img-clinic-qr"
                  />
                ) : (
                  <div className="grid h-44 w-44 max-w-full place-items-center text-xs text-[#718096] sm:h-52 sm:w-52">
                    Generating QR...
                  </div>
                )}
              </div>

              <p className="mt-4 max-w-[260px] break-words text-[13px] font-semibold leading-snug text-[#172C83]">
                {scanPrompt.trim() ||
                  (isDoctorMode ? DEFAULT_DOCTOR_PROMPT : DEFAULT_CLINIC_PROMPT)}
              </p>

              {showAddress && addressText && (
                <p className="mt-2 max-w-[270px] break-words text-[11px] leading-relaxed text-[#718096]">
                  {addressText}
                </p>
              )}

              <div
                className="mt-4 w-full rounded-xl border border-[#D8E5FA] bg-[#F4F8FF] px-3 py-2 text-center font-mono text-[11px] font-bold leading-relaxed text-[#315CEB] break-all"
                data-testid="qr-poster-url"
              >
                {shareUrl}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right: Controls & Downloads */}
      <div className="min-w-0 space-y-5 lg:col-span-7">
        <div className="glass-card min-w-0 p-4 sm:p-6">
          <div className="flex items-start gap-2.5 sm:items-center">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white">
              <QrCode className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="break-words text-[15px] font-bold leading-snug text-[#172B4D]">
                {isDoctorMode && activeDoctor
                  ? `Doctor QR Code — ${formatDoctorName(activeDoctor)}`
                  : 'Shareable Clinic QR Code'}
              </h3>
              <p className="break-words text-xs text-[#718096]">
                {isDoctorMode && activeDoctor
                  ? 'Patients scanning this QR go straight to this doctor’s schedule & live availability.'
                  : 'Linked directly to your unique clinic slug '}
                {!isDoctorMode && (
                  <span className="font-mono font-semibold text-[#172C83] break-all">
                    /{clinic.slug}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            {/* Target mode toggle (hidden if locked to a single doctor in modal) */}
            {!lockedDoctor && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">QR Code Target</Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('clinic')}
                    className={cn(
                      'flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center text-xs font-bold leading-tight transition-all sm:gap-2 sm:px-3',
                      targetMode === 'clinic'
                        ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-qr-mode-clinic"
                  >
                    <Building2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Clinic QR</span>
                  </button>
                  <button
                    type="button"
                    disabled={doctors.length === 0}
                    onClick={() => handleSwitchMode('doctor')}
                    className={cn(
                      'flex min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center text-xs font-bold leading-tight transition-all disabled:cursor-not-allowed disabled:opacity-50 sm:gap-2 sm:px-3',
                      targetMode === 'doctor'
                        ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-qr-mode-doctor"
                  >
                    <Stethoscope className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Doctor QR ({doctors.length})</span>
                  </button>
                </div>
              </div>
            )}

            {/* Doctor selector when in Doctor QR mode (not locked) */}
            {!lockedDoctor && targetMode === 'doctor' && doctors.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">Select Doctor</Label>
                <Select value={activeDoctor?.id || ''} onValueChange={setSelectedDoctorId}>
                  <SelectTrigger
                    className="h-10 w-full min-w-0 rounded-xl border-[#D8E2F2] bg-white [&>span]:truncate"
                    data-testid="select-qr-doctor"
                  >
                    <SelectValue placeholder="Choose a doctor" />
                  </SelectTrigger>
                  <SelectContent>
                    {doctors.map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {formatDoctorName(d)} — {d.specialization}
                        {d.status === 'inactive' ? ' (Inactive)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* Shareable URL */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-[#172B4D]">
                Patient QR Destination URL
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <div
                  className="min-w-0 flex-1 select-all break-all rounded-xl border border-[#D8E2F2] bg-[#F8FAFE] px-3 py-2.5 font-mono text-xs leading-relaxed text-[#172B4D]"
                  data-testid="input-qr-share-url"
                >
                  {shareUrl}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCopyLink}
                  className="h-10 w-full shrink-0 rounded-xl border-[#D8E2F2] sm:w-auto"
                  data-testid="button-copy-qr-url"
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      Copy
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* Branch selector for Doctor QR mode when doctor is mapped to multiple clinics */}
            {isDoctorMode && !lockedBranch && doctorMappedBranches.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">
                  Clinic Location for this Doctor QR
                </Label>
                <Select
                  value={selectedDoctorBranchId}
                  onValueChange={setSelectedDoctorBranchId}
                >
                  <SelectTrigger
                    className="h-10 w-full min-w-0 rounded-xl border-[#D8E2F2] bg-white [&>span]:truncate"
                    data-testid="select-qr-doctor-branch"
                  >
                    <SelectValue placeholder="Choose clinic" />
                  </SelectTrigger>
                  <SelectContent>
                    {doctorMappedBranches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} — {b.city}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-[#718096]">
                  Patients scanning this QR see {formatDoctorName(activeDoctor)}&apos;s slots and availability specifically at this clinic.
                </p>
              </div>
            )}

            {/* Branch selector for Group clinics in Clinic QR mode */}
            {!isDoctorMode && !lockedBranch && clinic.clinicType === 'group' && (
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-[#172B4D]">
                  Target Branch (optional)
                </Label>
                <Select value={selectedBranchId} onValueChange={setSelectedBranchId}>
                  <SelectTrigger
                    className="h-10 w-full min-w-0 rounded-xl border-[#D8E2F2] bg-white [&>span]:truncate"
                    data-testid="select-qr-branch"
                  >
                    <SelectValue placeholder="All branches (Main Clinic QR)" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Branches (Main Clinic QR)</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.branchName} — {b.city}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-[#718096]">
                  Generate one main QR for your group or print a dedicated QR for each branch reception desk.
                </p>
              </div>
            )}

            {/* Theme selector */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-[#172B4D]">Poster Style</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => setTheme('navy')}
                  className={cn(
                    'flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold leading-tight transition-all',
                    theme === 'navy'
                      ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                      : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                  )}
                  data-testid="button-qr-theme-navy"
                >
                  <span className="h-4 w-4 shrink-0 rounded-full bg-gradient-to-br from-[#172C83] to-[#087DE5]" />
                  <span className="min-w-0 break-words">DigiQ Royal Navy</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={cn(
                    'flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold leading-tight transition-all',
                    theme === 'light'
                      ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                      : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                  )}
                  data-testid="button-qr-theme-light"
                >
                  <span className="h-4 w-4 shrink-0 rounded-full border border-[#CBD5E1] bg-white" />
                  <span className="min-w-0 break-words">Clean Clinical White</span>
                </button>
              </div>
            </div>

            {/* Custom scan prompt */}
            <div className="space-y-1.5">
              <Label htmlFor="qr-prompt" className="text-xs font-semibold text-[#172B4D]">
                Poster Call-to-Action Text
              </Label>
              <Input
                id="qr-prompt"
                value={scanPrompt}
                onChange={(e) => setScanPrompt(e.target.value)}
                maxLength={100}
                placeholder={isDoctorMode ? DEFAULT_DOCTOR_PROMPT : DEFAULT_CLINIC_PROMPT}
                className="h-10 rounded-xl border-[#D8E2F2] bg-white text-sm"
                data-testid="input-qr-prompt"
              />
            </div>

            {/* Show address toggle */}
            {addressText && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[#172B4D]">
                    Display clinic address on poster
                  </div>
                  <div className="text-[11px] leading-snug text-[#718096]">
                    Helps patients confirm they scanned the right reception desk.
                  </div>
                </div>
                <Switch
                  checked={showAddress}
                  onCheckedChange={setShowAddress}
                  className="shrink-0"
                  data-testid="switch-qr-address"
                />
              </div>
            )}

            {/* Download & Preview Actions */}
            <div className="grid grid-cols-1 gap-2.5 pt-2 sm:grid-cols-2">
              <Button
                type="button"
                onClick={handleDownloadPosterPng}
                disabled={!qrDataUrl || downloading}
                className="h-auto min-h-11 w-full min-w-0 whitespace-normal rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3.5 py-2.5 text-center text-[13px] font-semibold leading-tight text-white hover:opacity-95"
                data-testid="button-download-qr-png"
              >
                <Download className="h-4 w-4 shrink-0" />
                <span>Download Branded PNG</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleDownloadSvg}
                disabled={!qrDataUrl}
                className="h-auto min-h-11 w-full min-w-0 whitespace-normal rounded-xl border-[#D8E2F2] px-3.5 py-2.5 text-center text-[13px] font-semibold leading-tight text-[#172B4D]"
                data-testid="button-download-qr-svg"
              >
                <FileCode2 className="h-4 w-4 shrink-0" />
                <span>Download Vector SVG</span>
              </Button>
            </div>

            <a
              href={publicRelativeHref}
              target="_blank"
              rel="noreferrer"
              className="flex w-full min-w-0 items-center justify-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F4F8FF] px-3.5 py-2.5 text-center text-xs font-semibold leading-snug text-[#315CEB] transition-colors hover:bg-[#EAF3FF]"
              data-testid="link-open-public-clinic"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                {isDoctorMode && activeDoctor
                  ? `Preview ${formatDoctorName(activeDoctor)}'s Public Page`
                  : `Preview Patient QR Landing Page (/c/${clinic.slug})`}
              </span>
            </a>
          </div>
        </div>

        {/* Waiting Room TV Display Launch & Share Card */}
        {!lockedDoctor && (() => {
          const tvBranchId = lockedBranch
            ? lockedBranch.id
            : clinic.clinicType === 'group' && selectedBranchId !== 'all'
              ? selectedBranchId
              : null;
          const tvUrls = buildWaitingRoomDisplayUrls(clinic.slug, tvBranchId);
          return (
            <div
              className="rounded-2xl border border-[#BFEAEF] bg-gradient-to-br from-[#F2FCFD] via-white to-[#EEF5FF] p-4 shadow-xs"
              data-testid="qr-waiting-room-display-card"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white shadow-sm">
                  <Tv className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-extrabold text-[#172B4D]">
                      Waiting Room TV Display
                    </h4>
                    <span className="rounded-full bg-[#E8FAFC] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0A7D8C]">
                      No Login Required
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#4A5975]">
                    Open this live, auto-updating screen on your waiting-area TV to show Now Serving and Next Up tokens for all concurrent OPDs.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Input
                      readOnly
                      value={tvUrls.fullUrl}
                      className="h-9 w-full min-w-0 rounded-xl border-[#DCE6F7] bg-white font-mono text-xs text-[#172B4D] sm:min-w-[180px] sm:flex-1"
                      data-testid="input-qr-tv-display-url"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(tvUrls.fullUrl);
                          setCopiedTv(true);
                          window.setTimeout(() => setCopiedTv(false), 2000);
                        } catch {
                          // fallback ignored
                        }
                      }}
                      className="h-9 rounded-xl border-[#D8E2F2] bg-white text-xs font-semibold text-[#172C83]"
                      data-testid="button-qr-copy-tv-link"
                    >
                      {copiedTv ? (
                        <>
                          <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                          Copy Link
                        </>
                      )}
                    </Button>
                    <a
                      href={tvUrls.relativeHref}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-3.5 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-95"
                      data-testid="link-qr-open-tv-display"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open TV Display
                    </a>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Helpful Tip Card */}
        {!lockedDoctor && (
          <div className="rounded-2xl border border-[#DCE6F7] bg-white p-4 text-xs text-[#4A5975]">
            <div className="flex items-start gap-2.5">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#087DE5]" />
              <div className="min-w-0 flex-1">
                <div className="font-bold text-[#172B4D]">
                  Ready for reception standees, cabin doors & WhatsApp sharing
                </div>
                <p className="mt-1 leading-relaxed">
                  {isDoctorMode && activeDoctor
                    ? `Place ${formatDoctorName(activeDoctor)}'s individual QR on their consultation room door or share it on WhatsApp so patients see live slot availability immediately.`
                    : activeDoctorCount === 0
                      ? 'Add at least one active doctor so patients see your care team immediately after scanning.'
                      : `${activeDoctorCount} active doctor${activeDoctorCount === 1 ? '' : 's'} will appear when patients scan your clinic QR code.`}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
