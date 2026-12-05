import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  NWS_INVALID_PARAMETER_TYPE,
  NWS_POINT_OUT_OF_BOUNDS_DETAIL,
  isNwsAlertsRequestUrl,
  isNwsAlertsPointOutOfBounds,
  nwsOutOfBoundsAlertsText,
} from '../../src/utils/nwsOutOfBounds.js';

const captured: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);
const ACTIVE = '/alerts/active?point=28.2072,-177.3735';
const ALL = '/alerts?point=28.2072,-177.3735';
const good = { type: NWS_INVALID_PARAMETER_TYPE, detail: NWS_POINT_OUT_OF_BOUNDS_DETAIL };

describe('isNwsAlertsPointOutOfBounds', () => {
  it('matches the captured Midway body on both alerts paths', () => {
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, captured)).toBe(true);
    expect(isNwsAlertsPointOutOfBounds(ALL, 400, captured)).toBe(true);
  });

  it('constants equal the captured wire values', () => {
    const c = captured as { type: string; detail: string };
    expect(c.type).toBe(NWS_INVALID_PARAMETER_TYPE);
    expect(c.detail).toBe(NWS_POINT_OUT_OF_BOUNDS_DETAIL);
  });

  it.each([404, 500, 200, 429, '400', undefined])('status %s is false', (status) => {
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, status, good)).toBe(false);
  });

  it.each([
    ['other problem type', { ...good, type: 'https://api.weather.gov/problems/InvalidPoint' }],
    ['other host', { ...good, type: 'https://example.com/problems/InvalidParameter' }],
    ['absent type', { detail: good.detail }],
    ['non-string type', { ...good, type: 42 }],
    ['truncated detail', { ...good, detail: 'Parameter "point" is invalid' }],
    ['appended detail', { ...good, detail: `${good.detail}; and more` }],
    ['absent detail', { type: good.type }],
    ['numeric detail', { ...good, detail: 42 }],
  ])('%s is false', (_n, body) => {
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, body)).toBe(false);
  });

  it('trims surrounding whitespace on detail', () => {
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, { ...good, detail: `  ${good.detail}\n` })).toBe(true);
  });

  it.each([['empty string', ''], ['null', null], ['string', 'string'], ['array', []], ['empty object', {}], ['undefined', undefined]])(
    'body %s is false',
    (_n, body) => {
      expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, body)).toBe(false);
    }
  );

  it('ignores inherited type and detail', () => {
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, Object.create(good))).toBe(false);
    expect(isNwsAlertsPointOutOfBounds(ACTIVE, 400, Object.create({ type: good.type }, { detail: { value: good.detail, enumerable: true } }))).toBe(false);
  });

  it.each([
    ['points path', '/points/28.2072,-177.3735'],
    ['gridpoints path', '/gridpoints/HFO/1,1/forecast'],
    ['undefined', undefined],
    ['number', 42],
    ['absolute URL', 'https://api.weather.gov/alerts/active?point=1,2'],
    ['no query', '/alerts/active'],
  ])('URL gate: %s is false with a matching body', (_n, url) => {
    expect(isNwsAlertsPointOutOfBounds(url, 400, good)).toBe(false);
  });
});

describe('isNwsAlertsRequestUrl', () => {
  it('accepts the two built paths only', () => {
    expect(isNwsAlertsRequestUrl(ACTIVE)).toBe(true);
    expect(isNwsAlertsRequestUrl(ALL)).toBe(true);
    expect(isNwsAlertsRequestUrl('/alerts/types')).toBe(false);
    expect(isNwsAlertsRequestUrl(null)).toBe(false);
  });
});

describe('nwsOutOfBoundsAlertsText', () => {
  const text = nwsOutOfBoundsAlertsText();

  it('states the refusal, the unchecked sources and that it is not an all-clear', () => {
    expect(text).toBe(
      'The National Weather Service answered that this point is outside its alert area. No other official alert source was checked for this answer.\n\n' +
        '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.'
    );
    expect(text).toContain('This is not an all-clear');
  });

  it('never reads as an all-clear or an outage', () => {
    for (const bad of ['not yet available', 'unavailable', '✅', 'No active weather alerts', '# Weather Alerts']) {
      expect(text).not.toContain(bad);
    }
  });
});
