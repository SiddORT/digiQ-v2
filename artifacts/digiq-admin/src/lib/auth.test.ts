import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { adminApiUrl, adminFetchJson } from './auth.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('adminApiUrl', () => {
  it('prepends BASE_URL and /api for bare relative paths', () => {
    assert.equal(adminApiUrl('/clinics/free-trials', '/'), '/api/clinics/free-trials');
    assert.equal(adminApiUrl('clinics/free-trials', '/'), '/api/clinics/free-trials');
    assert.equal(
      adminApiUrl('/clinics/paid-plans?status=active&page=1', '/'),
      '/api/clinics/paid-plans?status=active&page=1',
    );
  });

  it('supports non-root Vite BASE_URL values with or without trailing slash', () => {
    assert.equal(adminApiUrl('/clinics/free-trials', '/admin/'), '/admin/api/clinics/free-trials');
    assert.equal(adminApiUrl('/clinics/free-trials', '/admin'), '/admin/api/clinics/free-trials');
    assert.equal(adminApiUrl('clinics/free-trials', '/admin/'), '/admin/api/clinics/free-trials');
  });

  it('is idempotent when the path already includes BASE_URL and/or /api', () => {
    assert.equal(adminApiUrl('/api/clinics/free-trials', '/'), '/api/clinics/free-trials');
    assert.equal(adminApiUrl('api/clinics/free-trials', '/'), '/api/clinics/free-trials');
    assert.equal(
      adminApiUrl('/admin/api/clinics/free-trials', '/admin/'),
      '/admin/api/clinics/free-trials',
    );
    assert.equal(
      adminApiUrl('/api/clinics/free-trials', '/admin/'),
      '/admin/api/clinics/free-trials',
    );
    assert.equal(
      adminApiUrl('/admin/clinics/free-trials', '/admin/'),
      '/admin/api/clinics/free-trials',
    );
  });

  it('does not strip paths whose first segment merely starts with "api"', () => {
    assert.equal(adminApiUrl('/api-keys', '/'), '/api/api-keys');
    assert.equal(adminApiUrl('api-keys/rotate', '/admin/'), '/admin/api/api-keys/rotate');
  });

  it('handles root and query-only paths cleanly', () => {
    assert.equal(adminApiUrl('', '/'), '/api');
    assert.equal(adminApiUrl('/api', '/admin/'), '/admin/api');
    assert.equal(adminApiUrl('?page=1', '/'), '/api?page=1');
  });

  it('rejects absolute or protocol-relative URLs', () => {
    assert.throws(() => adminApiUrl('https://example.com/api/clinics', '/'));
    assert.throws(() => adminApiUrl('//example.com/api/clinics', '/'));
  });
});

describe('adminFetchJson', () => {
  it('resolves bare relative paths with the /api prefix before calling fetch', async () => {
    let capturedUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const data = await adminFetchJson<{ items: unknown[] }>('/clinics/free-trials?page=1');
    assert.equal(capturedUrl, '/api/clinics/free-trials?page=1');
    assert.deepEqual(data, { items: [] });
  });

  it('keeps already-prefixed /api paths without duplicating /api', async () => {
    let capturedUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      capturedUrl = String(input);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const data = await adminFetchJson<{ ok: boolean }>('/api/clinics/paid-plans');
    assert.equal(capturedUrl, '/api/clinics/paid-plans');
    assert.deepEqual(data, { ok: true });
  });
});
