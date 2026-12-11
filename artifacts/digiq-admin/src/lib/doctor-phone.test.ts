import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeLocalDoctorPhone,
  stripMatchingCountryCode,
} from './doctor-phone.ts';

describe('stripMatchingCountryCode', () => {
  it('strips an explicit + country code matching phoneCountryCode', () => {
    assert.equal(stripMatchingCountryCode('+919372536005', '+91'), '9372536005');
    assert.equal(stripMatchingCountryCode('+91 9372536005', '+91'), '9372536005');
    assert.equal(stripMatchingCountryCode('+91-93725-36005', '+91'), '93725-36005');
    assert.equal(stripMatchingCountryCode('+14155550199', '+1'), '4155550199');
    assert.equal(stripMatchingCountryCode('+1 (415) 555-0199', '+1'), '(415) 555-0199');
    assert.equal(stripMatchingCountryCode('+971 50 123 4567', '+971'), '50 123 4567');
  });

  it('strips an explicit 00 international prefix matching phoneCountryCode', () => {
    assert.equal(stripMatchingCountryCode('00919372536005', '+91'), '9372536005');
    assert.equal(stripMatchingCountryCode('0091 9372536005', '+91'), '9372536005');
  });

  it('strips bare duplicated country code digits when total digits exceed 10', () => {
    assert.equal(stripMatchingCountryCode('919372536005', '+91'), '9372536005');
    assert.equal(stripMatchingCountryCode('91 9372536005', '+91'), '9372536005');
    assert.equal(stripMatchingCountryCode('14155550199', '+1'), '4155550199');
  });

  it('preserves valid 10-digit local numbers that start with the country code digits', () => {
    assert.equal(stripMatchingCountryCode('9123456789', '+91'), '9123456789');
    assert.equal(stripMatchingCountryCode('+919123456789', '+91'), '9123456789');
    // Idempotent when called again on the stripped result
    assert.equal(
      stripMatchingCountryCode(stripMatchingCountryCode('+919123456789', '+91'), '+91'),
      '9123456789',
    );
  });

  it('does not strip a different country code or leave an invalid stub', () => {
    assert.equal(stripMatchingCountryCode('+447911123456', '+91'), '+447911123456');
    assert.equal(stripMatchingCountryCode('+9191', '+91'), '+9191');
    assert.equal(stripMatchingCountryCode('+91', '+91'), '+91');
    assert.equal(stripMatchingCountryCode('', '+91'), '');
    assert.equal(stripMatchingCountryCode(null, '+91'), '');
  });
});

describe('normalizeLocalDoctorPhone', () => {
  it('returns digits-only local phone without duplicating the country code', () => {
    assert.equal(normalizeLocalDoctorPhone('+919372536005', '+91'), '9372536005');
    assert.equal(normalizeLocalDoctorPhone('+91 93725-36005', '+91'), '9372536005');
    assert.equal(normalizeLocalDoctorPhone('919372536005', '+91'), '9372536005');
    assert.equal(normalizeLocalDoctorPhone('9123456789', '+91'), '9123456789');
    assert.equal(normalizeLocalDoctorPhone('   ', '+91'), null);
  });
});
