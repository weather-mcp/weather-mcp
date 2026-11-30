import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LocationStore } from '../../src/services/locationStore.js';
import { handleSaveLocation } from '../../src/handlers/savedLocationsHandler.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

describe('Saved Locations - Metadata preservation on update (bug fix F1)', () => {
  let locationStore: LocationStore;
  let geocodingService: GeocodingService;
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-test-'));
    const storePath = join(tempDir, 'locations.json');
    locationStore = new LocationStore(storePath);
    geocodingService = new GeocodingService();
  });

  afterEach(() => {
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  });

  describe('New location save persists all provided fields (regression guard)', () => {
    it('should persist description, alternateNames, and notes on initial save', async () => {
      const result = await handleSaveLocation(
        {
          alias: 'auntlisa',
          latitude: 41.8781,
          longitude: -87.6298,
          name: "Aunt Lisa's House",
          description: "My sister's house",
          alternateNames: ["sister's place", "Lisa's house"],
          notes: 'Bring an umbrella, always rains there'
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('auntlisa');
      expect(saved?.description).toBe("My sister's house");
      expect(saved?.alternateNames).toEqual(["sister's place", "Lisa's house"]);
      expect(saved?.notes).toBe('Bring an umbrella, always rains there');

      expect(result.content[0].text).toContain("My sister's house");
      expect(result.content[0].text).toContain("sister's place");
      expect(result.content[0].text).toContain('Bring an umbrella');
    });
  });

  describe('Partial update preserves metadata (the exact live repro for F1)', () => {
    it('should keep description, alternateNames, and notes intact after an activities-only update', async () => {
      // Initial save with full metadata
      await handleSaveLocation(
        {
          alias: 'cabin',
          latitude: 39.0968,
          longitude: -120.0324,
          name: 'Lake Tahoe Cabin',
          description: 'The lake house',
          alternateNames: ['the cabin', 'tahoe place'],
          notes: 'Winterize by November'
        },
        locationStore,
        geocodingService
      );

      // Partial update: only touch activities
      const result = await handleSaveLocation(
        {
          alias: 'cabin',
          activities: ['boating', 'fishing']
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('cabin');
      expect(saved?.name).toBe('Lake Tahoe Cabin');
      expect(saved?.latitude).toBe(39.0968);
      expect(saved?.longitude).toBe(-120.0324);
      expect(saved?.activities).toEqual(['boating', 'fishing']);

      // The bug: these used to be silently dropped (set to undefined) on any update
      expect(saved?.description).toBe('The lake house');
      expect(saved?.alternateNames).toEqual(['the cabin', 'tahoe place']);
      expect(saved?.notes).toBe('Winterize by November');

      // Confirmation output should reflect the effective (post-merge) values
      expect(result.content[0].text).toContain('The lake house');
      expect(result.content[0].text).toContain('the cabin');
      expect(result.content[0].text).toContain('Winterize by November');
    });

    it('should preserve metadata when updating only the name', async () => {
      await handleSaveLocation(
        {
          alias: 'office',
          latitude: 37.7749,
          longitude: -122.4194,
          name: 'SF Office',
          description: 'Downtown office',
          notes: 'Badge required'
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'office',
          name: 'San Francisco HQ'
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('office');
      expect(saved?.name).toBe('San Francisco HQ');
      expect(saved?.description).toBe('Downtown office');
      expect(saved?.notes).toBe('Badge required');
    });
  });

  describe('Explicit clear vs omit semantics', () => {
    it('should clear description with an explicit empty string while omitted fields are kept', async () => {
      await handleSaveLocation(
        {
          alias: 'trailhead',
          latitude: 45.0,
          longitude: -110.0,
          name: 'Mountain Trailhead',
          description: 'Start of the loop trail',
          alternateNames: ['the trailhead'],
          notes: 'Parking fills up early'
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'trailhead',
          description: ''
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('trailhead');
      expect(saved?.description).toBeUndefined();
      // Omitted fields remain untouched
      expect(saved?.alternateNames).toEqual(['the trailhead']);
      expect(saved?.notes).toBe('Parking fills up early');
    });

    it('should clear alternateNames with an explicit empty array', async () => {
      await handleSaveLocation(
        {
          alias: 'park',
          latitude: 40.0,
          longitude: -105.0,
          name: 'City Park',
          alternateNames: ['the park', 'central green']
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'park',
          alternateNames: []
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('park');
      expect(saved?.alternateNames).toBeUndefined();
    });

    it('should clear notes with an explicit empty string', async () => {
      await handleSaveLocation(
        {
          alias: 'river',
          latitude: 45.0,
          longitude: -110.0,
          name: 'River Bend',
          notes: 'Watch for high water in spring'
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'river',
          notes: ''
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('river');
      expect(saved?.notes).toBeUndefined();
    });

    it('should never persist empty strings or arrays — cleared fields normalize to undefined', async () => {
      await handleSaveLocation(
        {
          alias: 'lot',
          latitude: 40.0,
          longitude: -105.0,
          name: 'Parking Lot',
          description: '   ', // whitespace-only should also normalize to undefined
          alternateNames: ['', '   '],
          notes: '\t\n'
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('lot');
      expect(saved?.description).toBeUndefined();
      expect(saved?.alternateNames).toBeUndefined();
      expect(saved?.notes).toBeUndefined();
    });
  });

  describe('Full re-save with new coordinates preserves omitted metadata', () => {
    it('should keep description, alternateNames, and notes when re-saving with new coordinates', async () => {
      await handleSaveLocation(
        {
          alias: 'movedspot',
          latitude: 34.0,
          longitude: -118.0,
          name: 'Old Spot',
          description: 'A favorite hangout',
          alternateNames: ['the spot'],
          notes: 'Great sunsets'
        },
        locationStore,
        geocodingService
      );

      // Full re-save: new coordinates + name provided, metadata omitted
      const result = await handleSaveLocation(
        {
          alias: 'movedspot',
          latitude: 34.5,
          longitude: -118.5,
          name: 'New Spot'
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('movedspot');
      expect(saved?.name).toBe('New Spot');
      expect(saved?.latitude).toBe(34.5);
      expect(saved?.longitude).toBe(-118.5);

      // The bug: full re-save also silently dropped these
      expect(saved?.description).toBe('A favorite hangout');
      expect(saved?.alternateNames).toEqual(['the spot']);
      expect(saved?.notes).toBe('Great sunsets');

      expect(result.content[0].text).toContain('A favorite hangout');
      expect(result.content[0].text).toContain('the spot');
      expect(result.content[0].text).toContain('Great sunsets');
    });

    it('should keep activities when re-saving with new coordinates (round-2 live find)', async () => {
      await handleSaveLocation(
        {
          alias: 'activespot',
          latitude: 34.0,
          longitude: -118.0,
          name: 'Old Spot',
          activities: ['hiking', 'fishing']
        },
        locationStore,
        geocodingService
      );

      // Full re-save: new coordinates + name provided, activities omitted.
      // Only the partial-update path used to preserve activities.
      await handleSaveLocation(
        {
          alias: 'activespot',
          latitude: 34.5,
          longitude: -118.5,
          name: 'New Spot'
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('activespot');
      expect(saved?.name).toBe('New Spot');
      expect(saved?.activities).toEqual(['hiking', 'fishing']);
    });

    it('should still clear activities with an explicit empty array on a full re-save', async () => {
      await handleSaveLocation(
        {
          alias: 'clearspot',
          latitude: 34.0,
          longitude: -118.0,
          name: 'Old Spot',
          activities: ['hiking']
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'clearspot',
          latitude: 34.5,
          longitude: -118.5,
          name: 'New Spot',
          activities: []
        },
        locationStore,
        geocodingService
      );

      expect(locationStore.get('clearspot')?.activities).toBeUndefined();
    });

    it('should allow overriding metadata during a full re-save while other fields stay preserved', async () => {
      await handleSaveLocation(
        {
          alias: 'campsite',
          latitude: 37.8651,
          longitude: -119.5383,
          name: 'Yosemite Valley',
          description: 'Base camp',
          alternateNames: ['the valley'],
          notes: 'Bear boxes provided'
        },
        locationStore,
        geocodingService
      );

      await handleSaveLocation(
        {
          alias: 'campsite',
          latitude: 37.9,
          longitude: -119.6,
          name: 'Yosemite Valley',
          description: 'New base camp location'
          // alternateNames and notes omitted -> preserved
        },
        locationStore,
        geocodingService
      );

      const saved = locationStore.get('campsite');
      expect(saved?.description).toBe('New base camp location');
      expect(saved?.alternateNames).toEqual(['the valley']);
      expect(saved?.notes).toBe('Bear boxes provided');
    });
  });

  describe('Validation', () => {
    it('should reject non-string description', async () => {
      await expect(
        handleSaveLocation(
          {
            alias: 'test',
            latitude: 40.0,
            longitude: -105.0,
            name: 'Test Location',
            description: 123 as unknown as string
          },
          locationStore,
          geocodingService
        )
      ).rejects.toThrow('description must be a string');
    });

    it('should reject non-array alternateNames', async () => {
      await expect(
        handleSaveLocation(
          {
            alias: 'test',
            latitude: 40.0,
            longitude: -105.0,
            name: 'Test Location',
            alternateNames: 'nope' as unknown as string[]
          },
          locationStore,
          geocodingService
        )
      ).rejects.toThrow('alternateNames must be an array of strings');
    });

    it('should reject non-string alternateNames entries', async () => {
      await expect(
        handleSaveLocation(
          {
            alias: 'test',
            latitude: 40.0,
            longitude: -105.0,
            name: 'Test Location',
            alternateNames: [123] as unknown as string[]
          },
          locationStore,
          geocodingService
        )
      ).rejects.toThrow('Each alternate name must be a string');
    });

    it('should reject non-string notes', async () => {
      await expect(
        handleSaveLocation(
          {
            alias: 'test',
            latitude: 40.0,
            longitude: -105.0,
            name: 'Test Location',
            notes: 123 as unknown as string
          },
          locationStore,
          geocodingService
        )
      ).rejects.toThrow('notes must be a string');
    });
  });
  /**
   * Contract 9 — a geocoded re-save must not overwrite a concurrent metadata edit.
   *
   * `save_location` reads the existing entry near the top of the handler, then a
   * full re-save by `location_query` awaits the geocoder. Restoring omitted
   * metadata from that pre-await snapshot loses whatever another client wrote
   * during the network round trip — a window measured in network latency, not in
   * the store's own microseconds. The merge base is therefore re-read after the
   * last await, immediately before the write.
   */
  describe('Concurrent metadata edit during a geocoded re-save (contract 9)', () => {
    /**
     * Replace the injected geocoder with one that blocks until the returned
     * function is called, so the test controls exactly when the await resumes.
     * A unit test may not reach the network.
     */
    function deferGeocoder(coords: { latitude: number; longitude: number; name: string }): () => void {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      geocodingService.geocode = (async () => {
        await gate;
        return [
          {
            name: coords.name,
            display_name: `${coords.name}, Chicago, Illinois, United States`,
            latitude: coords.latitude,
            longitude: coords.longitude,
            timezone: 'America/Chicago',
            country_code: 'US',
            admin1: 'Illinois',
            confidence: 'medium',
            source: 'nominatim'
          }
        ];
      }) as typeof geocodingService.geocode;

      return release;
    }

    it("keeps a second client's notes and activities written while the geocode was in flight", async () => {
      // A saved entry with metadata this re-save will omit.
      locationStore.set('auntlisa', {
        name: "Aunt Lisa's House",
        latitude: 41.8781,
        longitude: -87.6298,
        notes: 'original notes',
        activities: ['original']
      });

      const releaseGeocode = deferGeocoder({
        latitude: 41.9,
        longitude: -87.7,
        name: 'Relocated House'
      });

      // Client A starts a full re-save by location_query, omitting notes and activities.
      const savePromise = handleSaveLocation(
        {
          alias: 'auntlisa',
          location_query: 'Chicago, IL'
        },
        locationStore,
        geocodingService
      );

      // Let the handler reach the geocoder await before the second client writes.
      await Promise.resolve();
      await Promise.resolve();

      // Client B — a separate LocationStore instance on the same file, as a second
      // process would be — edits exactly the fields A omitted.
      const otherClient = new LocationStore(join(tempDir, 'locations.json'));
      const current = otherClient.get('auntlisa');
      expect(current).toBeDefined();
      otherClient.set('auntlisa', {
        ...current!,
        notes: 'updated by the other client',
        activities: ['kayaking']
      });

      releaseGeocode();
      await savePromise;

      const saved = locationStore.get('auntlisa');

      // A's geocoded coordinates won, because A supplied them...
      expect(saved?.latitude).toBeCloseTo(41.9, 5);
      expect(saved?.longitude).toBeCloseTo(-87.7, 5);
      expect(saved?.name).toBe('Relocated House');

      // ...and B's metadata survived, because A omitted it.
      expect(saved?.notes).toBe('updated by the other client');
      expect(saved?.activities).toEqual(['kayaking']);
    });

    it('does not resurrect metadata when the second client removed the alias mid-flight', async () => {
      locationStore.set('auntlisa', {
        name: "Aunt Lisa's House",
        latitude: 41.8781,
        longitude: -87.6298,
        notes: 'original notes',
        activities: ['original'],
        description: 'original description'
      });

      const releaseGeocode = deferGeocoder({
        latitude: 41.9,
        longitude: -87.7,
        name: 'Relocated House'
      });

      const savePromise = handleSaveLocation(
        {
          alias: 'auntlisa',
          location_query: 'Chicago, IL'
        },
        locationStore,
        geocodingService
      );

      await Promise.resolve();
      await Promise.resolve();

      const otherClient = new LocationStore(join(tempDir, 'locations.json'));
      expect(otherClient.remove('auntlisa')).toBe(true);

      releaseGeocode();
      await savePromise;

      // The entry is recreated from what this call supplied. The stale metadata is
      // gone, not preserved.
      const saved = locationStore.get('auntlisa');
      expect(saved).toBeDefined();
      expect(saved?.name).toBe('Relocated House');
      expect(saved?.notes).toBeUndefined();
      expect(saved?.activities).toBeUndefined();
      expect(saved?.description).toBeUndefined();
    });
  });
});
