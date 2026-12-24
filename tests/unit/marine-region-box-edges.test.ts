/**
 * The outside of the ten boxes that send a point to NOAA first (T7 of
 * .devdocs/plan-untested-paths-impl.md; D9 of the design). Each point lies 0.01° outside one side
 * of its box, so a box that grows unseen turns a row red. A growth under 0.01° is not caught.
 *
 * Lake Ontario's west point is far from its box: Lake Huron's box lies against that whole side and
 * Lake Michigan's beyond it, and both come first, so a small growth to the west changes no answer.
 */
import { describe, it, expect } from 'vitest';
import { getGreatLakeRegion, getMajorCoastalBayRegion } from '../../src/utils/geography.js';

type Point = [number, number];
interface Box {
  name: string;
  middle: Point;
  south: Point;
  north: Point;
  west: Point;
  east: Point;
}

const LAKES: Box[] = [
  { name: 'Lake Superior', middle: [47.7, -88.25], south: [46.39, -88.25], north: [49.01, -88.25], west: [47.7, -92.21], east: [47.7, -84.29] },
  { name: 'Lake Michigan', middle: [43.8, -86.3], south: [41.59, -86.3], north: [46.01, -86.3], west: [43.8, -87.81], east: [42.5, -84.79] },
  { name: 'Lake Huron', middle: [45, -82.3], south: [42.99, -82.3], north: [46.51, -82.3], west: [46.2, -84.81], east: [45, -79.79] },
  { name: 'Lake Erie', middle: [42.1, -81.2], south: [41.29, -81.2], north: [42.91, -81.2], west: [42.1, -83.51], east: [42.1, -78.89] },
  { name: 'Lake Ontario', middle: [43.75, -77.95], south: [43.19, -77.95], north: [44.31, -77.95], west: [43.75, -87.81], east: [43.75, -76.09] }
];

const BAYS: Box[] = [
  { name: 'Chesapeake Bay', middle: [38.25, -76.25], south: [36.89, -76.25], north: [39.61, -76.25], west: [38.25, -76.61], east: [38.25, -75.89] },
  { name: 'San Francisco Bay', middle: [37.8, -122.2], south: [37.39, -122.2], north: [38.21, -122.2], west: [37.8, -122.61], east: [37.8, -121.79] },
  { name: 'Tampa Bay', middle: [27.75, -82.6], south: [27.49, -82.6], north: [28.01, -82.6], west: [27.75, -82.81], east: [27.75, -82.39] },
  { name: 'Puget Sound', middle: [47.75, -122.55], south: [46.99, -122.55], north: [48.51, -122.55], west: [47.75, -122.91], east: [47.75, -122.19] },
  { name: 'Lake Okeechobee', middle: [26.95, -80.8], south: [26.69, -80.8], north: [27.21, -80.8], west: [26.95, -81.01], east: [26.95, -80.59] }
];

const SIDES = ['south', 'north', 'west', 'east'] as const;

describe.each<[string, (latitude: number, longitude: number) => string | null, Box[]]>([
  ['getGreatLakeRegion', getGreatLakeRegion, LAKES],
  ['getMajorCoastalBayRegion', getMajorCoastalBayRegion, BAYS]
])('%s', (_function, regionOf, boxes) => {
  it.each(boxes)('names $name at its middle', ({ name, middle }) => {
    expect(regionOf(...middle)).toBe(name);
  });

  it.each(boxes.flatMap(box => SIDES.map(side => ({ name: box.name, side, point: box[side] }))))(
    'gives nothing just outside the $side side of $name',
    ({ point }) => {
      expect(regionOf(...point)).toBeNull();
    }
  );
});
