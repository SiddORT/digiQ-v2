import fs from 'node:fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';

import runtimeErrorOverlay from '@replit/vite-plugin-runtime-error-modal';

function normalizeSiteUrl(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSitemapXml(siteUrl: string): string {
  const loc = siteUrl ? `${siteUrl}/` : '/';
  const comment = siteUrl
    ? ''
    : '<!-- Set VITE_SITE_URL or SITE_URL at build time for an absolute production homepage URL -->\n';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `${comment}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    '  <url>',
    `    <loc>${escapeXml(loc)}</loc>`,
    '    <changefreq>weekly</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
    '</urlset>',
    '',
  ].join('\n');
}

function digiqSeoPlugin(): Plugin {
  const configuredSiteUrl = normalizeSiteUrl(
    process.env.VITE_SITE_URL || process.env.SITE_URL,
  );
  const publicDir = path.resolve(import.meta.dirname, 'public');
  const outDir = path.resolve(import.meta.dirname, 'dist/public');

  return {
    name: 'digiq-seo',
    transformIndexHtml(html) {
      if (!configuredSiteUrl) return html;

      const homepageUrl = `${configuredSiteUrl}/`;
      const ogImageUrl = `${configuredSiteUrl}/hero-clinic-after.jpg`;
      const logoUrl = `${configuredSiteUrl}/digiq-logo.png`;

      let updated = html
        .replaceAll('content="/hero-clinic-after.jpg"', `content="${ogImageUrl}"`)
        .replace(
          /(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/,
          (_match, open: string, jsonText: string, close: string) => {
            try {
              const parsed = JSON.parse(jsonText);
              if (Array.isArray(parsed['@graph'])) {
                for (const node of parsed['@graph']) {
                  if (node && typeof node === 'object') {
                    node.url = homepageUrl;
                    if (node.logo === '/digiq-logo.png') node.logo = logoUrl;
                    if (node.image === '/hero-clinic-after.jpg') node.image = ogImageUrl;
                  }
                }
              }
              return `${open}\n      ${JSON.stringify(parsed, null, 2).replace(/\n/g, '\n      ')}\n    ${close}`;
            } catch {
              return `${open}${jsonText}${close}`;
            }
          },
        );

      return {
        html: updated,
        tags: [
          {
            tag: 'link',
            attrs: { rel: 'canonical', href: homepageUrl },
            injectTo: 'head',
          },
          {
            tag: 'meta',
            attrs: { property: 'og:url', content: homepageUrl },
            injectTo: 'head',
          },
        ],
      };
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqPath = (req.url || '').split('?')[0];
        if (reqPath !== '/sitemap.xml' && reqPath !== '/robots.txt') {
          return next();
        }

        const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
          .split(',')[0]
          .trim();
        const proto = forwardedProto || 'http';
        const host = req.headers.host;
        const origin = configuredSiteUrl || (host ? `${proto}://${host}` : '');

        if (reqPath === '/sitemap.xml') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          res.end(buildSitemapXml(origin));
          return;
        }

        if (reqPath === '/robots.txt') {
          const robotsPath = path.join(publicDir, 'robots.txt');
          const baseRobots = fs.existsSync(robotsPath)
            ? fs.readFileSync(robotsPath, 'utf-8').trimEnd()
            : 'User-agent: *\nAllow: /$\nDisallow: /';
          const body = origin
            ? `${baseRobots}\n\nSitemap: ${origin}/sitemap.xml\n`
            : `${baseRobots}\n`;
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(body);
          return;
        }

        next();
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: buildSitemapXml(configuredSiteUrl),
      });
    },
    closeBundle() {
      if (!configuredSiteUrl) return;
      const builtRobots = path.join(outDir, 'robots.txt');
      if (!fs.existsSync(builtRobots)) return;
      const current = fs.readFileSync(builtRobots, 'utf-8');
      if (!/^Sitemap:/m.test(current)) {
        fs.writeFileSync(
          builtRobots,
          `${current.trimEnd()}\n\nSitemap: ${configuredSiteUrl}/sitemap.xml\n`,
          'utf-8',
        );
      }
    },
  };
}

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

export default defineConfig({
  base: basePath,
  plugins: [
    react(),
    tailwindcss(),
    digiqSeoPlugin(),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== 'production' &&
    process.env.REPL_ID !== undefined
      ? [
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
