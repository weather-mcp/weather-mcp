/**
 * US gauges in the radius that have no block of their own and have a flood category are named above the
 * blocks (safety review of 2026-12-30, S1). Through `handleGetRiverConditions`, with the service stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NWPSGauge } from '../../src/types/noaa.js';

const BOSTON = { latitude: 42.3601, longitude: -71.0589 };
const NOW = '2026-11-10T12:00:00Z';
const FRESH = '2026-11-10T11:00:00Z';
const AHEAD = '2026-11-11T12:00:00Z';

type Detail = 'summary' | 'standard' | 'full';

function status(category: unknown, validTime = FRESH, primary = 4.2): Record<string, unknown> {
  return { primary, secondary: 0.05, validTime, primaryUnit: 'ft', secondaryUnit: 'kcfs', floodCategory: category };
}
const placeholder = (category: unknown): Record<string, unknown> => ({
  primary: -999, secondary: -999, validTime: '0001-01-01T00:00:00Z', primaryUnit: '', secondaryUnit: '', floodCategory: category
});
const quiet = { observed: status('no_flooding'), forecast: status('no_flooding', AHEAD) };

/** The gauges stand 1.11 km apart to the north, in the order given. */
function gauges(statuses: ReadonlyArray<Record<string, unknown>>, name?: string): NWPSGauge[] {
  return statuses.map((entry, i) => ({
    lid: `G${i + 1}`,
    name: i >= 5 && name !== undefined ? name : `Gauge ${i + 1}`,
    latitude: BOSTON.latitude + 0.01 * (i + 1),
    longitude: BOSTON.longitude,
    state: { abbreviation: 'MA', name: 'Massachusetts' },
    status: entry
  }) as unknown as NWPSGauge);
}
const beyondFive = (...rest: Array<Record<string, unknown>>): NWPSGauge[] =>
  gauges([quiet, quiet, quiet, quiet, quiet, ...rest]);

async function render(list: NWPSGauge[], detail: Detail = 'standard', own: unknown = {}, series: unknown = {}): Promise<string> {
  const noaa = {
    getNWPSGaugesInBoundingBox: vi.fn(async () => list),
    getNWPSGauge: vi.fn(async () => own),
    getNWPSStageFlow: vi.fn(async () => series)
  } as unknown as NOAAService;
  const result = await handleGetRiverConditions(
    { ...BOSTON, radius: 100, source: 'noaa', detail }, noaa, {} as unknown as LocationStore, {} as unknown as GeocodingService
  );
  expect(result.isError).toBeUndefined();
  return result.content[0].text;
}

/** What stands between the count of the gauges and the first gauge block. */
function above(text: string): string {
  const start = text.indexOf('**\n\n', text.indexOf('📊 **Found')) + 4;
  return text.slice(start, text.indexOf('## Gauge 1\n'));
}

const FULL_ADVICE = '*Use `detail="full"` to show the nearest 25 gauges.*\n\n';
const NEAR_ADVICE = '*To see such a gauge, ask for a place nearer to it.*\n\n';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(NOW));
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('US gauges with a flood category and no block', () => {
  it.each(['summary', 'standard'] as const)('names them at %s, the worst first and then the nearest', async detail => {
    const text = await render(beyondFive(
      { observed: status('action'), forecast: status('moderate', AHEAD) },
      { observed: status('major'), forecast: status('major', AHEAD) },
      { observed: status('moderate') },
      quiet
    ), detail);
    expect(above(text)).toBe(
      '🔴🔴 **Not shown below: NOAA gives a flood category of ACTION or higher for 3 of the 4 gauges further away.** ' +
      'The worst first: Gauge 7, 7.8 km (4.8 mi): MAJOR now, MAJOR in the forecast; ' +
      'Gauge 6, 6.7 km (4.1 mi): ACTION now, MODERATE in the forecast; ' +
      `Gauge 8, 8.9 km (5.5 mi): MODERATE now.\n\n${FULL_ADVICE}`
    );
  });

  it('adds nothing when every gauge has a block', async () => {
    const list = gauges([quiet, { observed: status('major') }]);
    expect(above(await render(list))).toBe('');
    expect(above(await render(beyondFive({ observed: status('major') }), 'full'))).toBe('');
  });

  it.each(['no_flooding', 'not_defined', 'low_threshold', 'out_of_service', 'obs_not_current', 'fcst_not_current', '', null, undefined])(
    'says nothing about the category %s',
    async category => {
      const text = await render(beyondFive({ observed: status(category), forecast: status(category, AHEAD) }));
      expect(above(text)).toBe('');
      expect(text).toContain('*Note: 1 additional gauge found within radius (showing nearest 5 only — use detail="full" for more)*');
    }
  );

  it('says that a reading is old and that a forecast has passed, and keeps the category', async () => {
    const text = await render(beyondFive(
      { observed: status('minor', '2026-11-08T12:00:00Z'), forecast: status('major', '2026-11-10T06:00:00Z') }
    ));
    expect(above(text)).toBe(
      '🔴🔴 **Not shown below: NOAA gives a flood category of ACTION or higher for the 1 gauge further away.** ' +
      `Gauge 6, 6.7 km (4.1 mi): MINOR in a reading that is 2 days old, MAJOR in a forecast whose time has passed.\n\n${FULL_ADVICE}`
    );
  });

  it('keeps a category whose time cannot be read', async () => {
    const text = await render(beyondFive({ observed: status('moderate', '2026-02-30T00:00:00Z'), forecast: status('minor', 'soon') }));
    expect(above(text)).toContain(
      'Gauge 6, 6.7 km (4.1 mi): MODERATE (it is not known for what time), MINOR in a forecast (it is not known for what time).'
    );
  });

  it('names a category that is no text and a word that is not known, and gives neither a level', async () => {
    const text = await render(beyondFive(
      { observed: status(4) },
      { observed: status('no_flooding'), forecast: status('record_flooding', AHEAD) },
      { observed: placeholder({ a: 1 }) }
    ));
    expect(above(text)).toBe(
      '⚪ **Not shown below: for the 3 gauges further away NOAA sent a flood category that this server cannot read or does not know. That is not an all-clear.** ' +
      'Gauge 6, 6.7 km (4.1 mi): a category that cannot be read; ' +
      'Gauge 7, 7.8 km (4.8 mi): "record flooding" in the forecast; ' +
      `Gauge 8, 8.9 km (5.5 mi): a category that cannot be read.\n\n${FULL_ADVICE}`
    );
  });

  it('puts a gauge with a level and an unreadable other category among the levels', async () => {
    const text = await render(beyondFive({ observed: status('minor'), forecast: status(7, AHEAD) }));
    expect(above(text)).toContain('Gauge 6, 6.7 km (4.1 mi): MINOR now, a forecast category that cannot be read.');
    expect(above(text)).toContain(
      'for the 1 gauge further away NOAA sent a flood category that this server cannot read or does not know. That is not an all-clear.** ' +
      'Gauge 6, 6.7 km (4.1 mi): a forecast category that cannot be read.'
    );
  });

  it.each(['summary', 'standard', 'full'] as const)('says at %s that a category is unknown when the level line has no place for the gauge', async detail => {
    const [quietCount, majorCount] = detail === 'full' ? [25, 10] : [5, 5];
    const text = above(await render(gauges([
      ...Array.from({ length: quietCount }, () => quiet),
      ...Array.from({ length: majorCount }, () => ({ observed: status('major') })),
      { observed: status('action'), forecast: status('new_word', AHEAD) }
    ]), detail));
    expect(text).toContain('; and 1 more (1 ACTION).');
    expect(text).toMatch(/⚪ \*\*Not shown below: for 1 of the \d+ gauges .* mi\): "new word" in the forecast\.\n/);
  });

  it.each([1_000, 86_400_000])('never calls a reading that is stamped %d ms ahead current', async ms => {
    const at = (offset: number): string => new Date(Date.parse(NOW) + offset).toISOString();
    expect(above(await render(beyondFive({ observed: status('major', at(ms)) }))))
      .toContain('MAJOR in a reading with a time that is still ahead.');
    expect(above(await render(beyondFive({ observed: status('major', at(0)) })))).toContain('MAJOR now.');
    expect(above(await render(beyondFive({ observed: status('major', at(-ms / 100)) })))).toContain('MAJOR now.');
  });

  it('ignores a placeholder, as the gauge block does', async () => {
    const text = await render(beyondFive({ observed: placeholder('major'), forecast: placeholder(3) }));
    expect(above(text)).toBe('');
  });

  it('does not fail on a gauge with a status that is no object', async () => {
    const text = await render(beyondFive({ observed: null, forecast: 'x' }, { observed: status('minor') }));
    expect(above(text)).toContain('Gauge 7, 7.8 km (4.8 mi): MINOR now.');
  });

  it('limits the names and counts the rest by category', async () => {
    const rest = [
      ...Array.from({ length: 6 }, () => ({ observed: status('action') })),
      ...Array.from({ length: 3 }, () => ({ observed: status('minor') })),
      { observed: status('major') }
    ];
    const text = above(await render(beyondFive(...rest)));
    expect(text).toContain('for the 10 gauges further away.');
    expect(text.match(/Gauge \d+/g)).toEqual(['Gauge 15', 'Gauge 12', 'Gauge 13', 'Gauge 14', 'Gauge 6']);
    expect(text).toContain('; and 5 more (5 ACTION).');
  });

  it('at full names ten gauges beyond the 25 shown, and does not ask for full again', async () => {
    const list = gauges([...Array.from({ length: 25 }, () => quiet), ...Array.from({ length: 12 }, (_, i) => ({ observed: status(i === 11 ? 'major' : 'minor') }))]);
    const text = above(await render(list, 'full'));
    expect(text.match(/Gauge \d+/g)).toHaveLength(10);
    expect(text).toContain('The worst first: Gauge 37, ');
    expect(text).toContain(`; and 2 more (2 MINOR).\n\n${NEAR_ADVICE}`);
  });

  it('does not promise that full shows a gauge beyond the 25th', async () => {
    const list = gauges([...Array.from({ length: 25 }, () => quiet), { observed: status('major') }]);
    expect(above(await render(list))).toContain(`Gauge 26, 28.9 km (18.0 mi): MAJOR now.\n\n${NEAR_ADVICE}`);
  });

  it('measures the distance to the east too', async () => {
    const list = gauges([quiet, quiet, quiet, quiet, { observed: status('major') }, quiet]);
    // North 0.06 degrees is 6.7 km; east 0.09 degrees is 7.4 km here, so the gauge in flood has the sixth place.
    Object.assign(list[4], { latitude: BOSTON.latitude, longitude: BOSTON.longitude + 0.09 });
    expect(above(await render(list))).toContain('for the 1 gauge further away.** Gauge 5, 7.4 km (4.6 mi): MAJOR now.');
    // East 0.07 degrees is 5.8 km: now it has a block, and the quiet one is left out.
    list[4].longitude = BOSTON.longitude - 0.07;
    const text = await render(list);
    expect(above(text)).toBe('');
    expect(text).toContain('## Gauge 5\n\n**Distance:** 5.8 km (3.6 mi)\n');
    expect(text).not.toContain('## Gauge 6\n');
  });

  it('keeps an upstream name on one line and short', async () => {
    const list = gauges([quiet, quiet, quiet, quiet, quiet, { observed: status('major') }], `Creek\n\n# ${'x'.repeat(300)}`);
    const text = above(await render(list));
    expect(text).toContain(`Creek # ${'x'.repeat(91)}…, 6.7 km`);
  });

  it('never cuts a name inside a character', async () => {
    const text = await render(gauges([quiet, quiet, quiet, quiet, quiet, { observed: status('major') }], `${'x'.repeat(98)}🌊 Lake`));
    expect(text).not.toMatch(/\p{Surrogate}/u);
    expect(text).toContain(`${'x'.repeat(98)}🌊…, 6.7 km`);
  });
});

/** Every cell of status x category x time x numbers. What is not in the table says nothing. */
describe('what one status of a gauge with no block says', () => {
  const YEAR_ONE = '0001-01-01T00:00:00Z';
  const UNDATED = '(it is not known for what time)';
  const times: ReadonlyArray<[string, unknown, string, string]> = [
    // [time, value, words of an observation, words of a forecast]
    ['old', '2026-11-08T12:00:00Z', 'in a reading that is 2 days old', 'in a forecast whose time has passed'],
    ['six hours ago', '2026-11-10T06:00:00Z', 'now', 'in a forecast whose time has passed'],
    ['now', NOW, 'now', 'in the forecast'],
    ['ahead', AHEAD, 'in a reading with a time that is still ahead', 'in the forecast'],
    ['absent', undefined, UNDATED, `in a forecast ${UNDATED}`],
    ['null', null, UNDATED, `in a forecast ${UNDATED}`],
    ['blank', ' ', UNDATED, `in a forecast ${UNDATED}`],
    ['no text', 5, UNDATED, `in a forecast ${UNDATED}`],
    ['not a time', 'soon', UNDATED, `in a forecast ${UNDATED}`],
    ['no zone', '2026-11-10T11:00:00', UNDATED, `in a forecast ${UNDATED}`],
    ['1970', '1970-01-01T00:00:00Z', UNDATED, `in a forecast ${UNDATED}`],
    ['damaged 1999', '1999-bad', UNDATED, `in a forecast ${UNDATED}`],
    ['damaged year one', '0001-bad', UNDATED, `in a forecast ${UNDATED}`],
    ['30 February of year one', '0001-02-30T00:00:00Z', UNDATED, `in a forecast ${UNDATED}`],
    ['damaged clock of year one', '0001-99-99Tbad', UNDATED, `in a forecast ${UNDATED}`],
    ['another day of year one', '0001-12-31T18:27:00Z', UNDATED, `in a forecast ${UNDATED}`],
    ['year one with no zone', '0001-01-01T00:00:00', UNDATED, `in a forecast ${UNDATED}`],
    ['year two', '0002-01-01T00:00:00Z', UNDATED, `in a forecast ${UNDATED}`],
    ['year one', YEAR_ONE, UNDATED, `in a forecast ${UNDATED}`]
  ];
  const cells = times.flatMap(([time, validTime, observedWords, forecastWords]) =>
    (['observed', 'forecast'] as const).flatMap(kind =>
      [true, false].map(hasNumbers => ({
        label: `${kind}, time ${time}, ${hasNumbers ? 'with a number' : 'no number'}`,
        kind, validTime, hasNumbers,
        words: `${kind === 'observed' ? observedWords : forecastWords}${hasNumbers ? '' : ' (NOAA sent no level or flow with it)'}`,
        isPlaceholder: validTime === YEAR_ONE && !hasNumbers
      }))
    )
  );
  const only = async (cell: typeof cells[number], category: unknown): Promise<string> => {
    const row = { ...status(category), validTime: cell.validTime, ...(cell.hasNumbers ? {} : { primary: null, secondary: -999 }) };
    const text = above(await render(beyondFive({ [cell.kind]: row })));
    return /mi\): (.*)\.\n/.exec(text)?.[1] ?? text;
  };

  it.each(cells)('$label', async cell => {
    for (const word of ['no_flooding', 'not_defined', 'obs_not_current', '', null, undefined]) expect(await only(cell, word)).toBe('');
    for (const word of ['action', 'minor', 'moderate', 'major']) {
      expect(await only(cell, word)).toBe(cell.isPlaceholder ? '' : `${word.toUpperCase()} ${cell.words}`);
    }
    expect(await only(cell, 'new_word')).toBe(cell.isPlaceholder ? '' : `"new word" ${cell.words}`);
    expect(await only(cell, 7)).toBe(
      cell.kind === 'observed' ? 'a category that cannot be read' : cell.isPlaceholder ? '' : 'a forecast category that cannot be read'
    );
  });

  /** The category line of the block of the same gauge, with what is under its heading. */
  const inBlock = async (cell: typeof cells[number], category: unknown, detail: Detail): Promise<{ line: string | undefined; section: string }> => {
    const row = { ...status(category), validTime: cell.validTime, ...(cell.hasNumbers ? {} : { primary: null, secondary: -999 }) };
    const text = await render(gauges([{ [cell.kind]: row }]), detail);
    expect(above(text)).toBe('');
    const section = text.slice(text.indexOf(cell.kind === 'observed' ? '### Current Conditions' : '### Forecast'));
    return { line: /\*\*(?:Flood|Forecasted) Category:\*\* (.*)\n/.exec(section)?.[1], section };
  };

  it.each(cells)('its own block says it at every detail: $label', async cell => {
    for (const detail of ['summary', 'standard', 'full'] as const) {
      for (const [word, mark] of [['major', '🔴🔴 MAJOR'], ['action', '🟡 ACTION']]) {
        const { line } = await inBlock(cell, word, detail);
        if (cell.isPlaceholder) expect(line).toBeUndefined();
        else expect(line?.startsWith(mark)).toBe(true);
        if (!cell.isPlaceholder && !cell.hasNumbers) expect(line).toBe(`${mark} ${cell.words}`);
      }
      const unknown = (await inBlock(cell, 'new_word', detail)).line;
      expect(/new word/i.test(unknown ?? '')).toBe(!cell.isPlaceholder);
      if (unknown !== undefined) expect(unknown).toMatch(/^⚪ /);
      const unreadable = (await inBlock(cell, 7, detail)).line;
      expect(/cannot read|cannot be read/.test(unreadable ?? '')).toBe(cell.kind === 'observed' || !cell.isPlaceholder);
      if (unreadable !== undefined) expect(unreadable).toMatch(/^⚪ .*That is not an all-clear/);
      // A quiet word adds nothing where the numbers cannot be shown.
      if (!cell.hasNumbers) expect((await inBlock(cell, 'no_flooding', detail)).line).toBeUndefined();
    }
  });

  it('says the same of one gauge above the blocks and in its own block', async () => {
    const list = beyondFive({ observed: status('major', FRESH, null as never), forecast: { ...status(7, AHEAD), primary: null, secondary: null } });
    (list[5].status.observed as unknown as Record<string, unknown>).secondary = null;
    expect(above(await render(list))).toContain('MAJOR now (NOAA sent no level or flow with it), a forecast category that cannot be read.');
    expect(await render(list, 'full')).toContain(
      '### Current Conditions\n*No current observations available*\n' +
      '**Flood Category:** 🔴🔴 MAJOR now (NOAA sent no level or flow with it)\n\n' +
      '### Forecast\n*NOAA sent no forecast value that can be shown.*\n' +
      '**Forecasted Category:** ⚪ a forecast category that cannot be read. That is not an all-clear\n\n'
    );
  });

  it.each([['major', true], [7, false]] as const)('lets the notes on missing flood levels point at that line only when it has a word (%s)', async (category, isWord) => {
    const bare = (time: string): Record<string, unknown> => ({ ...status(category, time), primary: null, secondary: null });
    const text = async (kind: string, time: string): Promise<string> => {
      const list = gauges([{ [kind]: bare(time) }]);
      return render(list, 'full', { ...list[0], flood: {} }, { forecast: 'damaged' });
    };
    expect((await text('observed', FRESH)).includes("the **Flood Category:** line above comes from NOAA's own status")).toBe(isWord);
    expect(await text('forecast', AHEAD)).toContain(
      `so none of it is listed and no flood level is marked. That is not an all-clear${isWord ? ": see NOAA's category above" : ''}.*`
    );
  });

  it.each(['usgsId', 'county', 'state', 'stageUnits', 'flowUnits'])('does not lose the report to a %s that is no text', async field => {
    const bad = { toString: 1 };
    const list = gauges([{ observed: status('major') }]);
    Object.assign(list[0], { county: 'Suffolk', usgsId: '01100000' }, field.endsWith('Units') ? {} : { [field]: field === 'state' ? { abbreviation: bad } : bad });
    const flood = {
      stageUnits: 'ft', flowUnits: 'cfs', ...(field.endsWith('Units') ? { [field]: bad } : {}),
      categories: { action: { stage: 5, flow: 9 } }, crests: { recent: [{ occurredTime: '2020-01-01T00:00:00Z', stage: 9, flow: 50 }] }
    };
    const text = await render(list, 'full', { ...list[0], flood });
    expect(text).toContain('**Flood Category:** 🔴🔴 MAJOR\n');
    expect(text).toContain(field === 'stageUnits' ? '9.00 (no unit given) (50 cfs)' : field === 'flowUnits' ? '9.00 ft (50 (no unit given))' : '9.00 ft (50 cfs)');
    expect(text).toContain(field === 'state' ? '**Location:** Unknown, Suffolk County' : field === 'county' ? '**Location:** MA\n' : '**Location:** MA, Suffolk County');
    expect(text).toContain(field === 'usgsId' ? '**Gauge ID:** G1\n' : '**Gauge ID:** G1 (USGS: 01100000)\n');
  });
});
