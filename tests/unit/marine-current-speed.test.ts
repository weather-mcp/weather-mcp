/**
 * The ocean current speed of get_marine_conditions is converted by the unit that the
 * Open-Meteo answer names. The request sets none, and the API then answers in km/h
 * (5.8 km/h off Miami on 2026-12-30), which was printed as m/s.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { formatCurrentVelocity } from '../../src/utils/marine.js';

const noaaService = {
  getStations: vi.fn().mockRejectedValue(new Error('no station coverage')),
  getGridpointDataByCoordinates: vi.fn()
} as never;

function body(unit: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    latitude: 30,
    longitude: -60,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone: 'Atlantic/Bermuda',
    timezone_abbreviation: 'AST',
    elevation: 0,
    ...(unit === undefined ? {} : { current_units: { wave_height: 'm', ocean_current_velocity: unit } }),
    current: {
      time: '2026-12-30T00:00',
      interval: 900,
      wave_height: 1,
      wave_period: 5.65,
      ocean_current_velocity: 5.8,
      ocean_current_direction: 4,
      ...overrides
    }
  };
}

async function render(service: unknown): Promise<string> {
  const result = await handleGetMarineConditions(
    { latitude: 30, longitude: -60 },
    noaaService,
    service as never,
    {} as never,
    {} as never
  );
  return result.content[0].text;
}

const renderBody = (answer: unknown): Promise<string> =>
  render({ getMarine: vi.fn().mockResolvedValue(answer) });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('get_marine_conditions: ocean current speed', () => {
  it('converts the km/h that Open-Meteo sends when no unit is asked for', async () => {
    const text = await renderBody(body('km/h'));
    expect(text).toContain('**Velocity:** 1.61 m/s (3.13 knots)\n**Direction:** N (4°)');
    expect(text).not.toContain('5.80');
  });

  it.each([
    ['m/s', 1.61, '1.61 m/s (3.13 knots)'],
    ['kn', 3.13, '1.61 m/s (3.13 knots)'],
    ['mp/h', 3.6, '1.61 m/s (3.13 knots)'],
    ['mph', 3.6, '1.61 m/s (3.13 knots)'],
    ['km/h', 5.8, '1.61 m/s (3.13 knots)'],
    ['km/h', 0, '0.00 m/s (0.00 knots)']
  ])('reads %s, with no direction too', async (unit, value, shown) => {
    expect(formatCurrentVelocity(value, unit)).toBe(shown);
    const text = await renderBody(body(unit, { ocean_current_velocity: value, ocean_current_direction: null }));
    expect(text).toContain(`## 🌀 Ocean Currents\n\n**Velocity:** ${shown}\n\n`);
  });

  it.each([
    [22.9, 'km/h', '6.36 m/s (12.37 knots)'],
    [3.32, 'mp/h', '1.48 m/s (2.89 knots)'],
    [2.76, 'm/s', '2.76 m/s (5.37 knots)']
  ])('converts to knots exactly: %f %s', (value, unit, shown) => {
    expect(formatCurrentVelocity(value, unit)).toBe(shown);
  });

  it.each([
    [-3.6, 'km/h'],
    [1e308, 'm/s'],
    [Infinity, 'kn']
  ])('prints no speed for %f %s, and keeps the direction', async (value, unit) => {
    const text = await renderBody(body(unit, { ocean_current_velocity: value }));
    expect(text).toContain('## 🌀 Ocean Currents\n\n**Direction:** N (4°)');
    expect(text).not.toContain('**Velocity:**');
  });

  it.each([[undefined], [null], [''], ['undefined'], ['ft/s'], [3.6]])(
    'prints no speed for the unit %s, and keeps the direction',
    async unit => {
      const text = await renderBody(body(unit));
      expect(text).toContain('## 🌀 Ocean Currents\n\n**Direction:** N (4°)');
      expect(text).not.toContain('**Velocity:**');
    }
  );

  // Open-Meteo: the direction of a current is where it is heading, that of waves where they come from.
  it('says that the direction of the current is the way the water flows, and of nothing else', async () => {
    const text = await renderBody(body('km/h', { ocean_current_direction: 356, wave_direction: 90 }));
    expect(text).toContain('**Direction:** N (356°), the way the water flows\n');
    expect(text).toContain('**Wave Direction:** E (90°)\n');
    expect(text.split('the way the water flows')).toHaveLength(2);
  });

  // Recorded off Waimea, 2026-12-30: speed 0.0 km/h with direction 90.
  it('gives no direction for a current that does not flow', async () => {
    const text = await renderBody(body('km/h', { ocean_current_velocity: 0, ocean_current_direction: 90 }));
    expect(text).toContain('## 🌀 Ocean Currents\n\n**Velocity:** 0.00 m/s (0.00 knots)\n\n');
    expect(text).not.toContain('the way the water flows');
  });

  it.each([[undefined], ['ft/s']])('leaves the section out for a current that does not flow in the unit %s', async unit => {
    const text = await renderBody(body(unit, { ocean_current_velocity: 0, ocean_current_direction: 90 }));
    expect(text).toContain('**Significant Wave Height:**');
    expect(text).not.toContain('Ocean Currents');
  });

  it('leaves the section out when the speed has no unit and there is no direction', async () => {
    const text = await renderBody(body(undefined, { ocean_current_direction: null }));
    expect(text).not.toContain('Ocean Currents');
  });

  it('prints no speed for a value that is not a finite number', () => {
    expect(formatCurrentVelocity(null, 'km/h')).toBeUndefined();
    expect(formatCurrentVelocity('5.8', 'km/h')).toBeUndefined();
    expect(formatCurrentVelocity(NaN, 'km/h')).toBeUndefined();
  });

  it('shows the same speed from a cached answer', async () => {
    const service = new OpenMeteoService();
    const get = vi.fn().mockResolvedValue({ data: body('km/h') });
    (service as unknown as { marineClient: { get: typeof get } }).marineClient = { get } as never;
    const first = await render(service);
    const requests = get.mock.calls.filter(call => String(call[1]?.params?.current).includes('wave_height'));
    const second = await render(service);
    const after = get.mock.calls.filter(call => String(call[1]?.params?.current).includes('wave_height'));
    expect(requests).toHaveLength(1);
    expect(after).toHaveLength(1);
    expect(requests[0][1].params).not.toHaveProperty('wind_speed_unit');
    expect(first).toContain('1.61 m/s (3.13 knots)');
    expect(second).toContain('1.61 m/s (3.13 knots)');
  });
});
