import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, Loader2, QrCode, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface CheckInQrPassProps {
  payload: string;
  tokenCode: string;
  patientName?: string;
  subtitle?: string | null;
  variant?: 'card' | 'inline';
  testIdSuffix?: string;
}

async function buildPassPng(
  payload: string,
  tokenCode: string,
  patientName?: string,
  subtitle?: string | null,
): Promise<string> {
  const qrCanvas = document.createElement('canvas');
  await QRCode.toCanvas(qrCanvas, payload, {
    width: 520,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: { dark: '#0E1B4D', light: '#FFFFFF' },
  });
  const W = 640;
  const H = 900;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return qrCanvas.toDataURL('image/png');
  ctx.fillStyle = '#F4F8FF';
  ctx.fillRect(0, 0, W, H);
  const grad = ctx.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#172C83');
  grad.addColorStop(0.55, '#087DE5');
  grad.addColorStop(1, '#12BFD0');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, 170);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('DigiQ CHECK-IN PASS', 40, 56);
  ctx.font = '900 64px monospace';
  ctx.fillText(tokenCode, 40, 132);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(40, 200, W - 80, W - 80);
  ctx.drawImage(qrCanvas, 60, 220, W - 120, W - 120);
  ctx.fillStyle = '#172B4D';
  ctx.font = 'bold 26px sans-serif';
  if (patientName) ctx.fillText(patientName, 40, 800);
  ctx.fillStyle = '#4A5975';
  ctx.font = '20px sans-serif';
  if (subtitle) ctx.fillText(subtitle.slice(0, 52), 40, 836);
  ctx.fillText('Scan at the clinic kiosk or front desk on arrival.', 40, 872);
  return c.toDataURL('image/png');
}

export function CheckInQrPass({
  payload,
  tokenCode,
  patientName,
  subtitle,
  variant = 'card',
  testIdSuffix = tokenCode,
}: CheckInQrPassProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    setDataUrl(null);
    QRCode.toDataURL(payload, {
      width: 320,
      margin: 4,
      errorCorrectionLevel: 'M',
      color: { dark: '#0E1B4D', light: '#FFFFFF' },
    })
      .then((url) => active && setDataUrl(url))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [payload]);

  const handleDownload = async () => {
    setDownloading(true);
    try {
      const url = await buildPassPng(payload, tokenCode, patientName, subtitle);
      const a = document.createElement('a');
      a.href = url;
      a.download = `digiq-checkin-${tokenCode}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setDownloading(false);
    }
  };

  const isInline = variant === 'inline';

  return (
    <div
      className={cn(
        'flex flex-col gap-4 rounded-xl border border-[#CBE0FA] bg-gradient-to-br from-[#F4F8FF] to-[#EFFBFC] p-4 sm:flex-row sm:items-center',
        isInline && 'p-3',
      )}
      data-testid={`checkin-qr-pass-${testIdSuffix}`}
    >
      <div
        className={cn(
          'mx-auto grid shrink-0 place-items-center rounded-xl border border-white bg-white p-2 shadow-xs sm:mx-0',
          isInline ? 'h-32 w-32' : 'h-40 w-40',
        )}
      >
        {dataUrl ? (
          <img
            src={dataUrl}
            alt={`Check-in QR code for token ${tokenCode}`}
            className="h-full w-full [image-rendering:pixelated]"
            data-testid={`img-checkin-qr-${testIdSuffix}`}
          />
        ) : failed ? (
          <QrCode className="h-8 w-8 text-[#A0AEC0]" />
        ) : (
          <div className="h-full w-full animate-pulse rounded-lg bg-[#EAF3FF]" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#172C83] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white">
          <ScanLine className="h-3 w-3" />
          Check-In Pass
        </div>
        <p className="text-sm font-extrabold text-[#172B4D]">
          Scan this at arrival to join the live queue
        </p>
        <ul className="space-y-1 text-[11.5px] leading-relaxed text-[#4A5975]">
          <li>Hold it up to the clinic Check-In Kiosk, or show it to the front desk.</li>
          <li>Works on the day of your visit only. Keep screen brightness up.</li>
        </ul>
        {failed && (
          <p className="text-[11px] font-semibold text-rose-700">
            Could not draw the QR here. Show token {tokenCode} at the front desk instead.
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={downloading || failed}
          onClick={handleDownload}
          className="h-8 rounded-lg border-[#CBE0FA] bg-white text-xs font-semibold text-[#172C83] hover:bg-[#EFF6FF]"
          data-testid={`button-download-checkin-qr-${testIdSuffix}`}
        >
          {downloading ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="mr-1.5 h-3.5 w-3.5" />
          )}
          Download PNG Pass
        </Button>
      </div>
    </div>
  );
}
