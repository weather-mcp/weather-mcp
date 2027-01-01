/** A place beyond the edge of the Earth as the nearest satellite sees it gets a sentence in place of a link to a blank tile. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatWeatherImageryResponse, getWeatherImagery, handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { basemapService } from '../../src/services/basemap.js';
import { isInSatelliteView, SATELLITE_VIEW_LIMIT_DEGREES } from '../../src/services/gibs.js';

const satellite = async (latitude: number, longitude: number): Promise<string> =>
  formatWeatherImageryResponse(await getWeatherImagery({ latitude, longitude, type: 'satellite' }));

beforeEach(() => vi.restoreAllMocks());

describe('satellite picture and the edge of the view', () => {
  it.each([
    ['Cape Town', -33.92, 18.42], ['Nairobi', -1.29, 36.82], ['Berlin', 52.52, 13.4], ['Dubai', 25.2, 55.27], ['North Pole', 90, 0]
  ])('%s has no link and no claim about the weather', async (_, latitude, longitude) => {
    const text = await satellite(latitude, longitude);
    expect(text).not.toContain('Image URL');
    expect(text).not.toContain('Western Hemisphere');
    expect(text).toContain('No satellite that this tool uses can see this place');
    expect(text).toContain('This says nothing about the weather here.');
    expect(text).toContain('worldview.earthdata.nasa.gov');
  });

  it.each([
    ['London', 51.51, -0.13], ['Lisbon', 38.72, -9.14], ['Dakar', 14.72, -17.47], ['Honolulu', 21.31, -157.86],
    ['Resolute', 74.7, -94.83], ['Mumbai', 19.08, 72.88], ['Delhi', 28.61, 77.21], ['McMurdo', -77.85, 166.67], ['Fiji', -18.12, 178.45]
  ])('%s keeps its link', async (_, latitude, longitude) => {
    expect(await satellite(latitude, longitude)).toContain('**Image URL:** https://gibs.earthdata.nasa.gov/');
  });

  it('the limit stands outside the geometric edge of 81.3 degrees', () => {
    const edge = (Math.acos(6378.137 / 42164) * 180) / Math.PI;
    expect(edge).toBeCloseTo(81.3, 1);
    expect(isInSatelliteView(0, -75.2 + edge)).toBe(true);
    expect(isInSatelliteView(0, -75 + edge)).toBe(true);
    expect(isInSatelliteView(0, -75.2 + 81.99)).toBe(true);
    expect(isInSatelliteView(0, -75.2 + 82.01)).toBe(false);
    expect(SATELLITE_VIEW_LIMIT_DEGREES).toBe(82);
    expect(isInSatelliteView(82, -75.2)).toBe(true);
    expect(isInSatelliteView(82.004, -75.2)).toBe(false);
  });

  it('asks for no tile and no scan time, with composite too', async () => {
    const window = vi.spyOn(basemapService, 'getSatelliteWindow').mockRejectedValue(new Error('asked'));
    const scan = vi.spyOn(basemapService, 'getScanTime').mockRejectedValue(new Error('asked'));
    const result = await handleGetWeatherImagery(
      { latitude: -33.92, longitude: 18.42, type: 'satellite', composite: true }, {} as never, {} as never
    );
    expect(window).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(result.content).toHaveLength(1);
    const { text } = result.content[0] as { text: string };
    expect(text.split('No satellite that this tool uses can see this place')).toHaveLength(2);
    expect(text.match(/https?:\/\/\S+/g)).toEqual([expect.stringContaining('https://worldview.earthdata.nasa.gov/')]);
    expect(text).not.toContain('No geostationary satellite coverage at this location');
  });
});
