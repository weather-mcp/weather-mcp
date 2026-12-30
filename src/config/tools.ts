/**
 * Tool configuration for Weather MCP Server
 *
 * Supports both presets and individual tool control for flexible configuration.
 *
 * Usage examples:
 * - ENABLED_TOOLS=basic                    # Only basic weather tools
 * - ENABLED_TOOLS=full                     # All tools except experimental
 * - ENABLED_TOOLS=basic,+air_quality       # Basic tools + air quality
 * - ENABLED_TOOLS=all,-marine              # All tools except marine
 * - ENABLED_TOOLS=forecast,current,alerts  # Specific tools only
 * - ENABLED_TOOLS=-alerts,standard         # Same as standard,-alerts: order between a preset
 *                                          #   and its +/- modifiers does not matter
 * - ENABLED_TOOLS=-alerts                  # Modifiers alone adjust the default basic preset
 */

import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

/**
 * Available tool names in the Weather MCP Server
 */
// The single source of truth for the tool-name set. TOOL_DEFINITIONS and the
// CallToolRequestSchema dispatch in src/server/weatherServer.ts are pinned to this list by
// tests/unit/tool-name-parity.test.ts — add a tool here and that test names
// every other place you still have to edit.
export const TOOL_NAMES = [
  'get_forecast',
  'get_current_conditions',
  'get_alerts',
  'get_historical_weather',
  'get_weather_summary',
  'check_service_status',
  'search_location',
  'get_air_quality',
  'get_marine_conditions',
  'get_weather_imagery',
  'get_lightning_activity',
  'get_river_conditions',
  'get_wildfire_info',
  'get_aviation_weather',
  'get_space_weather',
  'get_agricultural_weather',
  'get_climate_trend',
  'save_location',
  'list_saved_locations',
  'get_saved_location',
  'remove_saved_location'
] as const;

export type ToolName = typeof TOOL_NAMES[number];

/**
 * Per-tool display title and MCP behaviour annotations, spread into each entry of
 * TOOL_DEFINITIONS (src/server/weatherServer.ts) so they reach `tools/list` as written.
 *
 * Record<ToolName, …> makes completeness a compile error. A tool with no entry would ship
 * with the spec defaults (`readOnlyHint: false`, `destructiveHint: true`), which tell a client
 * that a weather lookup may be a destructive write. `destructiveHint` and `idempotentHint` are
 * omitted on read-only tools: the spec gives them meaning only when `readOnlyHint` is false.
 * The hints are advisory; a client decides what to do with them. Each entry is its own object,
 * so a later edit to one tool cannot change a neighbour.
 */
export const TOOL_METADATA: Record<ToolName, { title: string; annotations: ToolAnnotations }> = {
  get_forecast: { title: 'Weather Forecast', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_current_conditions: { title: 'Current Conditions', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_alerts: { title: 'Weather Alerts', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_historical_weather: { title: 'Historical Weather', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_weather_summary: { title: 'Weather Summary', annotations: { readOnlyHint: true, openWorldHint: true } },
  check_service_status: { title: 'Service Status', annotations: { readOnlyHint: true, openWorldHint: true } },
  search_location: { title: 'Search Location', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_air_quality: { title: 'Air Quality', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_marine_conditions: { title: 'Marine Conditions', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_weather_imagery: { title: 'Weather Imagery', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_lightning_activity: { title: 'Lightning Activity', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_river_conditions: { title: 'River Conditions', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_wildfire_info: { title: 'Wildfire Info', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_aviation_weather: { title: 'Aviation Weather', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_space_weather: { title: 'Space Weather', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_agricultural_weather: { title: 'Agricultural Weather', annotations: { readOnlyHint: true, openWorldHint: true } },
  get_climate_trend: { title: 'Climate Trend', annotations: { readOnlyHint: true, openWorldHint: true } },
  // Overwrites an existing alias and clears a field on an explicit "", so not additive-only;
  // geocodes location_query against external services; a repeat call rewrites updated_at.
  save_location: {
    title: 'Save Location',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  list_saved_locations: { title: 'List Saved Locations', annotations: { readOnlyHint: true, openWorldHint: false } },
  get_saved_location: { title: 'Get Saved Location', annotations: { readOnlyHint: true, openWorldHint: false } },
  remove_saved_location: {
    title: 'Remove Saved Location',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  }
};

/**
 * Tool presets for easy configuration
 */
const TOOL_PRESETS: Record<string, ToolName[]> = {
  // The DEFAULT preset (used when ENABLED_TOOLS is unset), so this is what most
  // users actually see. Led by get_weather_summary (one call answers the common
  // "what's the weather?" question), with the atomic follow-up tools and
  // geocoding/health-check helpers. Every tool accepts city_name/location_name,
  // so this 6-tool set covers the bulk of real usage on its own.
  basic: [
    'get_weather_summary',
    'get_forecast',
    'get_current_conditions',
    'get_alerts',
    'search_location',
    'check_service_status'
  ],

  // Basic + history, air quality, and saved-location personalization
  standard: [
    'get_weather_summary',
    'get_forecast',
    'get_current_conditions',
    'get_alerts',
    'get_historical_weather',
    'get_air_quality',
    'search_location',
    'check_service_status',
    'save_location',
    'list_saved_locations',
    'get_saved_location',
    'remove_saved_location'
  ],

  // Standard + the specialized environmental & safety tools (everything)
  full: [
    'get_weather_summary',
    'get_forecast',
    'get_current_conditions',
    'get_alerts',
    'get_historical_weather',
    'get_air_quality',
    'get_marine_conditions',
    'get_weather_imagery',
    'get_lightning_activity',
    'get_river_conditions',
    'get_wildfire_info',
    'get_aviation_weather',
    'get_space_weather',
    'get_agricultural_weather',
    'get_climate_trend',
    'search_location',
    'check_service_status',
    'save_location',
    'list_saved_locations',
    'get_saved_location',
    'remove_saved_location'
  ],

  // All available tools (identical set to `full`)
  all: [
    'get_weather_summary',
    'get_forecast',
    'get_current_conditions',
    'get_alerts',
    'get_historical_weather',
    'check_service_status',
    'search_location',
    'get_air_quality',
    'get_marine_conditions',
    'get_weather_imagery',
    'get_lightning_activity',
    'get_river_conditions',
    'get_wildfire_info',
    'get_aviation_weather',
    'get_space_weather',
    'get_agricultural_weather',
    'get_climate_trend',
    'save_location',
    'list_saved_locations',
    'get_saved_location',
    'remove_saved_location'
  ]
};

/**
 * Tool aliases for convenience (short names)
 */
const TOOL_ALIASES: Record<string, ToolName> = {
  'forecast': 'get_forecast',
  'current': 'get_current_conditions',
  'conditions': 'get_current_conditions',
  'alerts': 'get_alerts',
  'warnings': 'get_alerts',
  'historical': 'get_historical_weather',
  'history': 'get_historical_weather',
  'summary': 'get_weather_summary',
  'weather_summary': 'get_weather_summary',
  'overview': 'get_weather_summary',
  'status': 'check_service_status',
  'location': 'search_location',
  'search': 'search_location',
  'air_quality': 'get_air_quality',
  'aqi': 'get_air_quality',
  'marine': 'get_marine_conditions',
  'ocean': 'get_marine_conditions',
  'waves': 'get_marine_conditions',
  'imagery': 'get_weather_imagery',
  'radar': 'get_weather_imagery',
  'satellite': 'get_weather_imagery',
  'lightning': 'get_lightning_activity',
  'strikes': 'get_lightning_activity',
  'thunderstorm': 'get_lightning_activity',
  'river': 'get_river_conditions',
  'rivers': 'get_river_conditions',
  'flood': 'get_river_conditions',
  'streamflow': 'get_river_conditions',
  'wildfire': 'get_wildfire_info',
  'wildfires': 'get_wildfire_info',
  'fire': 'get_wildfire_info',
  'fires': 'get_wildfire_info',
  'smoke': 'get_wildfire_info',
  'aviation': 'get_aviation_weather',
  'space_weather': 'get_space_weather',
  'aurora': 'get_space_weather',
  'kp': 'get_space_weather',
  'agriculture': 'get_agricultural_weather',
  'agricultural_weather': 'get_agricultural_weather',
  'farm': 'get_agricultural_weather',
  'soil': 'get_agricultural_weather',
  'gdd': 'get_agricultural_weather',
  'climate_trend': 'get_climate_trend',
  'climate': 'get_climate_trend'
};

/**
 * Parse the ENABLED_TOOLS environment variable
 *
 * Supports:
 * - Presets: "basic", "standard", "full", "all"
 * - Individual tools: "forecast,current,alerts"
 * - Adding to presets: "basic,+air_quality"
 * - Removing from presets: "all,-marine"
 * - Combinations: "standard,+air_quality,-alerts"
 *
 * Two passes over one token list. The base set is the union of every bare token (preset, tool
 * or alias) in token order, or the `basic` preset when the value has no bare token at all. Every
 * `+tool` / `-tool` then applies to that base, in token order. So a modifier's position relative
 * to a bare token never changes the result; a value that lists every bare token before its
 * modifiers gives the same tools, in the same order, as the old single-pass parser did.
 *
 * @param envValue The ENABLED_TOOLS environment variable value
 * @returns Set of enabled tool names
 */
function parseEnabledTools(envValue: string | undefined): Set<ToolName> {
  const parts = (envValue ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const isModifier = (part: string): boolean => part.startsWith('+') || part.startsWith('-');
  const bareParts = parts.filter(part => !isModifier(part));

  // Pass 1 — the base. No bare token at all (unset, empty, or modifiers only) → the default
  // preset. Bare tokens that are all unknown still give an empty base, not the default.
  const enabledTools = new Set<ToolName>(bareParts.length === 0 ? TOOL_PRESETS.basic : []);

  for (const part of bareParts) {
    if (Object.prototype.hasOwnProperty.call(TOOL_PRESETS, part)) {
      for (const tool of TOOL_PRESETS[part]) {
        enabledTools.add(tool);
      }
      continue;
    }

    const resolvedTool = resolveToolName(part);
    if (resolvedTool) {
      enabledTools.add(resolvedTool);
    } else {
      console.warn(`Unknown tool or preset: "${part}"`);
    }
  }

  // Pass 2 — modifiers, in token order, against the base.
  for (const part of parts) {
    // Handle additions (+tool)
    if (part.startsWith('+')) {
      const toolName = part.slice(1);
      const resolvedTool = resolveToolName(toolName);
      if (resolvedTool) {
        enabledTools.add(resolvedTool);
      } else {
        console.warn(`Unknown tool to add: "${toolName}"`);
      }
      continue;
    }

    // Handle removals (-tool)
    if (part.startsWith('-')) {
      const toolName = part.slice(1);
      const resolvedTool = resolveToolName(toolName);
      if (resolvedTool) {
        enabledTools.delete(resolvedTool);
      } else {
        console.warn(`Unknown tool to remove: "${toolName}"`);
      }
    }
    // Bare tokens were applied in pass 1.
  }

  return enabledTools;
}

/**
 * Resolve a tool name or alias to the canonical tool name
 * @param name Tool name or alias
 * @returns Canonical tool name or undefined if not found
 */
function resolveToolName(name: string): ToolName | undefined {
  const normalized = name.toLowerCase();

  // Check if it's already a canonical name
  if (isToolName(normalized)) {
    return normalized as ToolName;
  }

  // Check aliases
  if (Object.prototype.hasOwnProperty.call(TOOL_ALIASES, normalized)) {
    return TOOL_ALIASES[normalized];
  }

  return undefined;
}

/**
 * Type guard to check if a string is a valid ToolName
 */
function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

/**
 * Tool configuration singleton
 */
class ToolConfig {
  private enabledTools: Set<ToolName>;

  constructor() {
    this.enabledTools = parseEnabledTools(process.env.ENABLED_TOOLS);

    // Log enabled tools for debugging
    if (this.enabledTools.size > 0) {
      console.error(`[ToolConfig] Enabled tools (${this.enabledTools.size}): ${Array.from(this.enabledTools).join(', ')}`);
    } else {
      console.error('[ToolConfig] Warning: No tools enabled!');
    }
  }

  /**
   * Check if a specific tool is enabled
   */
  isEnabled(tool: ToolName): boolean {
    return this.enabledTools.has(tool);
  }

  /**
   * Get all enabled tools
   */
  getEnabledTools(): ToolName[] {
    return Array.from(this.enabledTools);
  }
}

// Export singleton instance
export const toolConfig = new ToolConfig();

// Export preset definitions for documentation
export const PRESETS = TOOL_PRESETS;

/**
 * Ceiling on the JSON size of the `tools/list` result, per preset, in bytes.
 * Every MCP client puts this payload into model context on every turn, so it is
 * a standing context cost. Each value is the measured payload rounded up to the
 * next 1,000 bytes, so growth past it is a deliberate edit of this file rather
 * than a description that quietly grew. Measured 2026-11-28 in UTF-8 bytes
 * (Buffer.byteLength, not String.length — the descriptions carry em-dashes, and
 * a code-unit count under-reports): basic 13,861, full 32,970. `full` raised from
 * 32,000 on purpose, for the per-tool `title` and `annotations` (TOOL_METADATA,
 * plan-tool-annotations); `basic` stayed inside 14,000. Re-measured 2026-11-28 on the
 * built dist: `full` 34,617 with get_aviation_weather (plan-aviation-weather-tool), so
 * raised from 33,000 to 35,000 on purpose; `basic` 13,861 and `standard` 22,682 unchanged,
 * because neither preset carries the tool. Re-measured 2026-11-29 on the built dist
 * with get_forecast's include_discussion (plan-nws-discussion-spc-outlook): basic 14,102,
 * standard 22,923, full 34,858. `basic` raised from 14,000 to 15,000 on purpose;
 * `full` stays inside 35,000. Re-measured 2026-11-29 on the built dist with the
 * get_marine_conditions observed tides, water level and buoy clause
 * (plan-marine-tides-buoys): basic 14,102 and standard 22,923 unchanged (neither
 * preset carries the tool), full 34,989. The next 1,000 above it is 35,000, so `full`
 * is unchanged, with 11 bytes of headroom: the next description edit in `full` raises it.
 * Re-measured 2026-11-30 on the built dist with get_forecast's include_solar
 * (plan-solar-forecast): basic 14,362, standard 23,183, full 35,249. `full` raised from
 * 35,000 to 36,000 on purpose, leaving 751 bytes of headroom; `basic` stays inside 15,000
 * with 638. Re-measured 2026-11-30 on the built dist with get_weather_imagery's composite
 * description naming satellite maps (plan-satellite-composite): basic 14,362 and standard
 * 23,183 unchanged (neither preset carries the tool), full 35,247 (2 bytes shorter),
 * leaving 753 bytes of headroom. Budgets unchanged. Re-measured 2026-11-30 on the built dist
 * with get_forecast's seasonal granularity (plan-seasonal-outlook): basic 14,549, standard 23,370,
 * full 35,434. No ceiling raised: `basic` keeps 451 bytes of headroom under 15,000 and `full`
 * keeps 566 under 36,000. Re-measured 2026-11-30 on the built dist with get_space_weather
 * (plan-space-weather), whose definition is 1,219 bytes: basic 14,549 and standard 23,370
 * unchanged (neither preset carries the tool), full 36,654 (`all` the same). `full` raised
 * from 36,000 to 37,000 on purpose, leaving 346 bytes of headroom. Re-measured 2026-12-03 on
 * the built dist with get_river_conditions' Canada hydrometric path (plan-canada-river-gauges): basic 14,634
 * and standard 23,385 unchanged (neither preset carries the tool), full 37,025 (`all` the same).
 * `full` raised from 37,000 to 38,000 on purpose, leaving 975 bytes of headroom. Re-measured 2026-12-03 on the built dist with
 * get_marine_conditions' modelled tide and sea surface temperature clause
 * (plan-marine-modelled-tide-sst): basic 14,634 and standard 23,385 unchanged (neither
 * preset carries the tool), full 37,118 (`all` the same). Budgets unchanged: `full` keeps
 * 882 bytes of headroom under 38,000. Re-measured 2026-12-04 on the built dist with
 * get_river_conditions' radius declaring no default and listing the per-path defaults
 * (plan-river-radius-schema-default), against main at v1.61.2 (basic 14,651, standard
 * 23,475, full 37,208): basic 14,651 and standard 23,475 unchanged (neither preset carries
 * the tool), full 37,193 (`all` the same, 15 bytes shorter). Budgets unchanged: `full`
 * keeps 807 bytes of headroom under 38,000. Re-measured 2026-12-05 on the built dist with
 * get_space_weather's description naming the radio blackout and solar radiation storm scales and
 * the SWPC watches and warnings in effect (plan-swpc-scales-watches): basic 14,651 and standard
 * 23,475 unchanged (neither preset carries the tool), full 37,273 (`all` the same, 80 bytes
 * longer). Budgets unchanged: `full` keeps 727 bytes of headroom under 38,000. Re-measured
 * 2026-12-05 on the built dist with get_alerts' description naming the Environment Agency flood
 * warnings for points in England (plan-ea-flood-warnings): basic 14,722, standard 23,546, full
 * 37,344 (`all` the same), each 71 bytes longer. Budgets unchanged: `basic` keeps 278 bytes of
 * headroom under 15,000 and `full` keeps 656 under 38,000. Re-measured 2026-12-07 on the built dist
 * with the `composite` description no longer promising coastlines (plan-imagery-outline-claims):
 * basic 14,722, standard 23,546, full 37,548 (`all` the same, 16 bytes shorter); budgets unchanged.
 * Re-measured 2026-12-07 with get_air_quality's description naming the Canadian AQHI (plan-eccc-aqhi):
 * basic 14,722 unchanged (the tool is not in it), standard 23,686, full 37,688 (`all` the same), each
 * 140 bytes longer. Budgets unchanged: `full` keeps 312 bytes of headroom under 38,000.
 * Re-measured 2026-12-07 on the built dist with get_agricultural_weather (plan-agriculture-tool),
 * whose definition is 2,406 bytes: basic 14,722 and standard 23,686 unchanged (neither preset
 * carries the tool), full 40,095 (`all` the same). `full` raised from 38,000 to 41,000 on purpose,
 * leaving 905 bytes of headroom.
 * Re-measured 2026-12-07 on the built dist with get_climate_trend (plan-observed-climate-trend),
 * whose definition is 1,598 bytes: basic 14,722 and standard 23,686 unchanged (neither preset
 * carries the tool), full 41,694 (`all` the same). `full` raised from 41,000 to 42,000 on purpose,
 * leaving 306 bytes of headroom.
 * Re-measured 2026-12-15 on the built dist with get_air_quality's description naming Singapore's PSI and
 * PM2.5 (plan-international-observed-air-quality): basic 14,870 unchanged, standard 23,905, full 41,913
 * (`all` the same), the last two 71 bytes longer. Budgets unchanged: `full` keeps 87 bytes of headroom.
 * Re-measured 2026-12-16 on the built dist with get_alerts' description naming Botswana, Belize, Madagascar
 * and Nigeria (plan-cap-shared-bucket-first-six): basic 14,909, standard 23,944, full 41,952 (`all` the
 * same), each 39 bytes longer. Budgets unchanged: `basic` keeps 91 bytes of headroom and `full` keeps 48.
 * Re-measured 2026-12-16 on the built dist with get_alerts' description naming Costa Rica, Ecuador, Panama,
 * Paraguay and Libya in a shorter sentence (plan-cap-shared-bucket-next-group): basic 14,916, standard
 * 23,951, full 41,959 (`all` the same), each 7 bytes longer. Budgets unchanged: `basic` keeps 84 bytes of
 * headroom and `full` keeps 41.
 * Re-measured 2026-12-21 on the built dist with get_alerts' description naming Qatar, Bahrain and Tanzania
 * (plan-qatar-bahrain-tanzania-alerts): basic 14,942, standard 23,977, full 41,985 (`all` the same), each 26
 * bytes longer. Budgets unchanged: `basic` keeps 58 bytes of headroom and `full` keeps 15, so the next
 * country name needs a decision first: a shorter text or, on purpose, a new budget.
 * Re-measured 2026-12-23 on the built dist with a shorter `limit` text on get_historical_weather
 * (plan-us-past-weather-cut): basic 14,942 unchanged (the tool is not in it), standard 23,930, full 41,938
 * (`all` the same), the last two 47 bytes shorter. Budgets unchanged: `full` keeps 62 bytes of headroom.
 * Re-measured 2026-12-23 on the built dist with get_forecast's `include_severe_weather` text promising wind
 * and tropical chances only when NWS publishes them (plan-severe-wind-promise): basic 14,974, standard 23,962,
 * full 41,970 (`all` the same), each 32 bytes longer. Budgets unchanged: `basic` keeps 26 bytes of headroom
 * and `full` keeps 30.
 * Re-measured 2026-12-24 on the built dist with get_historical_weather's description saying that dates are
 * days at the location (plan-us-past-weather-local-days): basic 14,974 unchanged (the tool is not in it),
 * standard 23,895, full 41,903 (`all` the same), the last two 67 bytes shorter. Budgets unchanged: `full`
 * keeps 97 bytes of headroom.
 * Re-measured 2026-12-24 on the built dist with get_marine_conditions' description promising one line of advice
 * and no safety assessment (plan-small-faults-1224): basic 14,974 and standard 23,895 unchanged (the tool is in
 * neither), full 41,945 (`all` the same), 42 bytes longer. Budgets unchanged: `full` keeps 55 bytes of headroom.
 * Re-measured 2026-12-25 on the built dist with get_alerts' description naming Cameroon and Egypt and a shorter
 * sentence about the Google key (plan-more-national-warnings): basic 14,952, standard 23,873, full 41,923
 * (`all` the same), each 22 bytes shorter. Budgets unchanged: `basic` keeps 48 bytes of headroom and `full` 77.
 * Re-measured 2026-12-26 on the built dist with get_alerts' description naming the Dominican Republic
 * (plan-dominican-warnings): basic 14,976, standard 23,897, full 41,947 (`all` the same), each 24 bytes longer.
 * Budgets unchanged: `basic` keeps 24 bytes of headroom and `full` 53, so the next country name needs a shorter
 * text first.
 * Re-measured 2026-12-26 on the built dist with get_air_quality's description naming the US smoke forecast and
 * two shorter phrases before it (plan-smoke-forecasts): basic 14,976 unchanged (it does not carry the tool),
 * standard 23,945, full 41,995 (`all` the same), the last two 48 bytes longer. Budgets unchanged: `full` keeps 5
 * bytes of headroom, so the next description edit needs a shorter text first.
 * Re-measured 2026-12-27 on the built dist with get_current_conditions' `include_fire_weather` text naming the
 * drought lines in a shorter text (plan-drought-outlook): basic 14,972, standard 23,941, full 41,991 (`all` the
 * same), each 4 bytes shorter. Budgets unchanged: `basic` keeps 28 bytes of headroom and `full` 9.
 * Re-measured 2026-12-27 on the built dist with get_forecast naming the radar nowcast in the Nordic countries, in
 * four shorter texts (plan-nordic-rain-nowcast): basic 14,914, standard 23,883, full 41,933 (`all` the same), each
 * 58 bytes shorter. Budgets unchanged: `basic` keeps 86 bytes of headroom and `full` 67.
 * Re-measured 2026-12-29 on the built dist with get_alerts naming Malaysia (plan-warnings-malaysia): basic 14,939,
 * standard 23,908, full 41,958 (`all` the same), each 25 bytes longer. Budgets unchanged: `basic` keeps 61 bytes of
 * headroom and `full` 42.
 *
 * Re-measured 2026-12-29 on the built dist with get_alerts naming Algeria too (plan-warnings-next-countries): basic
 * 14,948, standard 23,917, full 41,967 (`all` the same), each 9 bytes longer. Budgets unchanged: `basic` keeps 52 bytes
 * of headroom and `full` 33.
 * Re-measured 2026-12-30 on the built dist after a review of the descriptions against the handlers: basic 14,957,
 * standard 23,928, full 41,940 (`all` the same): 9 and 11 bytes longer, and 27 bytes shorter. Budgets unchanged: `basic`
 * keeps 43 bytes of headroom and `full` 60.
 * Re-measured 2026-12-30 on the built dist without the four unit options of get_agricultural_weather that had no
 * effect: basic 14,957 and standard 23,928 unchanged (neither has the tool), full 41,493 (`all` the same), 447 bytes
 * shorter. Budgets unchanged: `full` keeps 507 bytes of headroom.
 */
export const TOOLS_LIST_BYTE_BUDGET: Record<'basic' | 'full', number> = {
  basic: 15000,
  full: 42000,
};
