/**
 * Hand-maintained declarations for scripts/lib/image-tags.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export const IMAGE: string;
export function imageTags(tag: string, allTags: readonly string[]): string[];
export function parseRemoteTags(text: string): string[];
