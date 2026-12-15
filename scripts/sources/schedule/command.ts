import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import type { SourceProductId } from '../../../src/sources/schema.js';
import { registryEnvironment } from '../history/command.js';
import type { CommandResult } from '../history/command.js';
import type { ProductAliases } from '../history/schema.js';
import { StoreError, readStore } from '../history/store.js';
import { selectProducts } from '../probe/run.js';
import { ARTIFACT_NAME, RequestFailed, WORKFLOW_FILE, findBase } from './base.js';
import type { Get } from './base.js';
import { dueProducts, missedWindows, renderMissed } from './due.js';

/**
 * The arguments of `sources:schedule` and each command, from its arguments to `{ stdout, stderr, exitCode }`.
 * Exit 1: no safe base. Exit 2: the arguments or the runner variables. Exit 3: the store.
 */

export const SCHEDULE_USAGE = [
  'Usage: npm run --silent sources:schedule -- <command>',
  '  base [--base-run ID] [--start-fresh]',
  '  due --store FILE [--products LIST]',
  '  missed --store FILE',
].join('\n');

/** For the answer and its body together. */
export const REQUEST_TIMEOUT_MS = 30_000;

export const RERUN_REFUSAL = 'Recovery requires a new dispatch. Check the latest history before repeating it.';

export type ScheduleCommand =
  | { readonly command: 'base'; readonly baseRun: number | null; readonly startFresh: boolean }
  | { readonly command: 'due'; readonly store: string; readonly products: readonly string[] | null }
  | { readonly command: 'missed'; readonly store: string };

interface Shape {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

// Arrays, not an object keyed by the caller's word.
const SHAPES: readonly (readonly [string, Shape])[] = [
  ['base', { required: [], optional: ['--base-run', '--start-fresh'] }],
  ['due', { required: ['--store'], optional: ['--products'] }],
  ['missed', { required: ['--store'], optional: [] }],
];

/** Pairs of flag and value, each flag once. `--start-fresh` takes no value. */
export function parseScheduleArguments(argv: readonly string[]): ScheduleCommand | { readonly error: string } {
  const bad = { error: SCHEDULE_USAGE };
  const name = argv[0];
  const shape = SHAPES.find(([known]) => known === name)?.[1];
  if (shape === undefined) return bad;
  const values = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i] ?? '';
    if (!shape.required.includes(flag) && !shape.optional.includes(flag)) return bad;
    if (values.has(flag)) return bad;
    if (flag === '--start-fresh') {
      values.set(flag, '');
      continue;
    }
    i += 1;
    const value = argv[i];
    if (value === undefined || value === '' || value.startsWith('-')) return bad;
    values.set(flag, value);
  }
  if (!shape.required.every(flag => values.has(flag))) return bad;
  const store = values.get('--store') ?? '';
  switch (name) {
    case 'base': {
      const raw = values.get('--base-run');
      if (raw === undefined) return { command: 'base', baseRun: null, startFresh: values.has('--start-fresh') };
      const baseRun = Number(raw);
      if (!/^[1-9][0-9]{0,19}$/.test(raw) || !Number.isSafeInteger(baseRun)) return bad;
      return { command: 'base', baseRun, startFresh: values.has('--start-fresh') };
    }
    case 'due': {
      const list = values.get('--products');
      if (list === undefined) return { command: 'due', store, products: null };
      const products = list.split(/[\s,]+/).filter(one => one !== '');
      return products.length === 0 ? bad : { command: 'due', store, products };
    }
    default:
      return { command: 'missed', store };
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ScheduleDeps {
  readonly nowMs: number;
  /** The runner's variables; only `base` reads them. */
  readonly variables: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchLike;
  readonly timeoutMs?: number;
  readonly aliases?: ProductAliases;
}

interface Access {
  readonly apiUrl: string;
  readonly repository: string;
  readonly authorization: string;
  readonly attempt: number;
}

const MISSING_VARIABLES =
  'The base command needs GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_RUN_ATTEMPT and WEATHER_GH_AUTH, ' +
  'each in a valid form.';

/** The runner's variables, checked. No value is ever echoed. */
function readAccess(variables: ScheduleDeps['variables']): Access | null {
  const repository = variables.GITHUB_REPOSITORY ?? '';
  const apiUrl = (variables.GITHUB_API_URL ?? '').replace(/\/+$/, '');
  const authorization = variables.WEATHER_GH_AUTH ?? '';
  const attemptText = variables.GITHUB_RUN_ATTEMPT ?? '';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return null;
  if (!/^[\x21-\x7e]+$/.test(authorization)) return null;
  if (!/^[1-9][0-9]{0,5}$/.test(attemptText)) return null;
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    return null;
  }
  // No userinfo, query or fragment.
  const plain = !apiUrl.includes('@') && url.search === '' && url.hash === '';
  if (!plain || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
  return { apiUrl, repository, authorization, attempt: Number(attemptText) };
}

/**
 * A GET that answers parsed JSON or throws `RequestFailed`. One deadline races the request and its body, so a
 * peer that never answers, or a `fetch` that ignores its signal, still ends. No body or header reaches an error.
 */
export function githubGet(
  access: Pick<Access, 'apiUrl' | 'authorization'>,
  fetchFn: FetchLike,
  timeoutMs: number
): Get {
  return async path => {
    const controller = new AbortController();
    const request = async (): Promise<unknown> => {
      let response: Response;
      try {
        response = await fetchFn(`${access.apiUrl}${path}`, {
          method: 'GET',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${access.authorization}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'weather-mcp-source-schedule',
          },
        });
      } catch {
        throw new RequestFailed(null);
      }
      if (!response.ok) {
        // Read no part of the body.
        response.body?.cancel().catch(() => undefined);
        throw new RequestFailed(response.status);
      }
      try {
        return JSON.parse(await response.text()) as unknown;
      } catch {
        throw new RequestFailed(null);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new RequestFailed(null));
      }, timeoutMs);
    });
    try {
      return await Promise.race([request(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

const done = (stdout: string): CommandResult => ({ stdout, stderr: '', exitCode: 0 });
const fail = (message: string, exitCode: number): CommandResult => ({ stdout: '', stderr: `${message}\n`, exitCode });

async function base(args: Extract<ScheduleCommand, { command: 'base' }>, deps: ScheduleDeps): Promise<CommandResult> {
  const access = readAccess(deps.variables);
  if (access === null) return fail(MISSING_VARIABLES, 2);
  // A re-run of a recovery would upload an old or empty history as the newest one.
  if (access.attempt > 1 && (args.startFresh || args.baseRun !== null)) return fail(RERUN_REFUSAL, 1);
  const outcome = await findBase({
    get: githubGet(access, deps.fetch, deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    repository: access.repository,
    workflowFile: WORKFLOW_FILE,
    artifactName: ARTIFACT_NAME,
    baseRun: args.baseRun,
    startFresh: args.startFresh,
  });
  switch (outcome.kind) {
    case 'found':
      return done(`base=found\nartifact-id=${outcome.artifactId}\nrun-id=${outcome.runId}\n`);
    case 'refused':
      return fail(outcome.message, 1);
    default:
      return done(`base=${outcome.kind}\n`);
  }
}

function due(
  args: Extract<ScheduleCommand, { command: 'due' }>,
  deps: ScheduleDeps,
  aliases: ProductAliases
): CommandResult {
  const selected = selectProducts(args.products ?? [], SOURCE_REGISTRY);
  if ('error' in selected) return fail(selected.error, 2);
  const ids: SourceProductId[] = selected.products.map(product => product.id);
  const state = readStore(args.store, aliases);
  // A named product is due whatever its age.
  const shown = args.products === null ? dueProducts(state, ids, deps.nowMs) : ids;
  return done(shown.map(id => `${id}\n`).join(''));
}

function missed(
  args: Extract<ScheduleCommand, { command: 'missed' }>,
  deps: ScheduleDeps,
  aliases: ProductAliases
): CommandResult {
  const selected = selectProducts([], SOURCE_REGISTRY);
  if ('error' in selected) return fail(selected.error, 2);
  const state = readStore(args.store, aliases);
  const ids = selected.products.map(product => product.id);
  return done(renderMissed(missedWindows(state, ids, deps.nowMs), deps.nowMs));
}

export async function runSchedule(argv: readonly string[], deps: ScheduleDeps): Promise<CommandResult> {
  const args = parseScheduleArguments(argv);
  if ('error' in args) return fail(args.error, 2);
  if (args.command === 'base') return base(args, deps);
  const aliases = deps.aliases ?? registryEnvironment(deps.nowMs).aliases;
  try {
    return args.command === 'due' ? due(args, deps, aliases) : missed(args, deps, aliases);
  } catch (error) {
    if (error instanceof StoreError) return fail(error.message, 3);
    throw error;
  }
}
