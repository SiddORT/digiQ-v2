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
} from 'lucide-react';
import { Button } from '@/components/ui/button';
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
import type { ClinicBranch, ClinicDoctor, ClinicProfile } from '@/lib/clinic-api';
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

  const shortDisplayPath =
    isDoctorMode && activeDoctor
      ? `/c/${clinic.slug}/doctors/${activeDoctor.id.slice(0, 8)}…`
      : `/c/${clinic.slug}`;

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
      return `${clinic.slug}-${slugifyFilename(activeDoctor.fullName)}-digiq-qr`;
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
      const height = 1440;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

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
      const cardX = 72;
      const cardY = 84;
      const cardW = width - 144;
      const cardH = height - 168;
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
        const docLines = wrapCanvasText(ctx, activeDoctor.fullName, cardW - 120).slice(0, 2);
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
      const qrSize = 480;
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
      let belowY = qrBoxY + qrBoxSize + 54;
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

      // Slug URL pill at bottom
      const footerPillY = cardY + cardH - 92;
      ctx.font = '700 24px ui-monospace, SFMono-Regular, Menlo, monospace';
      const urlPillW = Math.min(cardW - 140, ctx.measureText(shortDisplayPath).width + 64);
      roundRectPath(ctx, (width - urlPillW) / 2, footerPillY, urlPillW, 52, 26);
      ctx.fillStyle = '#F4F8FF';
      ctx.fill();
      ctx.strokeStyle = '#D8E5FA';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#315CEB';
      ctx.fillText(shortDisplayPath, width / 2, footerPillY + 35);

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
    <div className="grid gap-6 lg:grid-cols-12" data-testid="section-clinic-qr">
      {/* Left: Branded QR Poster Preview */}
      <div className="lg:col-span-6">
        <div
          className={cn(
            'rounded-2xl p-5 sm:p-7 transition-colors',
            theme === 'navy'
              ? 'bg-gradient-to-br from-[#0E1F58] via-[#172C83] to-[#087DE5] shadow-[0_20px_50px_-15px_rgba(23,44,131,0.45)]'
              : 'border border-[#DCE6F7] bg-[#F4F7FC]',
          )}
        >
          <div className="mx-auto max-w-sm overflow-hidden rounded-2xl border border-[#DCE6F7] bg-white shadow-xl">
            {/* Poster Header */}
            <div className="bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] px-5 py-4 text-center text-white">
              <div className="inline-flex items-center gap-2">
                <DigiQMark className="h-7 w-7" />
                <span className="text-xl font-extrabold tracking-tight">DigiQ</span>
              </div>
              <p className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-white/85">
                Know. Plan. Arrive. Consult.
              </p>
            </div>

            {/* Poster Body */}
            <div className="flex flex-col items-center px-6 py-6 text-center">
              {isDoctorMode && activeDoctor ? (
                <>
                  <h3
                    className="text-lg font-extrabold tracking-tight text-[#172B4D]"
                    data-testid="qr-poster-doctor-name"
                  >
                    {activeDoctor.fullName}
                  </h3>
                  <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-[#EAF3FF] px-3 py-0.5 text-[11px] font-bold text-[#172C83]">
                    <Stethoscope className="h-3 w-3" />
                    {activeDoctor.specialization}
                    {activeDoctor.qualification ? ` · ${activeDoctor.qualification}` : ''}
                  </span>
                  <p className="mt-1.5 text-xs font-semibold text-[#4A5975]">
                    {clinic.clinicName}
                    {selectedBranch ? ` — ${selectedBranch.branchName}` : ''}
                  </p>
                  {activeDoctor.clinicDays && activeDoctor.clinicDays.length > 0 && (
                    <span className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#718096]">
                      <Calendar className="h-3 w-3 text-[#315CEB]" />
                      {activeDoctor.clinicDays.join(', ')}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <h3
                    className="text-lg font-extrabold tracking-tight text-[#172B4D]"
                    data-testid="qr-poster-clinic-name"
                  >
                    {clinic.clinicName}
                  </h3>
                  {selectedBranch && (
                    <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-[#EAF3FF] px-3 py-0.5 text-[11px] font-bold text-[#172C83]">
                      <MapPin className="h-3 w-3" />
                      {selectedBranch.branchName} · {selectedBranch.city}
                    </span>
                  )}
                </>
              )}

              <div className="mt-4 rounded-2xl border-2 border-[#E6ECF7] bg-white p-3 shadow-sm">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={
                      isDoctorMode && activeDoctor
                        ? `QR code for ${activeDoctor.fullName}`
                        : `QR code for ${clinic.clinicName}`
                    }
                    className="h-52 w-52 object-contain"
                    data-testid="img-clinic-qr"
                  />
                ) : (
                  <div className="grid h-52 w-52 place-items-center text-xs text-[#718096]">
                    Generating QR...
                  </div>
                )}
              </div>

              <p className="mt-4 max-w-[260px] text-[13px] font-semibold leading-snug text-[#172C83]">
                {scanPrompt.trim() ||
                  (isDoctorMode ? DEFAULT_DOCTOR_PROMPT : DEFAULT_CLINIC_PROMPT)}
              </p>

              {showAddress && addressText && (
                <p className="mt-2 max-w-[270px] text-[11px] leading-relaxed text-[#718096]">
                  {addressText}
                </p>
              )}

              <div className="mt-4 inline-flex items-center rounded-full border border-[#D8E5FA] bg-[#F4F8FF] px-3.5 py-1 font-mono text-[11px] font-bold text-[#315CEB]">
                {shortDisplayPath}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right: Controls & Downloads */}
      <div className="space-y-5 lg:col-span-6">
        <div className="glass-card p-5 sm:p-6">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-[#172C83] to-[#087DE5] text-white">
              <QrCode className="h-4.5 w-4.5" />
            </span>
            <div>
              <h3 className="text-[15px] font-bold text-[#172B4D]">
                {isDoctorMode && activeDoctor
                  ? `Doctor QR Code — ${activeDoctor.fullName}`
                  : 'Shareable Clinic QR Code'}
              </h3>
              <p className="text-xs text-[#718096]">
                {isDoctorMode && activeDoctor
                  ? 'Patients scanning this QR go straight to this doctor’s schedule & live availability.'
                  : 'Linked directly to your unique clinic slug '}
                {!isDoctorMode && (
                  <span className="font-mono font-semibold text-[#172C83]">/{clinic.slug}</span>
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
                      'flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-bold transition-all',
                      targetMode === 'clinic'
                        ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-qr-mode-clinic"
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    Clinic QR
                  </button>
                  <button
                    type="button"
                    disabled={doctors.length === 0}
                    onClick={() => handleSwitchMode('doctor')}
                    className={cn(
                      'flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-bold transition-all disabled:cursor-not-allowed disabled:opacity-50',
                      targetMode === 'doctor'
                        ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                        : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                    )}
                    data-testid="button-qr-mode-doctor"
                  >
                    <Stethoscope className="h-3.5 w-3.5" />
                    Doctor QR ({doctors.length})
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
                    className="h-10 rounded-xl border-[#D8E2F2] bg-white"
                    data-testid="select-qr-doctor"
                  >
                    <SelectValue placeholder="Choose a doctor" />
                  </SelectTrigger>
                  <SelectContent>
                    {doctors.map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.fullName} — {d.specialization}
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
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={shareUrl}
                  className="h-10 rounded-xl border-[#D8E2F2] bg-[#F8FAFE] font-mono text-xs text-[#172B4D]"
                  data-testid="input-qr-share-url"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCopyLink}
                  className="h-10 shrink-0 rounded-xl border-[#D8E2F2]"
                  data-testid="button-copy-qr-url"
                >
                  {copied ? (
                    <>
                      <Check className="mr-1.5 h-4 w-4 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="mr-1.5 h-4 w-4" />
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
                    className="h-10 rounded-xl border-[#D8E2F2] bg-white"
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
                  Patients scanning this QR see {activeDoctor?.fullName}&apos;s slots and availability specifically at this clinic.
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
                    className="h-10 rounded-xl border-[#D8E2F2] bg-white"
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
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setTheme('navy')}
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition-all',
                    theme === 'navy'
                      ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                      : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                  )}
                  data-testid="button-qr-theme-navy"
                >
                  <span className="h-4 w-4 rounded-full bg-gradient-to-br from-[#172C83] to-[#087DE5]" />
                  DigiQ Royal Navy
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-xs font-semibold transition-all',
                    theme === 'light'
                      ? 'border-[#315CEB] bg-[#EAF3FF] text-[#172C83] ring-1 ring-[#315CEB]'
                      : 'border-[#D8E2F2] bg-white text-[#4A5975] hover:bg-[#F8FAFE]',
                  )}
                  data-testid="button-qr-theme-light"
                >
                  <span className="h-4 w-4 rounded-full border border-[#CBD5E1] bg-white" />
                  Clean Clinical White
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
              <div className="flex items-center justify-between rounded-xl border border-[#E6ECF7] bg-[#F8FAFE] px-3.5 py-2.5">
                <div>
                  <div className="text-xs font-semibold text-[#172B4D]">
                    Display clinic address on poster
                  </div>
                  <div className="text-[11px] text-[#718096]">
                    Helps patients confirm they scanned the right reception desk.
                  </div>
                </div>
                <Switch
                  checked={showAddress}
                  onCheckedChange={setShowAddress}
                  data-testid="switch-qr-address"
                />
              </div>
            )}

            {/* Download & Preview Actions */}
            <div className="grid gap-2.5 pt-2 sm:grid-cols-2">
              <Button
                type="button"
                onClick={handleDownloadPosterPng}
                disabled={!qrDataUrl || downloading}
                className="h-11 rounded-xl bg-gradient-to-r from-[#172C83] via-[#315CEB] to-[#087DE5] text-[13px] font-semibold text-white hover:opacity-95"
                data-testid="button-download-qr-png"
              >
                <Download className="mr-2 h-4 w-4" />
                Download Branded PNG
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleDownloadSvg}
                disabled={!qrDataUrl}
                className="h-11 rounded-xl border-[#D8E2F2] text-[13px] font-semibold text-[#172B4D]"
                data-testid="button-download-qr-svg"
              >
                <FileCode2 className="mr-2 h-4 w-4" />
                Download Vector SVG
              </Button>
            </div>

            <a
              href={publicRelativeHref}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 rounded-xl border border-[#DCE6F7] bg-[#F4F8FF] px-4 py-2.5 text-xs font-semibold text-[#315CEB] transition-colors hover:bg-[#EAF3FF]"
              data-testid="link-open-public-clinic"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {isDoctorMode && activeDoctor
                ? `Preview ${activeDoctor.fullName}'s Public Page`
                : `Preview Patient QR Landing Page (/c/${clinic.slug})`}
            </a>
          </div>
        </div>

        {/* Helpful Tip Card */}
        {!lockedDoctor && (
          <div className="rounded-2xl border border-[#DCE6F7] bg-white p-4 text-xs text-[#4A5975]">
            <div className="flex items-start gap-2.5">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#087DE5]" />
              <div>
                <div className="font-bold text-[#172B4D]">
                  Ready for reception standees, cabin doors & WhatsApp sharing
                </div>
                <p className="mt-1 leading-relaxed">
                  {isDoctorMode && activeDoctor
                    ? `Place ${activeDoctor.fullName}'s individual QR on their consultation room door or share it on WhatsApp so patients see live slot availability immediately.`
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
