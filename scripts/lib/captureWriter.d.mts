/**
 * Hand-maintained declarations for scripts/lib/captureWriter.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface CaptureCall {
  tool: string;
  args: Record<string, unknown>;
}

export function formatCall(tool: string, args: Record<string, unknown>): string;
export function renderCapture(call: CaptureCall, text: string): string;
export function splice(content: string, id: string, replacement: string, file: string): string;
export function spliceStamp(content: string, date: string, file: string): string;
