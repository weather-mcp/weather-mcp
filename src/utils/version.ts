/**
 * Version utility - Single source of truth for application version
 *
 * Reads version from package.json to ensure consistency across all services
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Read version from package.json once at module load time
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageJson = JSON.parse(
  readFileSync(join(__dirname, '../../package.json'), 'utf-8')
);

/**
 * Application version from package.json
 */
export const VERSION = packageJson.version as string;

/**
 * Get User-Agent string for HTTP requests
 * @returns User-Agent string in format "weather-mcp/VERSION"
 */
export function getUserAgent(): string {
  return `weather-mcp/${VERSION}`;
}

/**
 * Where a reader finds how to upgrade. The README heading `### Upgrading` is its target, and
 * `tests/unit/upgrade-advice.test.ts` fails if the heading or the commands below leave the README.
 */
export const UPGRADE_INSTRUCTIONS_URL = 'https://github.com/weather-mcp/weather-mcp#upgrading';

/** The command that runs the newest npm release, for an MCP config. */
export const NPX_LATEST_COMMAND = 'npx -y @dangahagan/weather-mcp@latest';

/** The command that fetches the newest container image. `docker run` never pulls a newer one by itself. */
export const DOCKER_PULL_COMMAND = 'docker pull ghcr.io/weather-mcp/weather-mcp:latest';
