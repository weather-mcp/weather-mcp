/**
 * Hand-maintained declarations for tools/mcpb/manifest.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface SettingRow {
  readonly key: string;
  readonly variable: string;
  readonly title: string;
  readonly description: string;
  readonly default: string;
  readonly sensitive: boolean;
}

export interface PackageFacts {
  version: string;
  description: string;
  author: string;
  license: string;
  keywords: string[];
  homepage: string;
  bugs: { url: string };
  repository: { url: string };
  engines: { node: string };
}

export interface ServerFacts {
  version: string;
  description: string;
}

export interface UserConfigField {
  type: 'string';
  title: string;
  description: string;
  required: boolean;
  default: string;
  sensitive: boolean;
}

export interface BundleManifest {
  manifest_version: string;
  name: string;
  display_name: string;
  version: string;
  description: string;
  long_description: string;
  author: { name: string };
  license: string;
  keywords: string[];
  homepage: string;
  documentation: string;
  support: string;
  repository: { type: string; url: string };
  privacy_policies: string[];
  server: {
    type: string;
    entry_point: string;
    mcp_config: { command: string; args: string[]; env: Record<string, string> };
  };
  tools_generated: boolean;
  prompts_generated: boolean;
  compatibility: { runtimes: { node: string } };
  user_config: Record<string, UserConfigField>;
}

export const SETTINGS: readonly SettingRow[];

export function buildManifest(input: {
  pkg: PackageFacts;
  server: ServerFacts;
  settings?: readonly SettingRow[];
}): BundleManifest;
