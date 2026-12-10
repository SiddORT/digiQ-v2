import { jsPDF } from 'jspdf';
import {
  MANUAL_ROLES,
  USER_MANUAL_SECTIONS,
  VERSION_1_METADATA,
  VERSION_1_MODULES,
  VERSION_CATEGORIES,
  type ManualSection,
  type VersionFeatureModule,
} from '@/data/documentation-content';

// ── Shared OpenAPI Types (used by ApiDocsView & PDF exporter) ──────────────

export interface PortalAuthMeta {
  portal: string;
  sessionCookie: string;
  csrfCookie: string;
  csrfHeader: string;
  loginMechanism: string;
  sessionPolicy: string;
}

export interface ErrorCodeMeta {
  status: number;
  code: string;
  meaning: string;
}

export interface OpenApiSchemaObject {
  type?: string | string[];
  format?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  required?: string[];
  properties?: Record<string, OpenApiSchemaObject>;
  items?: OpenApiSchemaObject;
  anyOf?: OpenApiSchemaObject[];
  oneOf?: OpenApiSchemaObject[];
  allOf?: OpenApiSchemaObject[];
  $ref?: string;
  title?: string;
}

export interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: OpenApiSchemaObject;
}

export interface OpenApiMediaType {
  schema?: OpenApiSchemaObject;
}

export interface OpenApiOperation {
  summary?: string;
  description?: string;
  operationId?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: {
    required?: boolean;
    description?: string;
    content?: Record<string, OpenApiMediaType>;
  };
  responses?: Record<
    string,
    {
      description?: string;
      content?: Record<string, OpenApiMediaType>;
    }
  >;
}

export interface OpenApiSpec {
  openapi: string;
  info?: { title?: string; version?: string };
  paths: Record<string, Record<string, OpenApiOperation>>;
  components?: {
    schemas?: Record<string, OpenApiSchemaObject>;
  };
}

export interface AdminOpenApiDocResponse {
  generatedAt: string;
  metadata: {
    title: string;
    version: string;
    environment: string;
    baseUrl: string;
    publicDocsEnabled: boolean;
    authentication: PortalAuthMeta[];
    csrf: {
      headerName: string;
      protectedMethods: string[];
      safeMethods: string[];
      description: string;
    };
    errorFormat: {
      schema: Record<string, string>;
      commonCodes: ErrorCodeMeta[];
    };
    rateLimiting: {
      loginPerMinute: number;
      maxFailedAttempts: number;
      lockoutDurationMinutes: number;
    };
  };
  summary: {
    totalPaths: number;
    totalOperations: number;
    tagCounts: Record<string, number>;
    methodCounts: Record<string, number>;
  };
  openapi: OpenApiSpec;
}

export interface EndpointEntry {
  id: string;
  method: string;
  path: string;
  tag: string;
  tags: string[];
  summary: string;
  description?: string;
  operationId?: string;
  parameters: OpenApiParameter[];
  requestBody?: OpenApiOperation['requestBody'];
  responses: NonNullable<OpenApiOperation['responses']>;
}

// ── Brand Palette & Layout Constants (A4 Portrait, mm) ─────────────────────

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN_X = 16;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 178 mm
const TOP_Y = 22;
const BOTTOM_LIMIT = PAGE_H - 18; // leave room for footer

const COLOR = {
  navy: [23, 44, 131] as const, // #172C83
  blue: [49, 92, 235] as const, // #315CEB
  cyan: [8, 125, 229] as const, // #087DE5
  teal: [14, 116, 144] as const, // #0E7490
  darkText: [23, 43, 77] as const, // #172B4D
  bodyText: [69, 94, 135] as const, // #455E87
  mutedText: [113, 128, 150] as const, // #718096
  border: [220, 230, 247] as const, // #DCE6F7
  softBg: [244, 248, 255] as const, // #F4F8FF
  tipBg: [242, 249, 255] as const, // #F2F9FF
  emerald: [5, 150, 105] as const,
  amber: [180, 83, 9] as const,
  violet: [109, 40, 217] as const,
  rose: [190, 18, 60] as const,
  white: [255, 255, 255] as const,
};

const METHOD_COLORS: Record<string, readonly [number, number, number]> = {
  GET: COLOR.emerald,
  POST: COLOR.blue,
  PUT: COLOR.amber,
  PATCH: COLOR.violet,
  DELETE: COLOR.rose,
};

// ── Helpers ────────────────────────────────────────────────────────────────

function pdfSafeText(input: string): string {
  return input
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201C|\u201D/g, '"')
    .replace(/\u2014/g, ' - ')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/\u00B7/g, '|')
    .replace(/\u2022/g, '*');
}

function formatDateLabel(): string {
  return new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

interface LoadedImage {
  dataUrl: string;
  format: 'JPEG' | 'PNG';
  width: number;
  height: number;
}

async function loadImageAsset(relativePath: string): Promise<LoadedImage | null> {
  try {
    const baseUrl = import.meta.env.BASE_URL || '/';
    const url = `${baseUrl}${relativePath.replace(/^\/+/, '')}`;
    const res = await fetch(url, { cache: 'force-cache' });
    if (!res.ok) return null;
    const blob = await res.blob();

    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    if (!dataUrl) return null;

    const dims = await new Promise<{ width: number; height: number }>((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 1280, height: img.naturalHeight || 800 });
      img.onerror = () => resolve({ width: 1280, height: 800 });
      img.src = dataUrl;
    });

    const isPng = blob.type.includes('png') || relativePath.toLowerCase().endsWith('.png');
    return {
      dataUrl,
      format: isPng ? 'PNG' : 'JPEG',
      width: dims.width,
      height: dims.height,
    };
  } catch {
    return null;
  }
}

class PdfWriter {
  doc: jsPDF;
  y: number;
  docTitle: string;
  docSubtitle: string;

  constructor(docTitle: string, docSubtitle: string) {
    this.doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    this.docTitle = pdfSafeText(docTitle);
    this.docSubtitle = pdfSafeText(docSubtitle);
    this.y = TOP_Y;
  }

  ensureSpace(neededMm: number) {
    if (this.y + neededMm > BOTTOM_LIMIT) {
      this.doc.addPage();
      this.y = TOP_Y;
    }
  }

  drawCoverBanner(opts: {
    eyebrow: string;
    title: string;
    subtitle: string;
    metaItems: Array<{ label: string; value: string }>;
    logo?: LoadedImage | null;
  }) {
    const bannerH = 54;
    // Navy header block
    this.doc.setFillColor(...COLOR.navy);
    this.doc.rect(0, 0, PAGE_W, bannerH, 'F');
    // Cyan bottom accent stripe
    this.doc.setFillColor(...COLOR.cyan);
    this.doc.rect(0, bannerH, PAGE_W, 2, 'F');

    // Optional DigiQ logo pill on top-right
    if (opts.logo) {
      const boxW = 34;
      const boxH = 14;
      const boxX = PAGE_W - MARGIN_X - boxW;
      const boxY = 10;
      this.doc.setFillColor(...COLOR.white);
      this.doc.roundedRect(boxX, boxY, boxW, boxH, 2.5, 2.5, 'F');
      const aspect = opts.logo.width / opts.logo.height;
      let imgH = boxH - 3.5;
      let imgW = imgH * aspect;
      if (imgW > boxW - 4) {
        imgW = boxW - 4;
        imgH = imgW / aspect;
      }
      this.doc.addImage(
        opts.logo.dataUrl,
        opts.logo.format,
        boxX + (boxW - imgW) / 2,
        boxY + (boxH - imgH) / 2,
        imgW,
        imgH,
      );
    }

    // Eyebrow
    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(8.5);
    this.doc.setTextColor(147, 197, 253);
    this.doc.text(pdfSafeText(opts.eyebrow).toUpperCase(), MARGIN_X, 15);

    // Main title
    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(20);
    this.doc.setTextColor(...COLOR.white);
    const titleLines = this.doc.splitTextToSize(pdfSafeText(opts.title), CONTENT_W - 40);
    this.doc.text(titleLines, MARGIN_X, 25);

    // Subtitle
    this.doc.setFont('helvetica', 'normal');
    this.doc.setFontSize(9.5);
    this.doc.setTextColor(219, 234, 254);
    const subLines = this.doc.splitTextToSize(pdfSafeText(opts.subtitle), CONTENT_W - 8);
    this.doc.text(subLines, MARGIN_X, 25 + titleLines.length * 7.5 + 1);

    // Metadata strip below banner
    this.y = bannerH + 8;
    if (opts.metaItems.length > 0) {
      const cols = Math.min(opts.metaItems.length, 4);
      const gap = 3;
      const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
      const cardH = 16;
      opts.metaItems.slice(0, 4).forEach((item, idx) => {
        const x = MARGIN_X + idx * (cardW + gap);
        this.doc.setFillColor(...COLOR.softBg);
        this.doc.setDrawColor(...COLOR.border);
        this.doc.setLineWidth(0.3);
        this.doc.roundedRect(x, this.y, cardW, cardH, 2, 2, 'FD');

        this.doc.setFont('helvetica', 'bold');
        this.doc.setFontSize(7);
        this.doc.setTextColor(...COLOR.mutedText);
        this.doc.text(pdfSafeText(item.label).toUpperCase(), x + 3, this.y + 5.5);

        this.doc.setFont('helvetica', 'bold');
        this.doc.setFontSize(9);
        this.doc.setTextColor(...COLOR.navy);
        const valText = this.doc.splitTextToSize(pdfSafeText(item.value), cardW - 6);
        this.doc.text(valText[0] ?? '', x + 3, this.y + 11.5);
      });
      this.y += cardH + 8;
    }
  }

  drawSectionBanner(label: string, subtitle?: string, rightBadge?: string) {
    const h = subtitle ? 16 : 11;
    this.ensureSpace(h + 18);

    this.doc.setFillColor(...COLOR.navy);
    this.doc.roundedRect(MARGIN_X, this.y, CONTENT_W, h, 2.5, 2.5, 'F');

    this.doc.setFont('helvetica', 'bold');
    this.doc.setFontSize(11.5);
    this.doc.setTextColor(...COLOR.white);
    this.doc.text(pdfSafeText(label), MARGIN_X + 4, this.y + 6.8);

    if (rightBadge) {
      this.doc.setFont('courier', 'bold');
      this.doc.setFontSize(7.5);
      this.doc.setTextColor(186, 230, 253);
      this.doc.text(pdfSafeText(rightBadge), MARGIN_X + CONTENT_W - 4, this.y + 6.6, { align: 'right' });
    }

    if (subtitle) {
      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(8);
      this.doc.setTextColor(219, 234, 254);
      const subLines = this.doc.splitTextToSize(pdfSafeText(subtitle), CONTENT_W - 8);
      this.doc.text(subLines[0] ?? '', MARGIN_X + 4, this.y + 12.6);
    }

    this.y += h + 5;
  }

  drawWrappedText(
    text: string,
    opts?: {
      x?: number;
      maxWidth?: number;
      fontSize?: number;
      fontStyle?: 'normal' | 'bold' | 'italic';
      fontFamily?: 'helvetica' | 'courier';
      color?: readonly [number, number, number];
      lineHeight?: number;
    },
  ) {
    const x = opts?.x ?? MARGIN_X;
    const maxWidth = opts?.maxWidth ?? CONTENT_W - (x - MARGIN_X);
    const fontSize = opts?.fontSize ?? 9.5;
    const lineHeight = opts?.lineHeight ?? fontSize * 0.45;
    this.doc.setFont(opts?.fontFamily ?? 'helvetica', opts?.fontStyle ?? 'normal');
    this.doc.setFontSize(fontSize);
    this.doc.setTextColor(...(opts?.color ?? COLOR.bodyText));

    const lines = this.doc.splitTextToSize(pdfSafeText(text), maxWidth) as string[];
    for (const line of lines) {
      this.ensureSpace(lineHeight + 1);
      this.doc.text(line, x, this.y);
      this.y += lineHeight;
    }
  }

  drawScreenshotFigure(img: LoadedImage, caption: string) {
    const maxW = CONTENT_W - 4;
    const maxH = 88;
    const aspect = img.width / img.height;
    let drawW = maxW;
    let drawH = drawW / aspect;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * aspect;
    }

    const capLines = this.doc.splitTextToSize(pdfSafeText(caption), CONTENT_W - 8) as string[];
    const totalBlockH = drawH + 5 + capLines.length * 4 + 4;
    this.ensureSpace(totalBlockH);

    const frameX = MARGIN_X + (CONTENT_W - drawW) / 2;
    this.doc.setFillColor(...COLOR.white);
    this.doc.setDrawColor(...COLOR.border);
    this.doc.setLineWidth(0.35);
    this.doc.roundedRect(frameX - 1.5, this.y - 1.5, drawW + 3, drawH + 3, 2, 2, 'FD');

    this.doc.addImage(img.dataUrl, img.format, frameX, this.y, drawW, drawH, undefined, 'FAST');
    this.y += drawH + 4.5;

    this.doc.setFont('helvetica', 'italic');
    this.doc.setFontSize(8);
    this.doc.setTextColor(...COLOR.mutedText);
    for (const line of capLines) {
      this.doc.text(line, PAGE_W / 2, this.y, { align: 'center' });
      this.y += 3.8;
    }
    this.y += 3;
  }

  applyHeadersAndFooters() {
    const total = this.doc.getNumberOfPages();
    const dateStr = formatDateLabel();
    for (let i = 1; i <= total; i++) {
      this.doc.setPage(i);

      // Running header on pages 2+
      if (i > 1) {
        this.doc.setFont('helvetica', 'bold');
        this.doc.setFontSize(8);
        this.doc.setTextColor(...COLOR.navy);
        this.doc.text(this.docTitle, MARGIN_X, 11);

        this.doc.setFont('helvetica', 'normal');
        this.doc.setFontSize(8);
        this.doc.setTextColor(...COLOR.mutedText);
        this.doc.text(this.docSubtitle, PAGE_W - MARGIN_X, 11, { align: 'right' });

        this.doc.setDrawColor(...COLOR.border);
        this.doc.setLineWidth(0.3);
        this.doc.line(MARGIN_X, 14, PAGE_W - MARGIN_X, 14);
      }

      // Footer on every page
      this.doc.setDrawColor(...COLOR.border);
      this.doc.setLineWidth(0.3);
      this.doc.line(MARGIN_X, PAGE_H - 13, PAGE_W - MARGIN_X, PAGE_H - 13);

      this.doc.setFont('helvetica', 'normal');
      this.doc.setFontSize(7.5);
      this.doc.setTextColor(...COLOR.mutedText);
      this.doc.text(`DigiQ Healthcare Queue & OPD Platform  |  Generated ${dateStr}`, MARGIN_X, PAGE_H - 8.5);
      this.doc.setFont('helvetica', 'bold');
      this.doc.setTextColor(...COLOR.navy);
      this.doc.text(`Page ${i} of ${total}`, PAGE_W - MARGIN_X, PAGE_H - 8.5, { align: 'right' });
    }
  }

  save(filename: string) {
    this.applyHeadersAndFooters();
    this.doc.save(filename);
    return filename;
  }
}

// ── 1. User Manual PDF Exporter ────────────────────────────────────────────

export async function exportUserManualPdf(options?: {
  sections?: ManualSection[];
  filterLabel?: string;
}): Promise<string> {
  const sections = options?.sections && options.sections.length > 0 ? options.sections : USER_MANUAL_SECTIONS;
  const grouped = MANUAL_ROLES.map((role) => ({
    role,
    sections: sections.filter((s) => s.role === role.key),
  })).filter((g) => g.sections.length > 0);

  // Preload logo and unique screenshot images in parallel
  const uniqueShotPaths = Array.from(
    new Set(sections.flatMap((s) => (s.screenshots ?? []).map((sh) => sh.src))),
  );
  const [logo, ...loadedShots] = await Promise.all([
    loadImageAsset('digiq-logo.png'),
    ...uniqueShotPaths.map((p) => loadImageAsset(p)),
  ]);
  const shotMap = new Map<string, LoadedImage>();
  uniqueShotPaths.forEach((p, idx) => {
    const img = loadedShots[idx];
    if (img) shotMap.set(p, img);
  });

  const writer = new PdfWriter('DigiQ User Manual', 'Operating Guide · v1.0');

  writer.drawCoverBanner({
    eyebrow: 'DigiQ Platform Documentation',
    title: 'DigiQ User Manual',
    subtitle: options?.filterLabel
      ? `Role-organized operating guide (Filtered: ${options.filterLabel})`
      : 'Complete role-organized operating guide for Super Admins, Clinics, Doctors, and Patients.',
    metaItems: [
      { label: 'Version', value: VERSION_1_METADATA.version },
      { label: 'Portals Covered', value: `${grouped.length} Portals` },
      { label: 'Workflow Guides', value: `${sections.length} Sections` },
      { label: 'Generated', value: formatDateLabel() },
    ],
    logo,
  });

  // Compact Table of Contents box
  writer.doc.setFont('helvetica', 'bold');
  writer.doc.setFontSize(10);
  writer.doc.setTextColor(...COLOR.navy);
  writer.doc.text('Table of Contents', MARGIN_X, writer.y);
  writer.y += 5;

  for (const { role, sections: roleSections } of grouped) {
    writer.ensureSpace(10);
    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(8.5);
    writer.doc.setTextColor(...COLOR.blue);
    writer.doc.text(pdfSafeText(role.label), MARGIN_X + 2, writer.y);
    writer.y += 4.2;

    for (const sec of roleSections) {
      writer.ensureSpace(5);
      writer.doc.setFont('helvetica', 'normal');
      writer.doc.setFontSize(8.5);
      writer.doc.setTextColor(...COLOR.darkText);
      const routeSuffix = sec.routeHint ? `  (${sec.routeHint})` : '';
      writer.doc.text(pdfSafeText(`- ${sec.title}${routeSuffix}`), MARGIN_X + 6, writer.y);
      writer.y += 4;
    }
    writer.y += 1.5;
  }
  writer.y += 3;

  // Main Manual Sections
  for (const { role, sections: roleSections } of grouped) {
    writer.drawSectionBanner(role.label, role.tagline, role.entryRoute);

    for (const sec of roleSections) {
      writer.ensureSpace(24);

      // Section Header Row
      writer.doc.setFillColor(...COLOR.softBg);
      writer.doc.setDrawColor(...COLOR.border);
      writer.doc.setLineWidth(0.3);
      const titleLines = writer.doc.splitTextToSize(pdfSafeText(sec.title), CONTENT_W - 8) as string[];
      const headerH = Math.max(10, titleLines.length * 5 + (sec.routeHint ? 6 : 3));
      writer.doc.roundedRect(MARGIN_X, writer.y, CONTENT_W, headerH, 2, 2, 'FD');

      writer.doc.setFont('helvetica', 'bold');
      writer.doc.setFontSize(11);
      writer.doc.setTextColor(...COLOR.darkText);
      writer.doc.text(titleLines, MARGIN_X + 3.5, writer.y + 5.8);

      if (sec.routeHint) {
        writer.doc.setFont('courier', 'normal');
        writer.doc.setFontSize(7.5);
        writer.doc.setTextColor(...COLOR.blue);
        writer.doc.text(pdfSafeText(sec.routeHint), MARGIN_X + 3.5, writer.y + headerH - 2.2);
      }

      writer.y += headerH + 4;

      // Summary
      writer.drawWrappedText(sec.summary, {
        fontSize: 9.2,
        color: COLOR.bodyText,
        lineHeight: 4.4,
      });
      writer.y += 2;

      // Numbered Steps
      sec.steps.forEach((step, idx) => {
        writer.ensureSpace(12);
        // Step badge circle
        writer.doc.setFillColor(...COLOR.blue);
        writer.doc.circle(MARGIN_X + 3, writer.y - 1.2, 2.6, 'F');
        writer.doc.setFont('helvetica', 'bold');
        writer.doc.setFontSize(7.5);
        writer.doc.setTextColor(...COLOR.white);
        writer.doc.text(String(idx + 1), MARGIN_X + 3, writer.y - 0.3, { align: 'center' });

        // Step Title
        writer.doc.setFont('helvetica', 'bold');
        writer.doc.setFontSize(9.5);
        writer.doc.setTextColor(...COLOR.darkText);
        const stepTitleLines = writer.doc.splitTextToSize(pdfSafeText(step.title), CONTENT_W - 10) as string[];
        writer.doc.text(stepTitleLines, MARGIN_X + 8, writer.y);
        writer.y += stepTitleLines.length * 4.3;

        // Step Detail
        writer.drawWrappedText(step.detail, {
          x: MARGIN_X + 8,
          maxWidth: CONTENT_W - 10,
          fontSize: 8.8,
          color: COLOR.bodyText,
          lineHeight: 4.2,
        });
        writer.y += 1.5;
      });

      // Operational Tips callout
      if (sec.tips && sec.tips.length > 0) {
        const tipTextLines = sec.tips.flatMap((t) =>
          writer.doc.splitTextToSize(pdfSafeText(`* ${t}`), CONTENT_W - 10) as string[],
        );
        const boxH = 7 + tipTextLines.length * 4 + 2;
        writer.ensureSpace(boxH + 3);

        writer.doc.setFillColor(...COLOR.tipBg);
        writer.doc.setDrawColor(191, 219, 254);
        writer.doc.setLineWidth(0.3);
        writer.doc.roundedRect(MARGIN_X, writer.y, CONTENT_W, boxH, 2, 2, 'FD');
        // Left cyan bar
        writer.doc.setFillColor(...COLOR.cyan);
        writer.doc.rect(MARGIN_X, writer.y, 1.5, boxH, 'F');

        writer.doc.setFont('helvetica', 'bold');
        writer.doc.setFontSize(7.5);
        writer.doc.setTextColor(...COLOR.cyan);
        writer.doc.text('OPERATIONAL NOTE', MARGIN_X + 4.5, writer.y + 4.8);

        writer.doc.setFont('helvetica', 'normal');
        writer.doc.setFontSize(8.3);
        writer.doc.setTextColor(...COLOR.darkText);
        let tipY = writer.y + 9;
        for (const line of tipTextLines) {
          writer.doc.text(line, MARGIN_X + 4.5, tipY);
          tipY += 4;
        }
        writer.y += boxH + 4;
      }

      // Embedded Screenshots
      if (sec.screenshots && sec.screenshots.length > 0) {
        for (const shot of sec.screenshots) {
          const loaded = shotMap.get(shot.src);
          if (loaded) {
            writer.drawScreenshotFigure(loaded, shot.caption);
          }
        }
      }

      writer.y += 4;
    }
  }

  return writer.save('digiq-user-manual-v1.0.pdf');
}

// ── 2. Version 1.0 Release Document PDF Exporter ───────────────────────────

export async function exportVersionDocPdf(options?: {
  modules?: VersionFeatureModule[];
  filterLabel?: string;
}): Promise<string> {
  const modules = options?.modules && options.modules.length > 0 ? options.modules : VERSION_1_MODULES;
  const totalCapabilities = modules.reduce((acc, m) => acc + m.capabilities.length, 0);
  const logo = await loadImageAsset('digiq-logo.png');

  const writer = new PdfWriter('DigiQ Version 1.0 Document', `Release Specification · ${VERSION_1_METADATA.version}`);

  writer.drawCoverBanner({
    eyebrow: `Release Specification · ${VERSION_1_METADATA.version}`,
    title: VERSION_1_METADATA.productName,
    subtitle: options?.filterLabel
      ? `Version 1.0 feature inventory and architectural baseline (Filtered: ${options.filterLabel}).`
      : 'Complete Version 1.0 feature inventory and architectural baseline covering every portal, communication channel, reporting suite, and security control.',
    metaItems: [
      { label: 'Release Version', value: VERSION_1_METADATA.version },
      { label: 'Modules', value: `${modules.length} Modules` },
      { label: 'Capabilities', value: `${totalCapabilities} Features` },
      { label: 'API Spec', value: 'OpenAPI 3.1 REST' },
    ],
    logo,
  });

  // Platform Architecture Summary Box
  writer.ensureSpace(26);
  writer.doc.setFillColor(...COLOR.softBg);
  writer.doc.setDrawColor(...COLOR.border);
  writer.doc.setLineWidth(0.3);
  writer.doc.roundedRect(MARGIN_X, writer.y, CONTENT_W, 24, 2.5, 2.5, 'FD');

  const archRows = [
    ['Release Status', VERSION_1_METADATA.releaseStatus],
    ['Platform Stack', VERSION_1_METADATA.architecture],
    ['Portals & Surfaces', VERSION_1_METADATA.portalsCount],
    ['Operational Timezone', VERSION_1_METADATA.timezone],
  ];
  let archY = writer.y + 5.5;
  for (const [label, val] of archRows) {
    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(8);
    writer.doc.setTextColor(...COLOR.navy);
    writer.doc.text(pdfSafeText(`${label}:`), MARGIN_X + 4, archY);
    writer.doc.setFont('helvetica', 'normal');
    writer.doc.setTextColor(...COLOR.darkText);
    writer.doc.text(pdfSafeText(val), MARGIN_X + 44, archY);
    archY += 5;
  }
  writer.y += 30;

  // Feature Inventory Modules
  writer.drawSectionBanner(
    'Version 1.0 Feature Inventory',
    `Detailed capability breakdown across ${modules.length} platform modules (${totalCapabilities} capabilities).`,
  );

  for (const mod of modules) {
    const catLabel = VERSION_CATEGORIES.find((c) => c.key === mod.category)?.label ?? mod.category;
    writer.ensureSpace(28);

    // Module Header Card Strip
    writer.doc.setFillColor(...COLOR.softBg);
    writer.doc.setDrawColor(...COLOR.border);
    writer.doc.setLineWidth(0.3);
    writer.doc.roundedRect(MARGIN_X, writer.y, CONTENT_W, 13, 2, 2, 'FD');

    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(7.5);
    writer.doc.setTextColor(...COLOR.cyan);
    writer.doc.text(pdfSafeText(catLabel).toUpperCase(), MARGIN_X + 3.5, writer.y + 4.8);

    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(10.5);
    writer.doc.setTextColor(...COLOR.darkText);
    writer.doc.text(pdfSafeText(mod.title), MARGIN_X + 3.5, writer.y + 10.5);

    writer.doc.setFont('courier', 'bold');
    writer.doc.setFontSize(8);
    writer.doc.setTextColor(...COLOR.emerald);
    writer.doc.text('v1.0', MARGIN_X + CONTENT_W - 4, writer.y + 8, { align: 'right' });

    writer.y += 16.5;

    // Summary
    writer.drawWrappedText(mod.summary, {
      fontSize: 9,
      color: COLOR.bodyText,
      lineHeight: 4.3,
    });
    writer.y += 2;

    // Capabilities bullets
    for (const cap of mod.capabilities) {
      writer.ensureSpace(6);
      writer.doc.setFillColor(...COLOR.emerald);
      writer.doc.circle(MARGIN_X + 2.5, writer.y - 1.1, 1.0, 'F');
      writer.drawWrappedText(cap, {
        x: MARGIN_X + 6,
        maxWidth: CONTENT_W - 7,
        fontSize: 8.7,
        color: COLOR.darkText,
        lineHeight: 4.2,
      });
      writer.y += 0.8;
    }

    // Routes footer line
    if (mod.routes && mod.routes.length > 0) {
      writer.y += 1;
      writer.drawWrappedText(`Routes: ${mod.routes.join('  |  ')}`, {
        x: MARGIN_X + 2,
        maxWidth: CONTENT_W - 4,
        fontSize: 7.8,
        fontFamily: 'courier',
        color: COLOR.blue,
        lineHeight: 3.8,
      });
    }

    writer.y += 5;
  }

  return writer.save('digiq-version-1.0-specification.pdf');
}

// ── 3. API Documentation PDF Exporter ──────────────────────────────────────

function formatSchemaTypeShort(
  schema: OpenApiSchemaObject | undefined,
  schemas: Record<string, OpenApiSchemaObject>,
): string {
  if (!schema) return 'any';
  if (schema.$ref) return schema.$ref.split('/').pop() ?? 'object';
  if (schema.anyOf && schema.anyOf.length > 0) {
    return schema.anyOf.map((s) => formatSchemaTypeShort(s, schemas)).join(' | ');
  }
  if (schema.oneOf && schema.oneOf.length > 0) {
    return schema.oneOf.map((s) => formatSchemaTypeShort(s, schemas)).join(' | ');
  }
  if (schema.type === 'array') {
    return `${formatSchemaTypeShort(schema.items, schemas)}[]`;
  }
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  const base = schema.type ?? (schema.properties ? 'object' : 'any');
  return schema.format ? `${base} (${schema.format})` : base;
}

export async function exportApiDocsPdf(
  docData: AdminOpenApiDocResponse,
  options?: { endpoints?: EndpointEntry[]; filterLabel?: string },
): Promise<string> {
  const logo = await loadImageAsset('digiq-logo.png');
  const schemas = docData.openapi.components?.schemas ?? {};

  // Build endpoint list if not passed
  const endpoints: EndpointEntry[] =
    options?.endpoints ??
    (() => {
      const list: EndpointEntry[] = [];
      for (const [path, pathItem] of Object.entries(docData.openapi.paths ?? {})) {
        if (!pathItem || typeof pathItem !== 'object') continue;
        for (const methodKey of ['get', 'post', 'put', 'patch', 'delete']) {
          const op = pathItem[methodKey];
          if (!op) continue;
          const tags = op.tags && op.tags.length > 0 ? op.tags : ['general'];
          const method = methodKey.toUpperCase();
          list.push({
            id: `${method}:${path}`,
            method,
            path,
            tag: tags[0],
            tags,
            summary: op.summary || op.operationId || `${method} ${path}`,
            description: op.description,
            operationId: op.operationId,
            parameters: op.parameters ?? [],
            requestBody: op.requestBody,
            responses: op.responses ?? {},
          });
        }
      }
      return list.sort((a, b) => a.tag.localeCompare(b.tag) || a.path.localeCompare(b.path));
    })();

  const groupedMap = new Map<string, EndpointEntry[]>();
  for (const ep of endpoints) {
    const arr = groupedMap.get(ep.tag) ?? [];
    arr.push(ep);
    groupedMap.set(ep.tag, arr);
  }
  const grouped = Array.from(groupedMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));

  const writer = new PdfWriter(
    'DigiQ API Documentation',
    `OpenAPI ${docData.openapi.openapi} · v${docData.metadata.version}`,
  );

  writer.drawCoverBanner({
    eyebrow: `OpenAPI ${docData.openapi.openapi} Reference`,
    title: docData.metadata.title || 'DigiQ API Documentation',
    subtitle: options?.filterLabel
      ? `Live authenticated FastAPI backend contract (Filtered: ${options.filterLabel}).`
      : `Live authenticated FastAPI backend contract covering all DigiQ portals (${docData.metadata.environment}).`,
    metaItems: [
      { label: 'API Version', value: `v${docData.metadata.version}` },
      { label: 'Endpoints', value: `${endpoints.length} Operations` },
      { label: 'Domain Groups', value: `${grouped.length} Domains` },
      { label: 'Base Path', value: docData.metadata.baseUrl || '/api' },
    ],
    logo,
  });

  // Section 1: Security, Auth & CSRF Conventions
  writer.drawSectionBanner(
    'Authentication, CSRF & Error Conventions',
    'Security contract enforced across Super Admin, Clinic, Doctor, and Patient portals.',
  );

  // Portal Auth Table
  writer.ensureSpace(24);
  writer.doc.setFont('helvetica', 'bold');
  writer.doc.setFontSize(9.5);
  writer.doc.setTextColor(...COLOR.navy);
  writer.doc.text('Portal Authentication & Session Models', MARGIN_X, writer.y);
  writer.y += 4.5;

  const colWidths = [32, 34, 34, 38, 40];
  const headers = ['Portal', 'Session Cookie', 'CSRF Cookie', 'Login Mechanism', 'Session Policy'];

  const drawAuthTableHeader = () => {
    writer.doc.setFillColor(...COLOR.softBg);
    writer.doc.setDrawColor(...COLOR.border);
    writer.doc.setLineWidth(0.25);
    writer.doc.rect(MARGIN_X, writer.y, CONTENT_W, 7, 'FD');
    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(7.5);
    writer.doc.setTextColor(...COLOR.navy);
    let cx = MARGIN_X + 2;
    headers.forEach((h, i) => {
      writer.doc.text(h, cx, writer.y + 4.8);
      cx += colWidths[i];
    });
    writer.y += 7;
  };

  drawAuthTableHeader();
  for (const auth of docData.metadata.authentication) {
    const cells = [
      pdfSafeText(auth.portal),
      pdfSafeText(auth.sessionCookie),
      pdfSafeText(auth.csrfCookie),
      pdfSafeText(auth.loginMechanism),
      pdfSafeText(auth.sessionPolicy),
    ];
    const wrappedCells = cells.map((c, i) => writer.doc.splitTextToSize(c, colWidths[i] - 3) as string[]);
    const maxLines = Math.max(...wrappedCells.map((l) => l.length));
    const rowH = Math.max(7, maxLines * 3.6 + 2.6);

    if (writer.y + rowH > BOTTOM_LIMIT) {
      writer.doc.addPage();
      writer.y = TOP_Y;
      drawAuthTableHeader();
    }

    writer.doc.setDrawColor(...COLOR.border);
    writer.doc.setLineWidth(0.2);
    writer.doc.rect(MARGIN_X, writer.y, CONTENT_W, rowH, 'S');

    let cx = MARGIN_X + 2;
    wrappedCells.forEach((lines, i) => {
      writer.doc.setFont(i === 1 || i === 2 ? 'courier' : 'helvetica', i === 0 ? 'bold' : 'normal');
      writer.doc.setFontSize(7.3);
      const cellColor = i === 1 ? COLOR.blue : i === 2 ? COLOR.teal : COLOR.darkText;
      writer.doc.setTextColor(cellColor[0], cellColor[1], cellColor[2]);
      lines.forEach((ln, li) => {
        writer.doc.text(ln, cx, writer.y + 4 + li * 3.6);
      });
      cx += colWidths[i];
    });
    writer.y += rowH;
  }
  writer.y += 6;

  // CSRF & Rate Limiting Box
  writer.ensureSpace(22);
  writer.doc.setFont('helvetica', 'bold');
  writer.doc.setFontSize(9.5);
  writer.doc.setTextColor(...COLOR.navy);
  writer.doc.text('CSRF Protection & Rate Limiting', MARGIN_X, writer.y);
  writer.y += 4.5;

  writer.drawWrappedText(docData.metadata.csrf.description, {
    fontSize: 8.5,
    color: COLOR.bodyText,
    lineHeight: 4,
  });
  writer.drawWrappedText(
    `Header: ${docData.metadata.csrf.headerName}  |  Protected Methods: ${docData.metadata.csrf.protectedMethods.join(', ')}  |  Login Rate Limit: ${docData.metadata.rateLimiting.loginPerMinute}/min  |  Max Failures: ${docData.metadata.rateLimiting.maxFailedAttempts}  |  Lockout: ${docData.metadata.rateLimiting.lockoutDurationMinutes}m`,
    {
      fontSize: 8,
      fontFamily: 'courier',
      color: COLOR.navy,
      lineHeight: 4,
    },
  );
  writer.y += 4;

  // Standard Error Codes
  writer.ensureSpace(16);
  writer.doc.setFont('helvetica', 'bold');
  writer.doc.setFontSize(9.5);
  writer.doc.setTextColor(...COLOR.navy);
  writer.doc.text('Standard Error Codes', MARGIN_X, writer.y);
  writer.y += 4.5;

  for (const err of docData.metadata.errorFormat.commonCodes) {
    writer.ensureSpace(5);
    writer.doc.setFont('courier', 'bold');
    writer.doc.setFontSize(8);
    writer.doc.setTextColor(...COLOR.rose);
    writer.doc.text(`${err.status}  ${pdfSafeText(err.code)}`, MARGIN_X + 2, writer.y);

    writer.doc.setFont('helvetica', 'normal');
    writer.doc.setFontSize(8);
    writer.doc.setTextColor(...COLOR.bodyText);
    const meaningLines = writer.doc.splitTextToSize(pdfSafeText(err.meaning), CONTENT_W - 56) as string[];
    writer.doc.text(meaningLines, MARGIN_X + 54, writer.y);
    writer.y += Math.max(4.4, meaningLines.length * 3.8);
  }
  writer.y += 6;

  // Section 2: Live Endpoint Catalog
  writer.drawSectionBanner(
    'Live Endpoint Catalog',
    `${endpoints.length} endpoints organized across ${grouped.length} domain groups.`,
  );

  for (const [tag, tagEndpoints] of grouped) {
    writer.ensureSpace(16);
    const tagLabel = tag.replace(/[-_]/g, ' ').toUpperCase();
    writer.doc.setFillColor(...COLOR.softBg);
    writer.doc.setDrawColor(...COLOR.border);
    writer.doc.setLineWidth(0.3);
    writer.doc.roundedRect(MARGIN_X, writer.y, CONTENT_W, 8.5, 1.8, 1.8, 'FD');

    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(9);
    writer.doc.setTextColor(...COLOR.navy);
    writer.doc.text(pdfSafeText(tagLabel), MARGIN_X + 3.5, writer.y + 5.7);

    writer.doc.setFont('helvetica', 'bold');
    writer.doc.setFontSize(7.8);
    writer.doc.setTextColor(...COLOR.blue);
    writer.doc.text(
      `${tagEndpoints.length} ${tagEndpoints.length === 1 ? 'endpoint' : 'endpoints'}`,
      MARGIN_X + CONTENT_W - 3.5,
      writer.y + 5.7,
      { align: 'right' },
    );
    writer.y += 11.5;

    for (const ep of tagEndpoints) {
      writer.ensureSpace(15);

      // Method Pill
      const pillColor = METHOD_COLORS[ep.method] ?? COLOR.navy;
      writer.doc.setFillColor(...pillColor);
      writer.doc.roundedRect(MARGIN_X, writer.y - 3.6, 15, 5, 1.2, 1.2, 'F');
      writer.doc.setFont('courier', 'bold');
      writer.doc.setFontSize(7.3);
      writer.doc.setTextColor(...COLOR.white);
      writer.doc.text(ep.method, MARGIN_X + 7.5, writer.y - 0.3, { align: 'center' });

      // Path
      writer.doc.setFont('courier', 'bold');
      writer.doc.setFontSize(8.5);
      writer.doc.setTextColor(...COLOR.darkText);
      const pathLines = writer.doc.splitTextToSize(pdfSafeText(ep.path), CONTENT_W - 19) as string[];
      writer.doc.text(pathLines, MARGIN_X + 18, writer.y);
      writer.y += pathLines.length * 4 + 0.5;

      // Summary
      writer.drawWrappedText(ep.summary, {
        x: MARGIN_X + 18,
        maxWidth: CONTENT_W - 19,
        fontSize: 8.3,
        color: COLOR.bodyText,
        lineHeight: 3.8,
      });

      // Parameters summary
      if (ep.parameters.length > 0) {
        const paramList = ep.parameters
          .map(
            (p) =>
              `${p.name} (${p.in}: ${formatSchemaTypeShort(p.schema, schemas)}${p.required ? ', req' : ''})`,
          )
          .join(', ');
        writer.drawWrappedText(`Params: ${paramList}`, {
          x: MARGIN_X + 18,
          maxWidth: CONTENT_W - 19,
          fontSize: 7.5,
          fontFamily: 'courier',
          color: COLOR.teal,
          lineHeight: 3.6,
        });
      }

      // Request Body schema summary
      const reqContent = ep.requestBody?.content;
      const reqMediaType = reqContent ? Object.keys(reqContent)[0] : undefined;
      const reqSchema = reqMediaType ? reqContent?.[reqMediaType]?.schema : undefined;
      if (reqSchema) {
        writer.drawWrappedText(`Body (${reqMediaType}): ${formatSchemaTypeShort(reqSchema, schemas)}`, {
          x: MARGIN_X + 18,
          maxWidth: CONTENT_W - 19,
          fontSize: 7.5,
          fontFamily: 'courier',
          color: COLOR.blue,
          lineHeight: 3.6,
        });
      }

      // Responses summary
      const respCodes = Object.entries(ep.responses)
        .map(([code, r]) => `${code}${r.description ? ` (${r.description})` : ''}`)
        .join('  |  ');
      if (respCodes) {
        writer.drawWrappedText(`Responses: ${respCodes}`, {
          x: MARGIN_X + 18,
          maxWidth: CONTENT_W - 19,
          fontSize: 7.4,
          color: COLOR.mutedText,
          lineHeight: 3.5,
        });
      }

      // Subtle divider between endpoints
      writer.doc.setDrawColor(235, 240, 248);
      writer.doc.setLineWidth(0.2);
      writer.doc.line(MARGIN_X, writer.y + 1, MARGIN_X + CONTENT_W, writer.y + 1);
      writer.y += 4.2;
    }

    writer.y += 3;
  }

  return writer.save(`digiq-api-documentation-v${docData.metadata.version}.pdf`);
}
