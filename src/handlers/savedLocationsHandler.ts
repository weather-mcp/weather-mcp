/**
 * Handlers for saved location management tools
 */

import { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import { quoteCallerValue } from '../utils/validation.js';
import { assertCoordinateInput, otherPlacesFor } from '../utils/locationResolver.js';
import { formatSavedOtherPlacesLine } from '../utils/otherPlaces.js';
import { CallerInputError } from '../errors/ApiError.js';
import {
  SAVED_LOCATION_LIST_LIMITS,
  SAVED_LOCATION_TEXT_LIMITS,
  describeSavedLocationDefect,
  findSavedLocationLimitViolation,
  formatLimitViolation,
  isSavedLocationEntry,
  readStoredMetadata,
  type LimitViolation,
  isAddressableAlias,
  storedAliasesText
} from '../utils/savedLocationShape.js';
import { isRemoteCaller } from '../utils/callerAudience.js';
import { formatNamedDate, formatNamedDateTime } from '../utils/timezone.js';
import { isCalendarDate } from '../utils/noaaForecastPeriod.js';
import { resolveUnitPreferences } from '../utils/unitPreferences.js';
import {
  UNSAFE_TEXT_CHARS,
  UNSAFE_TEXT_CHAR_CLASS,
  fenceRawText,
  singleLineText
} from '../utils/upstreamText.js';
import { namesOnlyTools, toolText } from '../utils/toolMention.js';

interface SaveLocationArgs {
  alias?: string;
  location_query?: string;
  latitude?: number;
  longitude?: number;
  /** An empty or whitespace-only name is treated as not supplied — it keeps the current name. */
  name?: string;
  description?: string;
  alternateNames?: string[];
  notes?: string;
  activities?: string[];
}

interface GetLocationArgs {
  alias?: string;
}

interface RemoveLocationArgs {
  alias?: string;
}

/**
 * What a remote caller is told in place of "repair it in <the store path>": the
 * file is on a machine they cannot reach.
 */
const REMOTE_REPAIR_REMEDY = "ask the server's operator to repair the saved-locations file";
const REMOTE_REPAIR_SENTENCE = "Ask the server's operator to repair the saved-locations file.";

/** What a stored name that no call matches means, for a whole entry and a damaged one alike. */
const UNMATCHED_NAME = 'No call matches this name itself, because it has a capital letter or a space at an end. ' +
  'Weather tools look through the alternate names too.';

/**
 * The `*Storage location: <path>*` footer. The machine's owner reads where the
 * file is. A remote caller (the HTTP entry) reads nothing: the path is a fact
 * about a server they do not run.
 */
function storageLocationFooter(locationStore: LocationStore): string {
  return isRemoteCaller() ? '' : `*Storage location: ${locationStore.getStorePath()}*\n`;
}

/**
 * Escape user input for safe embedding in Markdown
 */
function escapeMarkdown(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/`/g, '\\`')
    .replace(/~/g, '\\~')
    .replace(/#/g, '\\#')
    .replace(/!/g, '\\!')
    .replace(/\n/g, ' ')
    .replace(/\r/g, '');
}

/**
 * One character of the shared control/bidi class. Non-global, so `.test` keeps no
 * `lastIndex` between calls (the exported `UNSAFE_TEXT_CHARS` is `/g`, for `.replace` only).
 */
const UNSAFE_TEXT_CHAR = new RegExp(`[${UNSAFE_TEXT_CHAR_CLASS}]`);

/**
 * A plain alias has no backtick, `"` or `\`, and no control, zero-width or bidi character.
 * Every alias the fixtures and examples use is plain, and a plain alias renders exactly as it
 * always has. A saved key can be anything a hand-edited file holds, so the renders below test it.
 */
function isPlainAlias(alias: string): boolean {
  return !/[`"\\]/.test(alias) && !UNSAFE_TEXT_CHAR.test(alias);
}

/**
 * The alias as the JSON string literal a caller passes back (`JSON.parse` of it is the alias).
 * `JSON.stringify` escapes `"`, `\` and C0 controls but leaves C1, zero-width and bidi
 * characters raw, so each of those is written as a lowercase `\uXXXX` escape too: the literal
 * is visible and copyable. For a plain alias it is `"${alias}"` exactly.
 */
function aliasLiteral(alias: string): string {
  return JSON.stringify(alias).replace(
    UNSAFE_TEXT_CHARS,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * The alias in a heading or label. A plain alias keeps today's code span byte for byte
 * (`escapeMarkdown` inside it included, G116). Any other alias renders outside a code span, as
 * one line with its controls removed and its Markdown escaped, so a backtick or `*` in it
 * cannot open a span or emphasis and a newline cannot start a block (G203).
 */
function aliasHeadingText(alias: string): string {
  if (isPlainAlias(alias)) {
    return `\`${escapeMarkdown(alias)}\``;
  }
  const text = singleLineText(alias);
  return text === undefined ? '(alias with no printable characters)' : escapeMarkdown(text);
}

/** The stored fields a save carries forward when the call does not supply them, in render order. */
const CARRIED_FIELD_ORDER = [
  'timezone',
  'country_code',
  'admin1',
  'admin2',
  'description',
  'notes',
  'alternateNames',
  'activities'
] as const;

/** The remedy when a save must replace the stored location details, not reuse them. */
const REPLACE_REMEDY = 'Provide location_query, or latitude + longitude + name, to replace it.';

/**
 * The refusal for a stored field this call would carry forward although it is over its
 * limit. Oversize is not malformed, so the field is never dropped: the caller decides.
 * The remedy depends on whether a parameter exists that can shorten the field.
 */
function describeStoredOversize(v: LimitViolation): string {
  const size =
    v.kind === 'length'
      ? `is ${v.actual} characters, over the ${v.limit}-character limit`
      : v.kind === 'entries'
        ? `has ${v.actual} entries, over the ${v.limit}-entry limit`
        : `has an entry of ${v.actual} characters, over the ${v.limit}-character limit`;
  const remedy =
    v.field === 'name'
      ? 'Pass a shorter name with the name parameter.'
      : v.kind !== 'length' || v.field === 'description' || v.field === 'notes'
        ? 'Shorten it or clear it in this call.'
        : REPLACE_REMEDY;
  return `Stored ${v.field} ${size}. ${remedy}`;
}

/**
 * Save a location for future use
 */
export async function handleSaveLocation(
  args: unknown,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const saveArgs = args as SaveLocationArgs;

  // Validate alias
  if (!saveArgs.alias || typeof saveArgs.alias !== 'string') {
    throw new Error('alias parameter is required and must be a string');
  }

  const alias = saveArgs.alias.toLowerCase().trim();
  if (alias.length === 0) {
    throw new Error('alias cannot be empty');
  }

  if (alias.length > 50) {
    throw new Error('alias must be 50 characters or less');
  }

  if (UNSAFE_TEXT_CHAR.test(alias)) {
    throw new Error('alias must not contain control, zero-width or bidirectional characters');
  }

  // Validate activities if provided
  let activities: string[] | undefined;
  let activitiesProvided = false;
  if (saveArgs.activities !== undefined) {
    activitiesProvided = true;
    if (!Array.isArray(saveArgs.activities)) {
      throw new Error('activities must be an array of strings');
    }

    // Validate each activity
    const validatedActivities: string[] = [];
    for (const activity of saveArgs.activities) {
      if (typeof activity !== 'string') {
        throw new Error('Each activity must be a string');
      }
      // Lowercase before measuring: some characters expand under toLowerCase()
      // ("İ" → 2 code units), and the store measures the stored, lowercased value.
      const normalized = activity.trim().toLowerCase();
      if (normalized.length === 0) {
        continue; // Skip empty strings
      }
      if (normalized.length > 50) {
        throw new Error('Each activity must be 50 characters or less');
      }
      validatedActivities.push(normalized);
    }

    if (validatedActivities.length > SAVED_LOCATION_LIST_LIMITS.activities.entries) {
      throw new Error(formatLimitViolation({
        field: 'activities',
        kind: 'entries',
        limit: SAVED_LOCATION_LIST_LIMITS.activities.entries,
        actual: validatedActivities.length
      }));
    }

    // Only set activities if there are valid ones
    if (validatedActivities.length > 0) {
      activities = validatedActivities;
    }
    // If empty array provided, activities stays undefined but activitiesProvided is true
  }

  // Validate description if provided
  let description: string | undefined;
  let descriptionProvided = false;
  if (saveArgs.description !== undefined) {
    descriptionProvided = true;
    if (typeof saveArgs.description !== 'string') {
      throw new Error('description must be a string');
    }
    const trimmed = saveArgs.description.trim();
    if (trimmed.length > SAVED_LOCATION_TEXT_LIMITS.description) {
      throw new Error(formatLimitViolation({
        field: 'description',
        kind: 'length',
        limit: SAVED_LOCATION_TEXT_LIMITS.description,
        actual: trimmed.length
      }));
    }
    // If empty string provided, description stays undefined but descriptionProvided is true
    description = trimmed.length > 0 ? trimmed : undefined;
  }

  // Validate alternateNames if provided
  let alternateNames: string[] | undefined;
  let alternateNamesProvided = false;
  if (saveArgs.alternateNames !== undefined) {
    alternateNamesProvided = true;
    if (!Array.isArray(saveArgs.alternateNames)) {
      throw new Error('alternateNames must be an array of strings');
    }

    const validatedAlternateNames: string[] = [];
    for (const altName of saveArgs.alternateNames) {
      if (typeof altName !== 'string') {
        throw new Error('Each alternate name must be a string');
      }
      const trimmed = altName.trim();
      if (trimmed.length === 0) {
        continue; // Skip empty strings
      }
      if (trimmed.length > SAVED_LOCATION_LIST_LIMITS.alternateNames.length) {
        throw new Error(
          `Each alternate name must be ${SAVED_LOCATION_LIST_LIMITS.alternateNames.length} characters or less`
        );
      }
      validatedAlternateNames.push(trimmed);
    }

    if (validatedAlternateNames.length > SAVED_LOCATION_LIST_LIMITS.alternateNames.entries) {
      throw new Error(formatLimitViolation({
        field: 'alternateNames',
        kind: 'entries',
        limit: SAVED_LOCATION_LIST_LIMITS.alternateNames.entries,
        actual: validatedAlternateNames.length
      }));
    }

    // If empty array provided (or all entries were empty), alternateNames stays
    // undefined but alternateNamesProvided is true
    alternateNames = validatedAlternateNames.length > 0 ? validatedAlternateNames : undefined;
  }

  // Validate notes if provided
  let notes: string | undefined;
  let notesProvided = false;
  if (saveArgs.notes !== undefined) {
    notesProvided = true;
    if (typeof saveArgs.notes !== 'string') {
      throw new Error('notes must be a string');
    }
    const trimmed = saveArgs.notes.trim();
    if (trimmed.length > SAVED_LOCATION_TEXT_LIMITS.notes) {
      throw new Error(formatLimitViolation({
        field: 'notes',
        kind: 'length',
        limit: SAVED_LOCATION_TEXT_LIMITS.notes,
        actual: trimmed.length
      }));
    }
    // If empty string provided, notes stays undefined but notesProvided is true
    notes = trimmed.length > 0 ? trimmed : undefined;
  }

  // Validate name if provided. Unlike the fields above, an empty name does not
  // clear anything: it is treated as not supplied, and the branch below decides
  // what "no name" means (keep the stored one, use the geocoded one, or refuse).
  if (saveArgs.name !== undefined && typeof saveArgs.name !== 'string') {
    throw new Error('name must be a string');
  }
  const providedName = saveArgs.name?.trim() || undefined;
  if (providedName !== undefined && providedName.length > SAVED_LOCATION_TEXT_LIMITS.name) {
    throw new Error(formatLimitViolation({
      field: 'name',
      kind: 'length',
      limit: SAVED_LOCATION_TEXT_LIMITS.name,
      actual: providedName.length
    }));
  }

  // A present but unusable location detail is refused here, before any store read
  // or lookup. It must never read as "no location details": the call would then
  // become a change of details only, and report success at the old place.
  // Coordinates follow the rule of the weather tools, also beside a query.
  const coordinates = assertCoordinateInput(saveArgs);
  const queryInput: unknown = saveArgs.location_query;
  if (queryInput !== undefined && queryInput !== null && typeof queryInput !== 'string') {
    throw new Error('location_query must be a string');
  }

  // Check for partial update mode (updating existing location without re-specifying coordinates).
  // The file is hand-editable, so the stored value is read as `unknown`. Only a stored
  // object can be a partial update's base. A stored value that is not an object is absent
  // for a write: location details replace it, and a metadata-only save over it is refused
  // by name, because there is no location to keep.
  const hasLocationDetails = Boolean(queryInput) || coordinates !== undefined;
  const existing: unknown = locationStore.get(alias);
  const existingIsEntry = isSavedLocationEntry(existing);
  const isPartialUpdate = existingIsEntry && !hasLocationDetails;

  if (existing !== undefined && !existingIsEntry && !hasLocationDetails) {
    throw new Error(
      `Saved location "${alias}" cannot be read: the entry is not an object. ${REPLACE_REMEDY}`
    );
  }

  // The stored fields this call carries forward, and the names of those it could not
  // because they are malformed on disk (reported in the response, never written).
  const carried: Record<string, unknown> = {};
  const notKept = new Set<string>();

  let latitude: number;
  let longitude: number;
  let name: string;
  let timezone: string | undefined;
  let country_code: string | undefined;
  let admin1: string | undefined;
  let admin2: string | undefined;
  let otherPlacesText = '';

  if (isPartialUpdate) {
    // Partial update: preserve existing location data, only update specified fields.
    // The base needs a usable name and coordinates; the describer checks those three
    // first, so any other first defect means they are well-formed.
    const defect = describeSavedLocationDefect(existing);
    if (defect && (defect.field === 'name' || defect.field === 'latitude' || defect.field === 'longitude')) {
      throw new Error(
        `Saved location "${alias}" has an unusable stored ${defect.field}. ${REPLACE_REMEDY}`
      );
    }
    const base = existing as { name: string; latitude: number; longitude: number };
    latitude = base.latitude;
    longitude = base.longitude;
    name = providedName ?? base.name;
    if (providedName === undefined) {
      carried.name = base.name;
    }

    // A malformed stored geo field is not carried forward.
    const storedGeo = readStoredMetadata(existing);
    ({ timezone, country_code, admin1, admin2 } = storedGeo.fields);
    for (const field of ['timezone', 'country_code', 'admin1', 'admin2'] as const) {
      carried[field] = storedGeo.fields[field];
      if (storedGeo.dropped.includes(field)) {
        notKept.add(field);
      }
    }
  } else if (queryInput) {
    // Geocode the query with the same service and the same call as city_name
    // (locationResolver.ts), so one text resolves to one place on every tool.
    const query = queryInput.trim();
    if (query.length === 0) {
      throw new Error('location_query cannot be empty');
    }

    // geocode() returns a non-empty array or throws GeocodingNotFoundError /
    // GeocodingServiceUnavailableError. Both propagate unchanged: a save whose
    // query could not be resolved writes nothing. This branch awaits twice, here
    // and for the other places below (G100: the merge base is re-read after both).
    const results = await geocodingService.geocode(query, 1);
    const location = results[0];
    if (providedName === undefined && location.name.length > SAVED_LOCATION_TEXT_LIMITS.name) {
      throw new Error(
        `The geocoded name is ${location.name.length} characters, over the ` +
        `${SAVED_LOCATION_TEXT_LIMITS.name}-character limit. Pass a shorter name with the name parameter.`
      );
    }
    // Printed, never stored. A failure gives no text and does not stop the save.
    otherPlacesText = formatSavedOtherPlacesLine(await otherPlacesFor(query, location, geocodingService));
    latitude = location.latitude;
    longitude = location.longitude;
    name = providedName ?? location.name;
    timezone = location.timezone;
    country_code = location.country_code;
    admin1 = location.admin1;
    admin2 = location.admin2;
  } else if (coordinates !== undefined) {
    // Use provided coordinates
    ({ latitude, longitude } = coordinates);

    if (providedName === undefined) {
      throw new Error(
        'name parameter is required when providing coordinates directly'
      );
    }
    name = providedName;
  } else {
    throw new Error(
      'Either location_query OR (latitude + longitude + name) must be provided'
    );
  }

  // Re-read the merge base AFTER every await on this path, and use it for both
  // the omitted-metadata restoration below and the update/create verb.
  //
  // The pre-await read at the top of this function still decides isPartialUpdate
  // — and, on that branch only, the coordinates, timezone and admin fields —
  // because that branch never awaits. It must NOT supply metadata: a full re-save
  // by location_query awaits the geocoder above, and a second client on the same
  // machine can edit notes/activities during that network latency. Restoring from
  // the stale pre-await snapshot would silently overwrite that edit.
  //
  // There must be no await between this read and locationStore.set() below, so
  // the read-modify-write stays one synchronous run (G20) — that is the whole
  // reason this store needs no lockfile.
  const mergeRaw: unknown = locationStore.get(alias);
  const mergeIsEntry = isSavedLocationEntry(mergeRaw);

  // Preserve description/alternateNames/notes/activities when omitted on ANY
  // update to an existing alias (partial update OR full re-save with new
  // coordinates). Omitted (undefined) -> keep the stored value. Explicitly
  // cleared ("" / []) was already normalized to undefined above by the
  // *Provided validation blocks. A merge base of undefined means the alias was
  // removed mid-flight: the metadata is gone, not preserved, and the entry is
  // recreated from what this call supplied. A merge base that is not an object
  // has no metadata to keep. A stored field of the wrong type is not carried
  // forward: it is left out of the record and named in the response.
  const stored = readStoredMetadata(mergeRaw);
  if (mergeIsEntry) {
    const keep = (field: 'description' | 'alternateNames' | 'notes' | 'activities'): void => {
      carried[field] = stored.fields[field];
      if (stored.dropped.includes(field)) {
        notKept.add(field);
      }
    };
    if (!descriptionProvided) {
      description = stored.fields.description;
      keep('description');
    }
    if (!alternateNamesProvided) {
      alternateNames = stored.fields.alternateNames;
      keep('alternateNames');
    }
    if (!notesProvided) {
      notes = stored.fields.notes;
      keep('notes');
    }
    if (!activitiesProvided) {
      activities = stored.fields.activities;
      keep('activities');
    }
  }

  // A carried-forward field that is over its limit is refused here, by name, with its
  // current length. The store would refuse the record too, but with a message that
  // reads as if the caller had sent the field. There is no exemption for a field that
  // is unchanged: the caller shortens or clears it in the same call.
  const storedOversize = findSavedLocationLimitViolation(carried);
  if (storedOversize) {
    throw new Error(describeStoredOversize(storedOversize));
  }

  // Check if this is an update or new location — from the same late read, not a
  // third trip to the store. Replacing a stored value that is not an object is a
  // save, not an update: nothing of it survives.
  const isUpdate = mergeRaw !== undefined && mergeIsEntry;
  const replacedUnreadable = mergeRaw !== undefined && !mergeIsEntry;

  // Save the location
  locationStore.set(alias, {
    name,
    latitude,
    longitude,
    timezone,
    country_code,
    admin1,
    admin2,
    description,
    alternateNames,
    notes,
    activities
  });

  // Determine what type of operation this was
  let operationType = 'Saved';
  if (isPartialUpdate) {
    operationType = 'Updated';
  } else if (isUpdate) {
    operationType = 'Updated';
  }

  let output = `# ${operationType} Location\n\n`;
  output += `**Alias:** ${aliasHeadingText(alias)}\n`;
  output += `**Name:** ${escapeMarkdown(name)}\n`;
  output += `**Coordinates:** ${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°\n`;

  if (otherPlacesText) {
    // A paragraph of its own (G233): it ends in an empty line already.
    output += `\n${otherPlacesText}`;
  }

  if (timezone) {
    output += `**Timezone:** ${timezone}\n`;
  }

  if (country_code) {
    output += `**Country:** ${country_code.toUpperCase()}\n`;
  }

  if (admin1) {
    output += `**Region:** ${escapeMarkdown(admin1)}\n`;
  }

  if (description) {
    output += `**Description:** ${escapeMarkdown(description)}\n`;
  }

  if (alternateNames && alternateNames.length > 0) {
    output += `**Alternate Names:** ${alternateNames.map(escapeMarkdown).join(', ')}\n`;
  }

  if (notes) {
    output += `**Notes:** ${escapeMarkdown(notes)}\n`;
  }

  if (activities && activities.length > 0) {
    output += `**Activities:** ${activities.map(a => escapeMarkdown(a)).join(', ')}\n`;
  }

  if (queryInput && coordinates !== undefined) {
    output += '⚠️ The latitude and longitude in this call were not used: `location_query` was looked up, and the place found is saved. ' +
      'To save exact coordinates, leave `location_query` out and give a `name`.\n';
  }

  if (replacedUnreadable) {
    output += `⚠️ Replaced a saved entry that could not be read.\n`;
  }

  const notKeptFields = CARRIED_FIELD_ORDER.filter((field) => notKept.has(field));
  if (notKeptFields.length > 0) {
    output += `⚠️ Not kept from the stored entry because it was malformed: ` +
      `${notKeptFields.map((field) => `\`${field}\``).join(', ')}.\n`;
  }

  output += `\n`;
  output += `---\n\n`;
  const literal = aliasLiteral(alias);
  // Filtered by the tool alone: an alias is the user's text and can read like a tool name.
  const exampleCalls = ['get_forecast', 'get_current_conditions', 'get_alerts']
    .filter(namesOnlyTools)
    .map((tool) => `${tool}(location_name=${literal})`);
  const usable = 'This location is now saved and can be used with any weather tool';
  output += exampleCalls.length > 0 ? `${usable}:\n\n` : `${usable}.\n\n`;
  if (exampleCalls.length === 0) {
    // No example to list, so no "all other" tools either.
  } else if (isPlainAlias(alias)) {
    for (const call of exampleCalls) {
      output += `- \`${call}\`\n`;
    }
    output += `- And all other weather tools\n\n`;
  } else {
    // A backtick in the alias would close an inline span, so a non-plain alias's calls go in a
    // fence sized to their content.
    output += `${fenceRawText(exampleCalls.join('\n'))}\n\n`;
    output += `- And all other weather tools\n\n`;
  }

  if (activities && activities.length > 0) {
    output += `The activities you've tagged will help the AI provide relevant weather information.\n\n`;
  }

  output += storageLocationFooter(locationStore);

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}

/**
 * A stored date as text. The file can be edited by hand, and `Date` makes a false date of much that is
 * none: 1970 of `null`, 2000 of `"0"`, 2 March of 30 February. So only an ISO date that the calendar has counts.
 */
function savedDateText(value: unknown, format: (date: Date) => string): string {
  const at = isCalendarDate(value) ? new Date(value) : undefined;
  return at && !Number.isNaN(at.getTime()) ? format(at) : 'not known';
}

/**
 * List all saved locations
 */
export async function handleListSavedLocations(
  locationStore: LocationStore
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const locations = locationStore.getAll();
  const aliases = Object.keys(locations).sort();

  if (aliases.length === 0) {
    return {
      content: [
        {
          type: 'text',
          text: `# Saved Locations\n\n` +
            `No saved locations yet.\n\n` +
            toolText(
              `Use \`save_location\` to save your favorite locations:\n\n` +
              `\`\`\`\n` +
              `save_location(alias="home", location_query="Seattle, WA")\n` +
              `save_location(alias="cabin", location_query="Lake Tahoe, CA")\n` +
              `\`\`\`\n\n`
            ) +
            storageLocationFooter(locationStore)
        }
      ]
    };
  }

  let output = `# Saved Locations\n\n`;
  output += `**Total:** ${aliases.length} location${aliases.length > 1 ? 's' : ''}\n\n`;
  output += `---\n\n`;

  // A hand-edited entry the renderer cannot show is named, not rendered — so
  // one bad entry cannot take the whole listing down with it.
  const malformed = new Set<string>();

  for (const alias of aliases) {
    const location = locations[alias];
    output += `## ${aliasHeadingText(alias)}\n\n`;

    const defect = describeSavedLocationDefect(location);
    if (defect) {
      malformed.add(alias);
      const remedy = isRemoteCaller() ? `or ${REMOTE_REPAIR_REMEDY}.\n\n` : `or repair it in the file below.\n\n`;
      if (!isAddressableAlias(alias)) {
        // A call naming this key would reach a different record (or none), so none is offered.
        output += `⚠️ This entry cannot be shown: \`${defect.field}\` ${defect.problem}. ` +
          (['entry', 'latitude', 'longitude'].includes(defect.field)
            ? `Its name cannot be given in a tool call, so ` +
              (isRemoteCaller() ? `${REMOTE_REPAIR_REMEDY}.\n\n` : `repair or remove it in the file below.\n\n`)
            // The position can be good, and then a weather tool finds the place by an alternate name.
            : `${UNMATCHED_NAME} ` +
              (isRemoteCaller() ? `${REMOTE_REPAIR_SENTENCE}\n\n` : `Repair or remove it in the file below.\n\n`));
      } else if (!namesOnlyTools('remove_saved_location')) {
        output += `⚠️ This entry cannot be shown: \`${defect.field}\` ${defect.problem}. ` +
          (isRemoteCaller() ? `${REMOTE_REPAIR_SENTENCE}\n\n` : `Repair it in the file below.\n\n`);
      } else if (isPlainAlias(alias)) {
        output += `⚠️ This entry cannot be shown: \`${defect.field}\` ${defect.problem}. ` +
          `Remove it with \`remove_saved_location(alias="${alias.replace(/[`\r\n]/g, '')}")\` ` +
          remedy;
      } else {
        // The call names this exact key as a JSON literal, in a fence a backtick cannot close.
        output += `⚠️ This entry cannot be shown: \`${defect.field}\` ${defect.problem}. ` +
          `Remove it with the call below ` + remedy +
          `${fenceRawText(`remove_saved_location(alias=${aliasLiteral(alias)})`)}\n\n`;
      }
      continue;
    }

    if (!isAddressableAlias(alias)) {
      output += `⚠️ ${UNMATCHED_NAME} ` +
        (isRemoteCaller()
          ? `Save the place again under a new name in small letters, or ${REMOTE_REPAIR_REMEDY}.\n\n`
          : `Save the place again under a new name in small letters, or change the name in the file below.\n\n`);
    }

    output += `**Name:** ${escapeMarkdown(location.name)}\n`;
    output += `**Coordinates:** ${location.latitude.toFixed(4)}°, ${location.longitude.toFixed(4)}°\n`;

    if (location.description) {
      output += `**Description:** ${escapeMarkdown(location.description)}\n`;
    }

    if (location.alternateNames && location.alternateNames.length > 0) {
      output += `**Alternate Names:** ${location.alternateNames.map(escapeMarkdown).join(', ')}\n`;
    }

    if (location.timezone) {
      output += `**Timezone:** ${location.timezone}\n`;
    }

    if (location.country_code) {
      output += `**Country:** ${location.country_code.toUpperCase()}\n`;
    }

    if (location.admin1) {
      output += `**Region:** ${escapeMarkdown(location.admin1)}\n`;
    }

    if (location.notes) {
      output += `**Notes:** ${escapeMarkdown(location.notes)}\n`;
    }

    if (location.activities && location.activities.length > 0) {
      output += `**Activities:** ${location.activities.map(a => escapeMarkdown(a)).join(', ')}\n`;
    }

    output += `**Saved:** ${savedDateText(location.saved_at, formatNamedDate)}\n`;

    if (location.saved_at !== location.updated_at) {
      output += `**Updated:** ${savedDateText(location.updated_at, formatNamedDate)}\n`;
    }

    output += `\n`;
  }

  // Examples name only keys a call can reach (isAddressableAlias).
  const healthy = aliases.filter(a => !malformed.has(a) && isAddressableAlias(a));
  output += `---\n\n`;
  if (healthy.length > 0 && namesOnlyTools('get_forecast')) {
    output += `**Usage Examples:**\n\n`;
    const calls = healthy.slice(0, 3).map((alias) => `get_forecast(location_name=${aliasLiteral(alias)})`);
    output += `${fenceRawText(calls.join('\n'))}\n\n`;
  }
  output += storageLocationFooter(locationStore);

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}

/**
 * Get details for a specific saved location
 */
export async function handleGetSavedLocation(
  args: unknown,
  locationStore: LocationStore
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const getArgs = args as GetLocationArgs;

  if (!getArgs.alias || typeof getArgs.alias !== 'string') {
    throw new Error('alias parameter is required and must be a string');
  }

  const alias = getArgs.alias.toLowerCase().trim();
  // Absent means no own key. A present value that is not an object (a hand-edited
  // `null`, `0`, `""`, `false`) reaches the describer below and is named, not hidden.
  const location = locationStore.get(alias);

  if (location === undefined) {
    const available = Object.keys(locationStore.getAll());
    // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
    throw new CallerInputError(
      `Location "${quoteCallerValue(alias)}" not found.\n\n` +
      (available.length > 0
        ? storedAliasesText(available, quoteCallerValue)
        : `No saved locations yet.${toolText(' Use save_location to create one.')}`) +
      toolText('\n\nUse list_saved_locations to see all saved locations.')
    );
  }

  const defect = describeSavedLocationDefect(location);
  if (defect) {
    // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
    throw new Error(
      `Saved location "${quoteCallerValue(alias)}" cannot be shown: ${defect.field} ${defect.problem}.\n\n` +
      (isRemoteCaller()
        ? toolText(`Remove it with remove_saved_location, or ${REMOTE_REPAIR_REMEDY}.`, REMOTE_REPAIR_SENTENCE)
        : `${toolText('Remove it with remove_saved_location or repair', 'Repair')} it in ${locationStore.getStorePath()}.`)
    );
  }

  let output = `# Saved Location: ${aliasHeadingText(alias)}\n\n`;
  output += `**Name:** ${escapeMarkdown(location.name)}\n`;
  output += `**Coordinates:** ${location.latitude.toFixed(4)}°, ${location.longitude.toFixed(4)}°\n`;

  if (location.description) {
    output += `**Description:** ${escapeMarkdown(location.description)}\n`;
  }

  if (location.alternateNames && location.alternateNames.length > 0) {
    output += `**Alternate Names:** ${location.alternateNames.map(escapeMarkdown).join(', ')}\n`;
  }

  if (location.timezone) {
    output += `**Timezone:** ${location.timezone}\n`;
  }

  if (location.country_code) {
    output += `**Country:** ${location.country_code.toUpperCase()}\n`;
  }

  if (location.admin1) {
    output += `**Region:** ${escapeMarkdown(location.admin1)}\n`;
  }

  if (location.admin2) {
    output += `**County:** ${escapeMarkdown(location.admin2)}\n`;
  }

  if (location.notes) {
    output += `**Notes:** ${escapeMarkdown(location.notes)}\n`;
  }

  if (location.activities && location.activities.length > 0) {
    output += `**Activities:** ${location.activities.map(a => escapeMarkdown(a)).join(', ')}\n`;
  }

  // The tool has no unit parameters, so the server's own clock format applies.
  const { timeFormat } = resolveUnitPreferences(undefined);
  output += `**Saved:** ${savedDateText(location.saved_at, date => formatNamedDateTime(date, timeFormat))}\n`;

  if (location.saved_at !== location.updated_at) {
    output += `**Last Updated:** ${savedDateText(location.updated_at, date => formatNamedDateTime(date, timeFormat))}\n`;
  }

  const literal = aliasLiteral(alias);
  const calls = ['get_forecast', 'get_current_conditions', 'get_alerts', 'get_air_quality']
    .filter(namesOnlyTools)
    .map((tool) => `${tool}(location_name=${literal})`);
  if (calls.length > 0) {
    output += `\n---\n\n`;
    output += `**Usage Examples:**\n\n`;
    output += `${fenceRawText(calls.join('\n'))}\n`;
  }

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}

/**
 * Remove a saved location
 */
export async function handleRemoveSavedLocation(
  args: unknown,
  locationStore: LocationStore
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const removeArgs = args as RemoveLocationArgs;

  if (!removeArgs.alias || typeof removeArgs.alias !== 'string') {
    throw new Error('alias parameter is required and must be a string');
  }

  const alias = removeArgs.alias.toLowerCase().trim();
  // No read of the file after the write: it could fail, and the error would deny the remove.
  const remaining = locationStore.removeAndCount(alias);

  // 0 is a success: the last location was removed.
  if (remaining === undefined) {
    const available = Object.keys(locationStore.getAll());
    // Stored keys are hand-editable: quoteCallerValue shows an unsafe character as a visible escape.
    throw new CallerInputError(
      `Location "${quoteCallerValue(alias)}" not found.\n\n` +
      (available.length > 0
        ? storedAliasesText(available, quoteCallerValue)
        : 'No saved locations.')
    );
  }

  let output = `# Location Removed\n\n`;
  output += `Successfully removed location: ${aliasHeadingText(alias)}\n\n`;
  output += `**Remaining locations:** ${remaining}\n\n`;

  if (remaining > 0) {
    output += toolText(`Use \`list_saved_locations\` to see remaining locations.\n`);
  } else {
    output += `No saved locations remaining.\n\n`;
    output += toolText(`Use \`save_location\` to save new locations.`);
  }

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}
