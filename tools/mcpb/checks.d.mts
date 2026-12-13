/**
 * Hand-maintained declarations for tools/mcpb/checks.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface StartConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export function contentProblems(extensionDir: string, options: { checkoutDir: string }): string[];

export function configProblems(config: StartConfig | undefined): string[];

export function launcherScript(config: StartConfig & { command: string }): string;
