/**
 * Integration tests for v1.6.0 Safety & Hazards features
 * Tests get_river_conditions and get_wildfire_info tools
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { skipUnverified } from '../helpers/liveSkip.js';

/** Dummy LocationStore/GeocodingService: never touched when the args carry coordinates. */
const UNUSED = {} as never;

describe('River Conditions (v1.6.0)', () => {
  let noaaService: NOAAService;
  // These are all US coordinates, so they route to NOAA and never consult
  // Open-Meteo — it is supplied only to satisfy the handler signature.
  let openMeteoService: OpenMeteoService;

  beforeAll(() => {
    noaaService = new NOAAService({
      userAgent: 'weather-mcp-test/1.6.0'
    });
    openMeteoService = new OpenMeteoService();
  });

  describe('River Gauge Queries', () => {
    it('should find river gauges near St. Louis, MO (Mississippi River)', async () => {
      // St. Louis is on the Mississippi River - should have multiple gauges
      const result = await handleGetRiverConditions(
        {
          latitude: 38.6270,
          longitude: -90.1994,
          radius: 50
        },
        noaaService,
        undefined as never,
        undefined as never,
        openMeteoService
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(result.content.length).toBe(1);
      expect(result.content[0].type).toBe('text');

      const text = result.content[0].text;
      expect(text).toContain('River Conditions Report');
      expect(text).toContain('38.6270, -90.1994');

      console.log('\n=== St. Louis River Conditions ===');
      console.log(text.substring(0, 500)); // Log first 500 chars
    });

    it('should find river gauges near Houston, TX (near several rivers)', async () => {
      const result = await handleGetRiverConditions(
        {
          latitude: 29.7604,
          longitude: -95.3698,
          radius: 75
        },
        noaaService,
        undefined as never,
        undefined as never,
        openMeteoService
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(result.content[0].type).toBe('text');

      const text = result.content[0].text;
      expect(text).toContain('River Conditions Report');

      console.log('\n=== Houston River Conditions ===');
      console.log(text.substring(0, 500));
    });

    it('should handle location with no nearby river gauges', async () => {
      // Remote desert location - Death Valley (very unlikely to have gauges)
      const result = await handleGetRiverConditions(
        {
          latitude: 36.5,
          longitude: -117.0, // Death Valley
          radius: 10  // Small radius to ensure no gauges
        },
        noaaService,
        undefined as never,
        undefined as never,
        openMeteoService
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();

      const text = result.content[0].text;
      // Test should handle both cases: no gauges OR found gauges
      // NOAA data changes over time, so we just verify the response is valid
      expect(text).toContain('River Conditions Report');

      console.log('\n=== Death Valley (Minimal Gauges) ===');
      console.log(text.substring(0, 300));
    });

    it('should respect custom radius parameter', async () => {
      const result = await handleGetRiverConditions(
        {
          latitude: 40.7128,
          longitude: -74.0060,
          radius: 100 // Larger radius
        },
        noaaService,
        undefined as never,
        undefined as never,
        openMeteoService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('100 km');
      expect(text).toContain('62.1 miles');
    });
  });

  describe('Validation', () => {
    it('should reject invalid coordinates', async () => {
      await expect(
        handleGetRiverConditions(
          {
            latitude: 100, // Invalid
            longitude: -90
          },
          noaaService,
          undefined as never,
          undefined as never,
          openMeteoService
        )
      ).rejects.toThrow();
    });

    it('should handle missing coordinates', async () => {
      await expect(
        handleGetRiverConditions({}, noaaService, undefined as never, undefined as never, openMeteoService)
      ).rejects.toThrow();
    });

    it('should clamp radius to valid range', async () => {
      // Radius > 500 should be clamped to 500
      const result = await handleGetRiverConditions(
        {
          latitude: 38.6270,
          longitude: -90.1994,
          radius: 1000 // Should be clamped to 500
        },
        noaaService,
        undefined as never,
        undefined as never,
        openMeteoService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('500 km');
    });
  });
});

describe('Wildfire Information (v1.6.0)', () => {
  let nifcService: NIFCService;

  beforeAll(() => {
    nifcService = new NIFCService();
  });

  describe('Wildfire Queries', () => {
    it('should query wildfires near Los Angeles (high fire risk area)', async () => {
      const result = await handleGetWildfireInfo(
        {
          latitude: 34.0522,
          longitude: -118.2437,
          radius: 100
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
      expect(result.content.length).toBe(1);
      expect(result.content[0].type).toBe('text');

      const text = result.content[0].text;
      expect(text).toContain('Wildfire Information Report');
      expect(text).toContain('34.0522, -118.2437');
      expect(text).toContain('Data source: NIFC');

      console.log('\n=== Los Angeles Wildfire Info ===');
      console.log(text.substring(0, 600));
    });

    it('should query wildfires near Denver, CO', async () => {
      const result = await handleGetWildfireInfo(
        {
          latitude: 39.7392,
          longitude: -104.9903,
          radius: 150
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('Wildfire Information Report');

      console.log('\n=== Denver Wildfire Info ===');
      console.log(text.substring(0, 600));
    });

    it('should handle area with no active wildfires', async () => {
      // Query an area less likely to have fires (adjust seasonally if needed)
      const result = await handleGetWildfireInfo(
        {
          latitude: 42.3601,
          longitude: -71.0589, // Boston
          radius: 100
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('Wildfire Information Report');
      // May or may not have fires - just verify it doesn't crash

      console.log('\n=== Boston Wildfire Info ===');
      console.log(text.substring(0, 400));
    });

    it('should respect custom radius parameter', async () => {
      const result = await handleGetWildfireInfo(
        {
          latitude: 34.0522,
          longitude: -118.2437,
          radius: 200 // Larger radius
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('200 km');
      expect(text).toContain('124.3 miles');
    });

    it('should provide safety assessment when wildfires are found', async () => {
      // This test may vary based on current fire activity
      const result = await handleGetWildfireInfo(
        {
          latitude: 34.0522,
          longitude: -118.2437,
          radius: 200
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;

      // 200 km from Los Angeles nearly reach Mexico, which NIFC does not cover, so no answer is an all-clear.
      expect(text.split('This search circle reaches or nearly reaches Mexico.')).toHaveLength(2);
      expect(text).not.toContain('✅');

      // Four answers carry no Safety Assessment, by design: an empty list, small or unsized
      // reports only, a failed list of fires without an outline, and a cut-short empty answer.
      // Each is recognised by its whole headline, so an unknown shape is not let through.
      const noAssessmentHeadlines = [
        '**No wildfire is in NIFC\'s list for the part of this circle that NIFC covers (radius 200 km).**',
        '**No wildfire of 10 acres or more is reported within 200 km.**',
        '**No wildfire of 10 acres or more was returned within 200 km, but the answer is incomplete.**',
        '**No mapped fire was found within 200 km.**',
        '**No wildfire was returned within 200 km, but the answer is incomplete.**'
      ];
      const headline = noAssessmentHeadlines.find(line => text.includes(line));

      if (headline === undefined) {
        // A fire list: outlined fires, or wildfires of 10 acres or more without an outline.
        expect(text).toMatch(/🔥 \*\*Found \d+ /);
        // The assessment covers an outlined wildfire or a fire of unknown type (the count lines
        // under the headline), or a named report. A list of planned burns, with small reports at
        // most, has none, by design (codex-F3).
        const reportedSection = text.split('## Fires reported without a mapped outline\n')[1] ?? '';
        const assessable =
          /^ {3}- \d+ wildfires?$/m.test(text) ||
          /^ {3}- \d+ fires? of unknown type$/m.test(text) ||
          /🔥 \*\*Found \d+ wildfires? of 10 acres or more /.test(text) ||
          /^- \*\*/m.test(reportedSection);
        if (assessable) {
          expect(text).toContain('\n## Safety Assessment\n');
        } else {
          expect(text).not.toContain('## Safety Assessment');
        }
      } else {
        // Every answer without an assessment says what it is not.
        expect(text).not.toContain('currently clear');
        expect(text).toContain('This is not an all-clear.');
      }

      console.log('\n=== Safety Assessment Test ===');
      console.log(`Headline: ${headline ?? 'fire list'}`);
      console.log(text.substring(0, 800));
    });

    it('reads the NIFC incident-location layer over the lower 48 states', async (ctx) => {
      // The service's own fixed transport texts (G9). Anything else, an unexpected body
      // included, is rethrown and fails the test.
      const transportMessages: ReadonlySet<string> = new Set([
        'NIFC service request timed out. The service may be temporarily unavailable.',
        'Unable to connect to the NIFC service. The service may be unreachable from this network.',
        'NIFC service is temporarily unavailable. Please try again later.',
        'NIFC service returned HTTP 429.'
      ]);
      const isTransport = (error: unknown): error is Error =>
        error instanceof Error &&
        (transportMessages.has(error.message) || /^NIFC service returned HTTP 5\d\d\.$/.test(error.message));

      let response: Awaited<ReturnType<NIFCService['queryIncidentLocations']>> | undefined;
      let transportFailure: Error | undefined;
      try {
        response = await new NIFCService().queryIncidentLocations(-125, 24, -66, 50);
      } catch (error) {
        if (!isTransport(error)) throw error;
        transportFailure = error;
      }
      if (transportFailure !== undefined) {
        skipUnverified(ctx, `NIFC incident locations: transport failure (${transportFailure.message})`);
      }
      if (response === undefined) throw new Error('unreachable: no response and no transport failure');

      const features = response.features;
      console.log('\n=== NIFC incident locations, lower 48 ===');
      console.log(`Rows: ${features.length}; exceededTransferLimit: ${String(response.exceededTransferLimit ?? false)}`);
      if (features.length === 0) {
        // An empty list is possible in a quiet week, and checks nothing below.
        skipUnverified(ctx, 'NIFC incident locations: the layer returned no row, so no field was checked');
      }

      const fields = [
        'IrwinID', 'IncidentName', 'IncidentTypeCategory', 'IncidentSize',
        'PercentContained', 'FireDiscoveryDateTime', 'InitialLatitude', 'InitialLongitude'
      ];
      for (const feature of features) {
        const attributes = feature.attributes ?? {};
        for (const field of fields) {
          expect(Object.prototype.hasOwnProperty.call(attributes, field), field).toBe(true);
        }
        expect(typeof attributes.IrwinID).toBe('string');
        expect(attributes.IncidentTypeCategory).not.toBe('RX');
        // The point is asked for in WGS84 (outSR=4326) and must fall in the box queried.
        const x = feature.geometry?.x;
        const y = feature.geometry?.y;
        expect(typeof x === 'number' && Number.isFinite(x) && x >= -125 && x <= -66, `x ${String(x)}`).toBe(true);
        expect(typeof y === 'number' && Number.isFinite(y) && y >= 24 && y <= 50, `y ${String(y)}`).toBe(true);
      }
      const categories = new Map<string, number>();
      for (const feature of features) {
        const category = String(feature.attributes?.IncidentTypeCategory ?? 'none');
        categories.set(category, (categories.get(category) ?? 0) + 1);
      }
      console.log(`Categories: ${[...categories].map(([c, n]) => `${c} ${n}`).join(', ')}`);
    });
  });

  describe('Validation', () => {
    it('should reject invalid coordinates', async () => {
      await expect(
        handleGetWildfireInfo(
          {
            latitude: -100, // Invalid
            longitude: -118
          },
          nifcService,
          UNUSED as LocationStore,
          UNUSED as GeocodingService
        )
      ).rejects.toThrow();
    });

    it('should handle missing coordinates', async () => {
      await expect(
        handleGetWildfireInfo({}, nifcService, UNUSED as LocationStore, UNUSED as GeocodingService)
      ).rejects.toThrow();
    });

    it('should clamp radius to valid range', async () => {
      // Radius < 1 should be clamped to 1
      const result = await handleGetWildfireInfo(
        {
          latitude: 34.0522,
          longitude: -118.2437,
          radius: 0.5 // Should be clamped to 1
        },
        nifcService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );

      expect(result).toBeDefined();
      const text = result.content[0].text;
      expect(text).toContain('1 km');
    });
  });
});
