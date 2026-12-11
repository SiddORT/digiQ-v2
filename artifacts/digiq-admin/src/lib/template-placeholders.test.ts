import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractTemplatePlaceholders,
  findUnrecognizedPlaceholders,
} from './template-placeholders.ts';

describe('extractTemplatePlaceholders', () => {
  it('extracts unique placeholders in order of first appearance across inputs', () => {
    const result = extractTemplatePlaceholders([
      'Token {{token_code}} at {{clinic_name}}',
      'Dear {{ patient_name }}, token {{token_code}} is confirmed.',
    ]);
    assert.deepEqual(result, ['token_code', 'clinic_name', 'patient_name']);
  });

  it('ignores empty braces and single-brace CSS blocks', () => {
    const html =
      '<style>@media (max-width: 600px) { .card { padding: 12px; } }</style>' +
      '<p>Hello {{}} {{   }} {{patient_name}}</p>';
    assert.deepEqual(extractTemplatePlaceholders(html), ['patient_name']);
  });

  it('does not span across newlines when braces are unclosed', () => {
    const text = 'Broken {{open\nline two}} and valid {{token_code}}';
    assert.deepEqual(extractTemplatePlaceholders(text), ['token_code']);
  });
});

describe('findUnrecognizedPlaceholders', () => {
  const cancellationVariables = [
    'patient_name',
    'token_code',
    'doctor_name',
    'clinic_name',
    'booking_date',
    'slot_time',
    'tentative_time',
    'reason',
  ];

  it('returns an empty list when all placeholders are in the allowed variables list', () => {
    const body =
      'Hi {{patient_name}}, your token {{ token_code }} with {{doctor_name}} at {{clinic_name}} on {{booking_date}} ({{tentative_time}}) was cancelled. Reason: {{reason}}.';
    assert.deepEqual(findUnrecognizedPlaceholders(body, cancellationVariables), []);
  });

  it('detects hyphenated typos such as {{patient-name}}', () => {
    const body =
      'Dear {{patient-name}}, your appointment ({{token_code}}) at {{clinic_name}} was cancelled.';
    assert.deepEqual(
      findUnrecognizedPlaceholders(body, cancellationVariables),
      ['patient-name'],
    );
  });

  it('detects misspelled keys, case mismatches, spaces, and variables not allowed for this template', () => {
    const subject = 'Cancelled: {{PATIENT_NAME}} — OTP {{otp}}';
    const body =
      '<p>Hi {{patinet_name}}, slot {{slot time}} at {{clinic.name}} ({{otp}}).</p>';
    assert.deepEqual(
      findUnrecognizedPlaceholders([subject, body], cancellationVariables),
      ['PATIENT_NAME', 'otp', 'patinet_name', 'slot time', 'clinic.name'],
    );
  });

  it('flags all placeholders when the template allows no variables', () => {
    assert.deepEqual(
      findUnrecognizedPlaceholders('Hello {{patient_name}}', []),
      ['patient_name'],
    );
  });

  it('returns an empty list when the text has no placeholders', () => {
    assert.deepEqual(
      findUnrecognizedPlaceholders(['Plain subject', '<p>Plain body</p>'], cancellationVariables),
      [],
    );
  });
});
