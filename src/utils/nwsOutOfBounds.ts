/**
 * NWS alerts refusal: an /alerts request answered HTTP 400 InvalidParameter
 * with detail 'Parameter "point" is invalid: out of bounds'.
 *
 * NWS says the point is outside its alert area. That is an authoritative
 * coverage answer, not a failure and not an all-clear. The match is exact on
 * purpose: any wording drift, an extra problem or a host change fails closed
 * to the existing "unavailable" path, never to "not covered".
 *
 * Pure: no I/O, no logger.
 */

export const NWS_INVALID_PARAMETER_TYPE = 'https://api.weather.gov/problems/InvalidParameter';
export const NWS_POINT_OUT_OF_BOUNDS_DETAIL = 'Parameter "point" is invalid: out of bounds';

/** The two relative paths NOAAService.getAlerts builds (axios keeps the base URL apart). */
export function isNwsAlertsRequestUrl(url: unknown): boolean {
  return typeof url === 'string' && (url.startsWith('/alerts/active?') || url.startsWith('/alerts?'));
}

function ownString(body: object, key: string): string | undefined {
  if (!Object.hasOwn(body, key)) return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

export function isNwsAlertsPointOutOfBounds(url: unknown, status: unknown, body: unknown): boolean {
  if (!isNwsAlertsRequestUrl(url)) return false;
  if (status !== 400) return false;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false;
  if (ownString(body, 'type') !== NWS_INVALID_PARAMETER_TYPE) return false;
  const detail = ownString(body, 'detail');
  return detail !== undefined && detail.trim() === NWS_POINT_OUT_OF_BOUNDS_DETAIL;
}

/** Body copy for the not-covered answer; the handler owns the header, location line and footer. */
export function nwsOutOfBoundsAlertsText(): string {
  return (
    'The National Weather Service answered that this point is outside its alert area. ' +
    'No other official alert source was checked for this answer.\n\n' +
    '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.'
  );
}

/**
 * The refusal body when another source was asked about the point as well (the Environment Canada
 * marine read on an unknown-country point): it keeps NWS's answer and drops the claim that no
 * other source was checked. The handler renders the other source's own section below it.
 */
export function nwsOutOfBoundsMarineCheckedText(): string {
  return (
    'The National Weather Service answered that this point is outside its alert area. ' +
    'This is not an all-clear.'
  );
}
