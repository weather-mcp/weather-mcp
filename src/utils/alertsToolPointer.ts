/**
 * The words that send a reader to official warnings, from an answer of another tool.
 *
 * `ENABLED_TOOLS` can leave out `get_alerts`, and a call to it is then refused. So each place has two
 * texts. With the tool on, the text names it: that is a direct instruction, and nearly every server has
 * the tool, so one neutral wording for both would make it weaker for nearly everybody. With the tool off,
 * the text names an official source. No text here says or suggests that there are no warnings.
 *
 * A new sentence that sends the reader to `get_alerts` belongs in this table. A scan of `src/` in
 * `tests/unit/alerts-tool-off-wording.test.ts` fails on one anywhere else. The server `instructions`
 * have their own two texts in `src/server/prompts.ts`, which imports no configuration.
 *
 * Only the words that change stand here; the sentence around them stays at its site.
 */

import { toolConfig } from '../config/tools.js';

const POINTERS = {
  /** The life-threatening banner. A count of active alerts and the full stop follow. */
  banner: {
    on: 'Call `get_alerts` for the full official text',
    off: 'Read the full official text at https://www.weather.gov',
  },
  /** The notice of an NWS test message. A count of real alerts and the full stop follow. */
  nwsTestNotice: {
    on: 'call `get_alerts` for those',
    off: 'see https://www.weather.gov for those',
  },
  /** The notes of the severe weather chances, on a NOAA forecast. */
  severeWeather: {
    on: 'call get_alerts for official warnings.',
    off: 'check https://www.weather.gov for official warnings.',
  },
  /** The note of the same option when the chances could not be read. The words start a sentence. */
  severeWeatherFailed: {
    on: 'Call get_alerts for official warnings.',
    off: 'Check https://www.weather.gov for official warnings.',
  },
  /** The same option on a forecast that is not NOAA's: any country, so no US address. */
  notNoaaForecast: {
    on: 'Call get_alerts for official warnings.',
    off: 'Check your national weather service for official warnings.',
  },
  /** Above the error when NOAA's forecast is empty and nothing replaced it. */
  emptyNoaaForecast: {
    on: 'Call get_alerts for official warnings, and see https://www.weather.gov for the NWS forecast.',
    off: 'Check https://www.weather.gov for official warnings and for the NWS forecast.',
  },
  /** The end of the rip current caveat. */
  ripCurrent: {
    on: 'For statements in force use get_alerts.',
    off: 'For statements in force see https://www.weather.gov.',
  },
  /** The note under Environment Canada's city forecast. */
  cityForecast: {
    on: 'use get_alerts for warnings.',
    off: 'see https://weather.gc.ca for warnings.',
  },
} as const;

export type AlertsPointerPlace = keyof typeof POINTERS;

/** The text for one place. The tool list is read on every call, so no caller may keep it in a constant. */
export function alertsToolPointer(place: AlertsPointerPlace): string {
  return POINTERS[place][toolConfig.isEnabled('get_alerts') ? 'on' : 'off'];
}
