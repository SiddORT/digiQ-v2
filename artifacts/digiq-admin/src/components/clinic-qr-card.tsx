import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  MapPin,
  QrCode,
  Sparkles,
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
import type { ClinicBranch, ClinicProfile } from '@/lib/clinic-api';
import { DigiQMark } from '@/components/brand-logo';

interface ClinicQrCardProps {
  clinic: ClinicProfile;
  branches: ClinicBranch[];
  activeDoctorCount: number;
}

type PosterTheme = 'navy' | 'light';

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
  activeDoctorCount,
}: ClinicQrCardProps) {
  const [selectedBranchId, setSelectedBranchId] = useState<string>('all');
  const [theme, setTheme] = useState<PosterTheme>('navy');
  const [showAddress, setShowAddress] = useState(true);
  const [scanPrompt, setScanPrompt] = useState(
    'Scan to view doctors, book an appointment & join the live queue',
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const selectedBranch = useMemo(
    () => branches.find((b) => b.id === selectedBranchId) ?? null,
    [branches, selectedBranchId],
  );

  const shareUrl = useMemo(() => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://app.digi-q.in';
    const basePrefix = import.meta.env.BASE_URL.replace(/\/$/, '');
    const path = `${basePrefix}/c/${clinic.slug}`;
    if (selectedBranch) {
      return `${origin}${path}?branch=${encodeURIComponent(selectedBranch.id)}`;
    }
    return `${origin}${path}`;
  }, [clinic.slug, selectedBranch]);

  const publicRelativeHref = selectedBranch
    ? `${import.meta.env.BASE_URL}c/${clinic.slug}?branch=${encodeURIComponent(selectedBranch.id)}`
    : `${import.meta.env.BASE_URL}c/${clinic.slug}`;

  const addressText = useMemo(
    () => formatAddress(clinic, selectedBranch),
    [clinic, selectedBranch],
  );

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
    const suffix = selectedBranch?.branchCode
      ? `-${selectedBranch.branchCode.toLowerCase()}`
      : '';
    a.href = url;
    a.download = `${clinic.slug}${suffix}-digiq-qr.svg`;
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
        // Top accent bar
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
      roundRectPath(ctx, cardX, cardY, cardW, 210, 40);
      ctx.clip();
      const headGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + 210);
      headGrad.addColorStop(0, '#172C83');
      headGrad.addColorStop(0.6, '#315CEB');
      headGrad.addColorStop(1, '#087DE5');
      ctx.fillStyle = headGrad;
      ctx.fillRect(cardX, cardY, cardW, 210);
      ctx.restore();

      // DigiQ Header Brand text
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.font = '800 54px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText('DigiQ', width / 2, cardY + 96);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '600 22px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText('KNOW. PLAN. ARRIVE. CONSULT.', width / 2, cardY + 146);

      // Clinic Name
      ctx.fillStyle = '#172B4D';
      ctx.font = '800 48px Inter, system-ui, -apple-system, sans-serif';
      const nameLines = wrapCanvasText(ctx, clinic.clinicName, cardW - 120).slice(0, 2);
      let cursorY = cardY + 290;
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

      // QR Frame
      const qrSize = 510;
      const qrBoxSize = qrSize + 48;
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
      ctx.drawImage(img, qrBoxX + 24, qrBoxY + 24, qrSize, qrSize);

      // Scan prompt
      let belowY = qrBoxY + qrBoxSize + 58;
      ctx.fillStyle = '#172C83';
      ctx.font = '700 28px Inter, system-ui, -apple-system, sans-serif';
      const promptLines = wrapCanvasText(
        ctx,
        scanPrompt.trim() || 'Scan to book an appointment & join the live queue',
        cardW - 140,
      ).slice(0, 2);
      for (const line of promptLines) {
        ctx.fillText(line, width / 2, belowY);
        belowY += 38;
      }

      // Address if enabled
      if (showAddress && addressText) {
        belowY += 10;
        ctx.fillStyle = '#4A5975';
        ctx.font = '500 22px Inter, system-ui, -apple-system, sans-serif';
        const addrLines = wrapCanvasText(ctx, addressText, cardW - 160).slice(0, 2);
        for (const line of addrLines) {
          ctx.fillText(line, width / 2, belowY);
          belowY += 30;
        }
      }

      // Slug URL pill at bottom
      const footerPillY = cardY + cardH - 96;
      const displayUrl = `/c/${clinic.slug}`;
      ctx.font = '700 26px ui-monospace, SFMono-Regular, Menlo, monospace';
      const urlPillW = Math.min(cardW - 160, ctx.measureText(displayUrl).width + 72);
      roundRectPath(ctx, (width - urlPillW) / 2, footerPillY, urlPillW, 56, 28);
      ctx.fillStyle = '#F4F8FF';
      ctx.fill();
      ctx.strokeStyle = '#D8E5FA';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#315CEB';
      ctx.fillText(displayUrl, width / 2, footerPillY + 37);

      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      const suffix = selectedBranch?.branchCode
        ? `-${selectedBranch.branchCode.toLowerCase()}`
        : '';
      a.href = pngUrl;
      a.download = `${clinic.slug}${suffix}-digiq-qr-poster.png`;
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

              <div className="mt-4 rounded-2xl border-2 border-[#E6ECF7] bg-white p-3 shadow-sm">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`QR code for ${clinic.clinicName}`}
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
                  'Scan to view doctors, book an appointment & join the live queue'}
              </p>

              {showAddress && addressText && (
                <p className="mt-2 max-w-[270px] text-[11px] leading-relaxed text-[#718096]">
                  {addressText}
                </p>
              )}

              <div className="mt-4 inline-flex items-center rounded-full border border-[#D8E5FA] bg-[#F4F8FF] px-3.5 py-1 font-mono text-[11px] font-bold text-[#315CEB]">
                /c/{clinic.slug}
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
                Shareable Clinic QR Code
              </h3>
              <p className="text-xs text-[#718096]">
                Linked directly to your unique clinic slug{' '}
                <span className="font-mono font-semibold text-[#172C83]">
                  /{clinic.slug}
                </span>
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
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

            {/* Branch selector for Group clinics */}
            {clinic.clinicType === 'group' && (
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
              <Label className="text-xs font-semibold text-[#172B4D]">
                Poster Style
              </Label>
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
                placeholder="Scan to view doctors & book an appointment"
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
              Preview Patient QR Landing Page (/c/{clinic.slug})
            </a>
          </div>
        </div>

        {/* Helpful Tip Card */}
        <div className="rounded-2xl border border-[#DCE6F7] bg-white p-4 text-xs text-[#4A5975]">
          <div className="flex items-start gap-2.5">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#087DE5]" />
            <div>
              <div className="font-bold text-[#172B4D]">
                Ready for reception standees & WhatsApp sharing
              </div>
              <p className="mt-1 leading-relaxed">
                Your QR uses high error-correction so it stays scannable even when printed on
                reception desks or waiting-room posters.{' '}
                {activeDoctorCount === 0
                  ? 'Add at least one active doctor so patients see your care team immediately after scanning.'
                  : `${activeDoctorCount} active doctor${activeDoctorCount === 1 ? '' : 's'} will appear when patients scan this code.`}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
