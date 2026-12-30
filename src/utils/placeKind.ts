/**
 * The kind of place of a Nominatim result, in OpenStreetMap's own word (`City`, `Country`, `River`). Pure.
 *
 * `type` is the value of the main OSM tag. For the outline of a country, a state, a county and a city it
 * is `administrative` alike, so it says nothing about the level; `addresstype` does. Where neither word
 * is usable there is no kind, never a guessed one.
 */

/** Tag values that do not name a kind of place by themselves. */
const VAGUE_TYPES: ReadonlySet<string> = new Set(['administrative', 'yes', 'unclassified', 'residential']);

/** One plain tag word, `_` for a space; anything else is not printed. */
const WORD = /^[a-z][a-z_]{1,39}$/;

function tagWord(value: unknown): string | undefined {
  return typeof value === 'string' && WORD.test(value) ? value : undefined;
}

export function placeKind(item: { class?: unknown; type?: unknown; addresstype?: unknown }): string | undefined {
  const type = tagWord(item.type);
  const level = tagWord(item.addresstype);
  if (type === 'administrative' && (level === undefined || VAGUE_TYPES.has(level))) return 'Administrative area';
  // The type of a road is its rank (`primary`, `service`), which names nothing alone.
  const word = type === undefined || VAGUE_TYPES.has(type) || item.class === 'highway' ? level : type;
  if (word === undefined || VAGUE_TYPES.has(word)) return undefined;
  const text = word.replaceAll('_', ' ');
  return text[0].toUpperCase() + text.slice(1);
}
