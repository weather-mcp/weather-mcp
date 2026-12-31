import { describe, it, expect } from 'vitest';
import {
  FORECAST_COLD_DAY_GATE_F,
  FORECAST_HEAT_DAY_GATE_F,
  calculateSimplifiedWbgtF,
  calculateWindChillF,
  pickDailyThermalPeaks,
  type ThermalHourSeries,
} from '../../src/utils/thermalStress.js';

const D = '2026-07-01';

function series(
  rows: Array<{
    time: string;
    t?: number | null;
    rh?: number | null;
    w?: number | null;
    day?: number | null;
    cloud?: number | null;
  }>
): ThermalHourSeries {
  return {
    time: rows.map(r => r.time),
    temperatureF: rows.map(r => (r.t === undefined ? null : r.t)),
    relativeHumidity: rows.map(r => (r.rh === undefined ? null : r.rh)),
    windMph: rows.map(r => (r.w === undefined ? null : r.w)),
    isDay: rows.map(r => (r.day === undefined ? null : r.day)),
    cloudCover: rows.map(r => (r.cloud === undefined ? null : r.cloud)),
  };
}

describe('forecast thermal day gates', () => {
  it('pins each constant to its settled literal', () => {
    expect(FORECAST_HEAT_DAY_GATE_F).toBe(79);
    expect(FORECAST_COLD_DAY_GATE_F).toBe(19);
  });

  it('cold gate is a superset: above 19 F no wind 3-200 mph rounds to -18 or below', () => {
    let worst = Infinity;
    for (let i = 0; i <= 620; i++) {
      const t = 19 + i / 20 + 0.05; // 19.05 .. 50.05 by division, never repeated addition
      if (t > 50) break;
      for (let j = 0; j <= 394; j++) {
        const w = 3 + j / 2; // 3 .. 200
        const wc = calculateWindChillF(t, w);
        expect(wc).not.toBeNull();
        const shown = Number((wc as number).toFixed(0));
        if (shown < worst) worst = shown;
        if (shown <= -18) throw new Error(`t=${t} w=${w} wc=${wc}`);
      }
    }
    expect(worst).toBeGreaterThan(-18);
  });

  it('heat gate is a superset: below 79 F every hour is under the 80 F air floor, or its rounded WBGT is under 80', () => {
    for (let i = 0; i < 2380; i++) {
      const t = -40 + i / 20; // -40 .. 78.95
      if (t >= 79) break;
      for (let rh = 0; rh <= 100; rh++) {
        const wbgt = calculateSimplifiedWbgtF(t, rh) as number;
        const ok = t < 80 || Number(wbgt.toFixed(0)) < 80;
        if (!ok) throw new Error(`t=${t} rh=${rh}`);
      }
    }
  });
});

describe('pickDailyThermalPeaks heat', () => {
  it('picks the highest WBGT; a later tie loses to the earliest hour', () => {
    const s = series([
      { time: `${D}T12:00`, t: 90, rh: 50, w: 5 },
      { time: `${D}T13:00`, t: 92, rh: 60, w: 5 },
      { time: `${D}T14:00`, t: 92, rh: 60, w: 5 },
      { time: `${D}T15:00`, t: 85, rh: 40, w: 5 },
    ]);
    const heat = pickDailyThermalPeaks(s, [D], 80).get(D)?.heat;
    expect(heat?.time).toBe(`${D}T13:00`);
    expect(heat?.wbgtF).toBeCloseTo(94.78556842025372, 9);
    expect(heat?.wbgtF).toBe(calculateSimplifiedWbgtF(92, 60));
    // distinct candidate, lower
    expect(calculateSimplifiedWbgtF(90, 50) as number).toBeCloseTo(88.94761877678762, 9);
  });

  it('an earlier hour that is strictly higher beats a later lower one', () => {
    const s = series([
      { time: `${D}T11:00`, t: 92, rh: 60 },
      { time: `${D}T12:00`, t: 90, rh: 50 },
    ]);
    expect(pickDailyThermalPeaks(s, [D], 80).get(D)?.heat?.time).toBe(`${D}T11:00`);
  });

  it('applies the air floor: 79.9 F is excluded at 80, included at 79', () => {
    const s = series([{ time: `${D}T13:00`, t: 79.9, rh: 100 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).has(D)).toBe(false);
    expect(pickDailyThermalPeaks(s, [D], 79).get(D)?.heat?.wbgtF).toBeCloseTo(90.82582274312648, 9);
  });

  it('an hour exactly at the air floor is included (>=, not >)', () => {
    const s = series([{ time: `${D}T13:00`, t: 80, rh: 100 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).get(D)?.heat?.wbgtF).toBe(calculateSimplifiedWbgtF(80, 100));
  });

  it('skips a null temperature beside a 0 RH, and a null RH beside a real temperature', () => {
    const s = series([
      { time: `${D}T12:00`, t: null, rh: 0 },
      { time: `${D}T13:00`, t: 95, rh: null },
      { time: `${D}T14:00`, t: Number.NaN, rh: 50 },
      { time: `${D}T15:00`, t: 95, rh: Number.NaN },
    ]);
    expect(pickDailyThermalPeaks(s, [D], 80).has(D)).toBe(false);
  });

  it('treats RH 0 as a real reading', () => {
    const s = series([{ time: `${D}T13:00`, t: 95, rh: 0 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).get(D)?.heat?.wbgtF).toBe(calculateSimplifiedWbgtF(95, 0));
  });

  describe('sun mapping', () => {
    const peak = (day: number | null, cloud: number | null) =>
      pickDailyThermalPeaks(series([{ time: `${D}T13:00`, t: 92, rh: 60, day, cloud }]), [D], 80).get(D)?.heat
        ?.sunExposure;
    it('maps night, overcast and unknown', () => {
      expect(peak(0, 95)).toBe('night');
      expect(peak(null, 95)).toBe('overcast');
      expect(peak(1, 95)).toBe('overcast');
      expect(peak(1, 93)).toBeNull();
      expect(peak(null, 93)).toBeNull();
      expect(peak(null, null)).toBeNull();
      expect(peak(1, 94)).toBe('overcast');
      expect(peak(0, null)).toBe('night');
    });
    it('NaN cloud cover is unknown, never overcast', () => {
      expect(peak(1, Number.NaN)).toBeNull();
    });
  });
});

describe('pickDailyThermalPeaks cold', () => {
  it('picks the lowest wind chill; a later tie loses to the earliest hour', () => {
    const s = series([
      { time: `${D}T05:00`, t: -5, w: 30 },
      { time: `${D}T06:00`, t: -10, w: 20 },
      { time: `${D}T07:00`, t: -10, w: 20 },
    ]);
    const cold = pickDailyThermalPeaks(s, [D], 80).get(D)?.cold;
    expect(cold?.time).toBe(`${D}T06:00`);
    expect(cold?.basis).toBe('windChill');
    expect(cold?.effectiveF).toBeCloseTo(-35.11422487011714, 9);
    expect(calculateWindChillF(-5, 30) as number).toBeCloseTo(-32.655798450601736, 9);
  });

  it('calm carve-out: 2 mph at -20 F is the air temperature itself', () => {
    const s = series([{ time: `${D}T05:00`, t: -20, w: 2 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).get(D)?.cold).toEqual({
      time: `${D}T05:00`,
      effectiveF: -20,
      basis: 'airTempCalm',
      sampleIndex: 0,
    });
  });

  it('a calm hour can still lose to a windy hour, and win when colder', () => {
    const windy = series([
      { time: `${D}T05:00`, t: -20, w: 2 },
      { time: `${D}T06:00`, t: -10, w: 20 },
    ]);
    expect(pickDailyThermalPeaks(windy, [D], 80).get(D)?.cold?.time).toBe(`${D}T06:00`);
    const calm = series([
      { time: `${D}T05:00`, t: -40, w: 2 },
      { time: `${D}T06:00`, t: -10, w: 20 },
    ]);
    expect(pickDailyThermalPeaks(calm, [D], 80).get(D)?.cold?.basis).toBe('airTempCalm');
  });

  it('skips a null or NaN wind on a cold hour, never reading it as 0 or calm', () => {
    const s = series([
      { time: `${D}T05:00`, t: -30, w: null },
      { time: `${D}T06:00`, t: -30, w: Number.NaN },
    ]);
    expect(pickDailyThermalPeaks(s, [D], 80).has(D)).toBe(false);
  });

  it('wind 0 is a real calm reading', () => {
    const s = series([{ time: `${D}T05:00`, t: -30, w: 0 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).get(D)?.cold?.basis).toBe('airTempCalm');
  });

  it('an hour above 50 F contributes nothing to the cold side', () => {
    const s = series([{ time: `${D}T14:00`, t: 51, w: 1 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).has(D)).toBe(false);
  });

  it('a null temperature is skipped, never 0', () => {
    const s = series([{ time: `${D}T05:00`, t: null, w: 30 }]);
    expect(pickDailyThermalPeaks(s, [D], 80).has(D)).toBe(false);
  });
});

describe('pickDailyThermalPeaks dates', () => {
  it('ignores hours of dates not listed, and keeps each date apart', () => {
    const s = series([
      { time: '2026-06-30T13:00', t: 99, rh: 90, w: 5 },
      { time: `${D}T13:00`, t: 92, rh: 60, w: 5 },
      { time: '2026-07-02T13:00', t: 99, rh: 90, w: 5 },
    ]);
    const out = pickDailyThermalPeaks(s, [D], 80);
    expect([...out.keys()]).toEqual([D]);
    expect(out.get(D)?.heat?.time).toBe(`${D}T13:00`);
    const both = pickDailyThermalPeaks(s, [D, '2026-07-02'], 80);
    expect([...both.keys()].sort()).toEqual([D, '2026-07-02']);
  });

  it('a date with only a heat side has no cold entry, and vice versa', () => {
    const s = series([
      { time: `${D}T13:00`, t: 92, rh: 60, w: 1 },
      { time: '2026-01-01T05:00', t: -20, rh: 50, w: 20 },
    ]);
    const out = pickDailyThermalPeaks(s, [D, '2026-01-01'], 80);
    expect(out.get(D)?.cold).toBeUndefined();
    expect(out.get(D)?.heat).toBeDefined();
    expect(out.get('2026-01-01')?.heat).toBeUndefined();
    expect(out.get('2026-01-01')?.cold).toBeDefined();
  });
});
