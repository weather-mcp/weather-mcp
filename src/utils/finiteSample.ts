/**
 * Shared accessor for one sample of an Open-Meteo series.
 *
 * Open-Meteo answers HTTP 200 with JSON `null` for a sample past a model's
 * horizon or outside its coverage, so a missing sample and a present one are
 * both normal wire shapes rather than errors. Every render site that reads a
 * series by index needs the same three-line test, and before this module it
 * was written privately in `normals.ts` and `marineConditionsHandler.ts` under
 * two different names. The module also holds the result-side guard, `finiteOrNull`.
 */

/**
 * One sample from an Open-Meteo series, or `undefined` when the model did not
 * publish it.
 *
 * A JSON `null`, a `NaN`, a missing array and an index past the end all read
 * as "no sample" — the `typeof` plus `Number.isFinite` pair covers all four in
 * one expression. A series that is not a list (an object with numeric keys, a
 * string) also reads as "no sample": the wire type is a declaration, not a check.
 */
export function finiteSampleAt(
  series: (number | null)[] | undefined,
  index: number
): number | undefined {
  const value: unknown = Array.isArray(series) ? series[index] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * A derived result, or `null` when it is not finite.
 *
 * `finiteSampleAt` checks one input sample. This checks a result: huge but
 * finite inputs can still overflow a sum, a product or `Math.exp`, and
 * `Infinity − Infinity` is `NaN`. A caller maps `null` to its module's own
 * "no value" path, so the bad value never reaches `toFixed` or a band.
 * The identity on every finite number, `-0` included.
 */
export function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}
