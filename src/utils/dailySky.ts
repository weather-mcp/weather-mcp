/**
 * The sky word of a whole day, for the daily Open-Meteo forecast (pure, zero I/O).
 *
 * Open-Meteo's daily `weather_code` is the highest code of any hour. For fog, rain, snow and storms that is what a
 * reader wants to know. For the four sky codes it is not: one overcast hour at night makes the day "Overcast". So
 * those four are read from the day's mean cloud cover.
 *
 * The limits are the ones that Open-Meteo's own hourly codes keep to: in 14,287 hours at 53 places (30 December 2026)
 * 20, 50 and 80 % split the codes 0 to 3, with about 1 % of the hours on the wrong side of each limit. They are no
 * agency's limits: the eighths of the sky that weather services use have no such four classes. With these, a day and
 * its hours use a word in one meaning.
 *
 * The mean covers the night too, so a clear night can hide a grey day, most of all in winter. The sunshine of the same
 * day therefore limits the word: it is never brighter than the share of the daylight with sun allows. In the same sample
 * days that were clear by their daylight hours had sun for 66 % of the daylight or more, mainly clear ones for 65 %
 * (but for one day of drizzle) and partly cloudy ones for 25 %; the limits of 60, 40 and 20 % stand below these. They
 * are this project's own. Much sunshine never makes a word brighter, because the sun shines through thin high cloud. In
 * under 5.5 hours of daylight the sun is so low that a cloudless day had as little as 5 % too, so there the mean alone
 * decides.
 */

/** Codes 0 clear, 1 mainly clear, 2 partly cloudy, 3 overcast: the lowest mean cloud cover (%) of codes 1, 2 and 3. */
const SKY_CODE_FROM_PERCENT = [20, 50, 80] as const;

/** The least sunshine, as a part of the daylight, of codes 0, 1 and 2; and the shortest daylight (s) it is read in. */
const SKY_CODE_NEEDS_SUNSHINE = [0.6, 0.4, 0.2] as const;
const SHORTEST_DAYLIGHT_S = 5.5 * 3600;
/** Takes in what the division of two decimal numbers rounds off, so that a share of exactly 20 % is not under it. */
const ROUNDING = 1e-9;

/** The brightest code that the sunshine of a day allows; 0 where it says nothing. */
function brightestCode(sunshine: number | undefined, daylight: number | undefined): number {
  if (sunshine === undefined || daylight === undefined || sunshine < 0 || daylight < SHORTEST_DAYLIGHT_S) {
    return 0;
  }
  return SKY_CODE_NEEDS_SUNSHINE.filter(share => sunshine / daylight < share - ROUNDING).length;
}

/**
 * The code to describe a day with. The published one stays for every other weather, and where no usable mean is given.
 * `sunshine` and `daylight` are the day's durations in seconds.
 */
export function dailySkyCode(
  code: number,
  meanCloudPercent: number | undefined,
  { sunshine, daylight }: { sunshine?: number; daylight?: number } = {}
): number {
  const isSkyCode = code === 0 || code === 1 || code === 2 || code === 3;
  if (!isSkyCode || meanCloudPercent === undefined || meanCloudPercent < 0 || meanCloudPercent > 100) {
    return code;
  }
  return Math.max(SKY_CODE_FROM_PERCENT.filter(from => meanCloudPercent >= from).length, brightestCode(sunshine, daylight));
}
