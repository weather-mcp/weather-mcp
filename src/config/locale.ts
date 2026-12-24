/**
 * The language of dates and times: US English, on every computer.
 *
 * Luxon takes the language of the computer when a call names none, so a German computer printed
 * `21. Dez. 2026, 16:45` and a 24-hour time under the `12h` setting. This line sets it for the whole
 * process. It is a constant by decision, not a setting.
 *
 * It does not reach the native calls (`toLocaleString`, `Intl.*`). Those must still name `'en-US'`;
 * `tests/unit/host-locale-calls.test.ts` holds that.
 */
import { Settings } from 'luxon';

Settings.defaultLocale = 'en-US';
