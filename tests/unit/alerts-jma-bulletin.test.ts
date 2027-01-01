/**
 * What a whole JMA bulletin says beside its entries: an Urgent Warning (危険警報) in the headline and in the notice, the
 * notes of a warning, and a bulletin that is a drill, a test or a cancellation. The two fixtures are cut from real
 * bulletins (Kushiro 2026-12-25, Niigata 2027-01-01): only the class10 block of the body is left, as published.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));
vi.mock('axios', () => ({ default: { create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) as unknown })) } }));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { JmaService, JMA_INDEX_URL } from '../../src/services/jma.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { parseJmaWarningDocument } from '../../src/utils/jmaParse.js';
import { classifyJmaTier, glossJmaWarningName } from '../../src/utils/jmaWarningNames.js';
import { logger } from '../../src/utils/logger.js';

const recorded = (name: string): string => readFileSync(new URL(`../fixtures/jma-vpww53-${name}.xml`, import.meta.url), 'utf8');
const KUSHIRO = recorded('kushiro');
const NIIGATA = recorded('niigata');
const NEMURO = { latitude: 43.33, longitude: 145.58 };
const NIIGATA_CITY = { latitude: 37.91, longitude: 139.04 };
const CHUETSU = { latitude: 37.45, longitude: 138.85 };

const HEADLINE = '〈危険警報（高潮）〉根室地方では、高潮に厳重に警戒してください。';
const NOTICE = '［危険警報・氾濫特別警報の発表状況］\n〈レベル４高潮危険警報〉根室市　別海町';
const BLOCK =
  '🔴 **JMA has an Urgent Warning for storm surge (危険警報, Level 4, one level above a warning) in force in the area of this office.** ' +
  `Its text names the hazard and the area:\n\n\`\`\`\n${HEADLINE}\n${NOTICE}\n\`\`\`\n\n`;

const lifted = (xml: string): string => xml.replace(/<Status>(継続|発表)<\/Status>/g, '<Status>解除</Status>');
const quiet = (xml: string): string => lifted(xml).replace(HEADLINE, '注意報を解除します。').replace(/〈レベル４.*(?=<)/, 'なし');
const drill = (xml: string): string => xml.replace('<Status>通常</Status>', '<Status>訓練</Status>');
const cancelled = (xml: string): string => xml.replace('<InfoType>発表</InfoType>', '<InfoType>取消</InfoType>');

/** A service whose index has these bulletins of one office, the newest first. */
function serviceWith(office: string, documents: string[]): JmaService {
  const url = (i: number): string => `https://www.data.jma.go.jp/developer/xml/data/202612251957${59 - i}_0_VPWW53_${office}.xml`;
  const entries = documents.map((_, i) => `<entry><title>t</title><id>${url(i)}</id><updated>2026-12-25T19:57:${59 - i}Z</updated><link href="${url(i)}"/></entry>`);
  mockGet.mockImplementation(async (asked: string) => ({
    status: 200, headers: {},
    data: asked === JMA_INDEX_URL
      ? `<feed xmlns="http://www.w3.org/2005/Atom">${entries.join('')}</feed>`
      : documents.find((_, i) => url(i) === asked)
  }));
  return new JmaService({ now: () => Date.parse('2026-12-25T20:10:00Z') });
}
const none = {} as never;
const country = { reverseCountry: async () => 'jp' } as unknown as NominatimService;

async function ask(point: object, office: string, documents: string[], detail = 'standard'): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, detail }, none, none, none, undefined, undefined, country, undefined, undefined, serviceWith(office, documents)
  );
  return result.content[0].text;
}

beforeEach(() => {
  mockGet.mockReset();
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('an Urgent Warning in the texts of the bulletin', () => {
  it.each(['summary', 'standard', 'full'])('stands above the list, verbatim, at %s', async detail => {
    const text = await ask(NEMURO, '014100', [KUSHIRO], detail);
    expect(text).toContain(`${BLOCK}⚠️ **6 active warnings for 根室地方 (Nemuro Region)**\n`);
  });

  it('is in get_weather_summary too', async () => {
    const result = await handleGetWeatherSummary(
      { ...NEMURO, include: ['alerts'] }, none, none, none, none, none, undefined, undefined, country, undefined, undefined,
      serviceWith('014100', [KUSHIRO])
    );
    expect(result.content[0].text).toContain(BLOCK);
  });

  it('leaves no all-clear beside it, for an area with nothing in force', async () => {
    const text = await ask(NEMURO, '014100', [lifted(KUSHIRO)]);
    expect(text).toContain(BLOCK);
    expect(text).toContain('the text above names a higher level in the area of this office, so this could not be confirmed — this is not an all-clear.');
    expect(text).not.toContain('✅');
  });

  it('is read from the headline alone and from the notice alone', async () => {
    const headlineOnly = await ask(NEMURO, '014100', [KUSHIRO.replace(/<Notice>[^]*<\/Notice>/, '')]);
    expect(headlineOnly).toContain(`in force in the area of this office.** Its text names the hazard and the area:\n\n\`\`\`\n${HEADLINE}\n\`\`\`\n`);
    const noticeOnly = await ask(NEMURO, '014100', [KUSHIRO.replace(HEADLINE, '根室地方では、高潮に警戒してください。')]);
    expect(noticeOnly).toContain('JMA has an Urgent Warning for storm surge (危険警報');
    const flood = await ask(NEMURO, '014100', [KUSHIRO.replace('〈レベル４高潮危険警報〉', '〈レベル５氾濫特別警報〉').replace(HEADLINE, 'x')]);
    expect(flood).toContain('🔴 **JMA has an Emergency Warning (特別警報, Level 5) in force');
  });

  it('is not called in force when the headline lifts it, and still leaves no all-clear', async () => {
    const text = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace('注意報を解除します。', '危険警報を解除します。')]);
    expect(text).toContain("⚠️ **JMA's text speaks of an Urgent Warning");
    expect(text).not.toContain('in force in the area of this office');
    expect(text).not.toContain('✅');
  });

  it('is not called in force when a marked headline lifts it and the notice names none', async () => {
    const marked = '〈危険警報（高潮）〉根室地方の高潮危険警報を解除します。';
    const text = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace('注意報を解除します。', marked)]);
    expect(text).toContain(`⚠️ **JMA's text speaks of an Urgent Warning`);
    expect(text).toContain(marked);
    expect(text).not.toContain('in force in the area of this office');
    expect(text).not.toContain('✅');
    expect(await ask(NEMURO, '014100', [KUSHIRO.replace(HEADLINE, marked)])).toContain('🔴 **JMA has an Urgent Warning for storm surge (');
  });

  it.each([
    ['〈危険警報（高潮）〉根室地方では、危険警報が解除されるまで厳重に警戒してください。', 'for storm surge '],
    ['〈危険警報（大雨）〉釧路地方では、高潮危険警報は解除まで続きます。', 'for heavy rain '],
    ['〈危険警報（高潮）〉根室地方では、厳重に警戒してください。〈危険警報（大雨）〉釧路地方の大雨危険警報を解除します。', 'for storm surge '],
    ['〈危険警報（大雨）〉釧路地方の大雨危険警報を解除します。〈危険警報（土砂災害・氾濫）〉根室地方では、厳重に警戒してください。', 'for landslide and flood '],
    ['〈危険警報（高潮）〉根室地方に高潮危険警報を発表し、釧路地方の高潮危険警報を解除します。', 'for storm surge '],
    ['〈危険警報（高潮・竜巻）〉根室地方では、厳重に警戒してください。', ''],
    ['〈危険警報〉根室地方では、厳重に警戒してください。', '']
  ])('is in force in the headline %s', async (headline, hazards) => {
    const text = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace('注意報を解除します。', headline)]);
    expect(text).toContain(`🔴 **JMA has an Urgent Warning ${hazards}(危険警報, Level 4`);
  });

  it('adds nothing where the notice says none, which every bulletin has', async () => {
    expect(NIIGATA).toContain('［危険警報・氾濫特別警報の発表状況］\nなし');
    expect(await ask(NIIGATA_CITY, '150000', [NIIGATA])).not.toMatch(/Urgent|Emergency|発表状況/);
    expect(await ask(NEMURO, '014100', [quiet(KUSHIRO)])).toContain('✅ **No active weather warnings for 根室地方 (Nemuro Region).**');
  });

  it('has its own tier between warning and emergency warning', () => {
    expect(classifyJmaTier('高潮危険警報')).toBe('urgent');
    expect(glossJmaWarningName('高潮危険警報')).toBe('Urgent Warning for Storm Surge');
    expect(['高潮特別警報', '高潮警報'].map(classifyJmaTier)).toEqual(['emergency', 'warning']);
  });
});

describe('the notes of a warning', () => {
  it.each(['standard', 'full'])('are printed verbatim, with English for the words that are known, at %s', async detail => {
    expect(await ask(NIIGATA_CITY, '150000', [NIIGATA], detail)).toMatch(/### 雷注意報 — Advisory for Thunderstorm\n- \*\*Notes:\*\* 竜巻 \(tornado\), ひょう \(hail\)\n/);
    const chuetsu = await ask(CHUETSU, '150000', [NIIGATA], detail);
    expect(chuetsu).toContain('- **Notes:** 土砂災害注意 (landslide)\n');
  });

  it('print a word that is not known in Japanese alone, and add no line without a note', async () => {
    const text = await ask(NIIGATA_CITY, '150000', [NIIGATA.replaceAll('竜巻', '突風')]);
    expect(text).toContain('- **Notes:** 突風, ひょう (hail)\n');
    expect(text).toContain('### 波浪警報 — Warning for High Waves\n\n');
  });
});

it('keeps the marks of one note away from the others', async () => {
  const notes = '<Note>~~A</Note><Note>竜巻</Note><Note>B~~</Note>';
  expect(await ask(NIIGATA_CITY, '150000', [NIIGATA.replaceAll('<Note>竜巻</Note>', notes)])).toContain('- **Notes:** ∼∼A, 竜巻 (tornado), B∼∼');
});

describe('a bulletin with a repeated or damaged field', () => {
  const CAVEAT = '⚠️ *The status, the type, the headline or the notice of this JMA bulletin is repeated or damaged';
  const status = '<Status>通常</Status>';
  const type = '<InfoType>発表</InfoType>';

  it.each([
    ['two statuses', status, `${status}<Status>訓練</Status>`],
    ['the same status twice', status, status + status],
    ['a status with an element', status, '<Status><Text>訓練</Text></Status>'],
    ['two types', type, `${type}<InfoType>取消</InfoType>`],
    ['a type with an element', type, '<InfoType><Text>取消</Text></InfoType>']
  ])('%s: keeps the warnings and gives no all-clear', async (_name, from, to) => {
    const calm = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace(from, to)]);
    expect(calm).toContain(CAVEAT);
    expect(calm).not.toContain('✅');
    expect(await ask(NEMURO, '014100', [KUSHIRO.replace(from, to)])).toContain('⚠️ **6 active warnings for');
  });

  it('two times a drill is a drill, and two times a cancellation is one', async () => {
    const drills = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace(status, '<Status>訓練</Status><Status>訓練</Status>')]);
    expect(drills).toContain('marked as a drill (訓練) and was not used');
    expect(drills).not.toContain('✅');
    const cancels = await ask(NEMURO, '014100', [KUSHIRO.replace(type, '<InfoType>取消</InfoType><InfoType>取消</InfoType>')]);
    expect(cancels).toContain('marked as cancelled (取消) and was not used');
    expect(cancels).not.toContain('active warning');
  });

  it.each([
    ['a headline with its text beside no Text', /<Headline>[^]*?<\/Headline>/, `<Headline>${HEADLINE}</Headline>`],
    ['a headline with its text in an unknown element', /<Headline>[^]*?<\/Headline>/, `<Headline><P>${HEADLINE}</P></Headline>`],
    ['a notice with elements', /<Notice>[^]*?<\/Notice>/, '<Notice><Text>〈レベル４高潮危険警報〉根室市</Text></Notice>']
  ])('%s: reads the text, and gives no all-clear', async (_name, from, to) => {
    const text = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace(from, to)]);
    expect(text).toContain(CAVEAT);
    expect(text).toContain('🔴 **JMA has an Urgent Warning for storm surge (');
    const calm = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace(from, to.replace(/〈[^<]*/, 'x'))]);
    expect(calm).toContain(CAVEAT);
    expect(calm).not.toContain('✅');
  });

  it('reads every headline', async () => {
    const second = `<Headline><Text>${HEADLINE}</Text></Headline>`;
    const text = await ask(NEMURO, '014100', [quiet(KUSHIRO).replace('</Headline>', `</Headline>${second}`)]);
    expect(text).toContain('🔴 **JMA has an Urgent Warning for storm surge (');
    expect(text).toContain(`注意報を解除します。\n${HEADLINE}\n`);
    expect(text).not.toContain('✅');
  });
});

describe('a bulletin that is no real one', () => {
  const AREA = '根室地方 (Nemuro Region)';

  it.each([
    ['a drill', drill, 'a drill (訓練)'],
    ['a test', (xml: string) => drill(xml).replace('訓練', '試験'), 'a test (試験)'],
    ['a cancellation', cancelled, 'cancelled (取消)'],
    ['a cancellation with no warnings in it', (xml: string) => cancelled(xml).replace(/<Warning type[^]*<\/Warning>/, '<Text>取り消します。</Text>'), 'cancelled (取消)']
  ])('%s is named, and the bulletin before it answers', async (_name, change, reason) => {
    const older = KUSHIRO.replace('高潮警報</Name>', '洪水警報</Name>');
    const text = await ask(NEMURO, '014100', [change(KUSHIRO), older]);
    expect(text).toContain(`⚠️ *The newest JMA bulletin for this area is marked as ${reason} and was not used. This answer is from the bulletin before. This is not an all-clear.*\n\n`);
    expect(text).toContain('### 洪水警報 — Warning for Flood');
    expect(text).not.toContain('高潮警報');
  });

  it('gives no all-clear, from itself or from the one before it', async () => {
    for (const documents of [[drill(quiet(KUSHIRO))], [drill(quiet(KUSHIRO)), quiet(KUSHIRO)], [cancelled(KUSHIRO), quiet(KUSHIRO)]]) {
      const text = await ask(NEMURO, '014100', documents);
      expect(text).toContain('not an all-clear');
      expect(text).not.toContain('✅');
    }
  });

  it('with no other bulletin leaves the state unknown', async () => {
    const text = await ask(NEMURO, '014100', [drill(KUSHIRO)]);
    expect(text).toContain(`ℹ️ **No current JMA warning bulletin was found for ${AREA}.**`);
    expect(text).toContain('no current bulletin for it that could be used appeared in the feed');
    expect(text).not.toMatch(/active warning|Urgent Warning/);
  });

  it('reads at most four bulletins of the office, and one request only for a real one', async () => {
    await ask(NEMURO, '014100', Array.from({ length: 9 }, () => drill(KUSHIRO)));
    expect(mockGet).toHaveBeenCalledTimes(1 + 4);
    mockGet.mockClear();
    await ask(NEMURO, '014100', [KUSHIRO, KUSHIRO]);
    expect(mockGet).toHaveBeenCalledTimes(1 + 1);
  });

  it('says that older bulletins were not checked, where the feed has more than four', async () => {
    const text = await ask(NEMURO, '014100', [...Array.from({ length: 4 }, () => drill(KUSHIRO)), KUSHIRO]);
    expect(text).toContain('⚠️ *The 4 newest JMA bulletins for this area are marked as a drill (訓練) and were not used. Older bulletins were not checked. This is not an all-clear.*\n\n');
    expect(text).toContain(`ℹ️ **None of the 4 newest JMA warning bulletins for ${AREA} could be used.**`);
    expect(text).not.toContain('No current JMA warning bulletin');
    expect(await ask(NEMURO, '014100', Array.from({ length: 4 }, () => drill(KUSHIRO)))).not.toContain('not checked');
  });

  it('a bulletin with no status is read as a real one, and an unknown status is not', () => {
    expect(parseJmaWarningDocument(KUSHIRO.replace('<Status>通常</Status>', '')).areas).toHaveLength(2);
    expect(parseJmaWarningDocument(KUSHIRO.replace('通常', '未知')).areas).toHaveLength(0);
  });
});
