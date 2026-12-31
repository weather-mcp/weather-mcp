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
 */

/** Codes 0 clear, 1 mainly clear, 2 partly cloudy, 3 overcast: the lowest mean cloud cover (%) of codes 1, 2 and 3. */
const SKY_CODE_FROM_PERCENT = [20, 50, 80] as const;

/** The code to describe a day with. The published one stays for every other weather, and where no usable mean is given. */
export function dailySkyCode(code: number, meanCloudPercent: number | undefined): number {
  const isSkyCode = code === 0 || code === 1 || code === 2 || code === 3;
  if (!isSkyCode || meanCloudPercent === undefined || meanCloudPercent < 0 || meanCloudPercent > 100) {
    return code;
  }
  return SKY_CODE_FROM_PERCENT.filter(from => meanCloudPercent >= from).length;
}
