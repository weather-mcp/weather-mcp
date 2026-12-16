/**
 * Picks the history that a scheduled run builds on: the newest history artifact that the scheduled
 * workflow uploaded on `main` of this repository. The requests go through a `get` that the caller
 * passes in, so the rules run offline.
 */

export const WORKFLOW_FILE = 'source-health.yml';
export const ARTIFACT_NAME = 'source-health-history';

export const PAGE_SIZE = 100;
// A run uploads only when a product was due. Nine products, each due after 5.5 hours, give at most about 3,500
// uploads in 90 days, and far fewer when they are checked together. 40 pages of 100 rows is 4,000 rows.
export const MAX_PAGES = 40;

/** Thrown by a caller's `get`. The status is the only detail that reaches a message. */
export class RequestFailed extends Error {
  constructor(readonly status: number | null) {
    super('A GitHub request failed.');
    this.name = 'RequestFailed';
  }
}

export type Get = (path: string) => Promise<unknown>;

export interface FindBaseOptions {
  readonly get: Get;
  /** `owner/name`. */
  readonly repository: string;
  readonly workflowFile: string;
  readonly artifactName: string;
  readonly baseRun: number | null;
  readonly startFresh: boolean;
}

export type BaseOutcome =
  | {
      readonly kind: 'found';
      readonly artifactId: number;
      readonly runId: number;
    }
  | { readonly kind: 'first' }
  | { readonly kind: 'fresh' }
  | { readonly kind: 'refused'; readonly message: string };

export interface ArtifactRow {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
  readonly createdMs: number;
  /** Null when the row has no workflow run. */
  readonly run: {
    readonly id: number;
    readonly repositoryId: number;
    readonly headRepositoryId: number | null;
    readonly headBranch: string | null;
  } | null;
}

const LOST =
  'Every earlier history has expired or was not kept. Dispatch the workflow with the start-fresh input to start a new one.';

class Refusal extends Error {}

const refuse = (message: string): never => {
  throw new Refusal(message);
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** An instant as GitHub writes it, with `Z`. */
const instantMs = (value: unknown): number | null => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
};

const BAD_LISTING = 'The list of history artifacts is not in the expected form.';

/** Reads one artifact row, and refuses the listing for a row in a bad form. */
export function readArtifactRow(value: unknown): ArtifactRow {
  if (!isPlainObject(value)) return refuse(BAD_LISTING);
  const { id, name, expired, created_at: created, workflow_run: run } = value;
  const createdMs = instantMs(created);
  if (!isId(id) || typeof name !== 'string' || typeof expired !== 'boolean' || createdMs === null) {
    return refuse(BAD_LISTING);
  }
  if (run === null || run === undefined) return { id, name, expired, createdMs, run: null };
  if (!isPlainObject(run) || !isId(run.id) || !isId(run.repository_id)) return refuse(BAD_LISTING);
  const headRepositoryId = isId(run.head_repository_id) ? run.head_repository_id : null;
  const headBranch = typeof run.head_branch === 'string' ? run.head_branch : null;
  return {
    id,
    name,
    expired,
    createdMs,
    run: {
      id: run.id,
      repositoryId: run.repository_id,
      headRepositoryId,
      headBranch,
    },
  };
}

/** The rows that this repository's `main` uploaded under the name, newest artifact first. */
export function trustedRows(rows: readonly ArtifactRow[], artifactName: string): ArtifactRow[] {
  return rows
    .filter(
      row =>
        row.name === artifactName &&
        row.run !== null &&
        row.run.headBranch === 'main' &&
        row.run.headRepositoryId === row.run.repositoryId
    )
    .sort((a, b) => b.createdMs - a.createdMs || b.id - a.id);
}

const failed = (what: string, error: unknown): never => {
  const status = error instanceof RequestFailed && isId(error.status) ? ` (HTTP ${error.status})` : '';
  return refuse(`${what}${status}.`);
};

async function ask(get: Get, path: string, what: string): Promise<unknown> {
  try {
    return await get(path);
  } catch (error) {
    return failed(what, error);
  }
}

/** Every row of the listing, or a refusal. Complete only when the distinct IDs reach every page's count. */
async function readListing(get: Get, repository: string, artifactName: string): Promise<ArtifactRow[]> {
  const rows = new Map<number, ArtifactRow>();
  let total = 0;
  for (let page = 1; ; page += 1) {
    if (page > MAX_PAGES) return refuse('The list of history artifacts has too many pages.');
    const query = `name=${encodeURIComponent(artifactName)}&per_page=${PAGE_SIZE}&page=${page}`;
    const body = await ask(
      get,
      `/repos/${repository}/actions/artifacts?${query}`,
      'Could not read the history artifacts'
    );
    if (!isPlainObject(body) || !Array.isArray(body.artifacts) || !isCount(body.total_count)) {
      return refuse(BAD_LISTING);
    }
    total = Math.max(total, body.total_count);
    for (const item of body.artifacts) {
      const row = readArtifactRow(item);
      if (!rows.has(row.id)) rows.set(row.id, row);
    }
    if (rows.size >= total) return [...rows.values()];
    if (body.artifacts.length < PAGE_SIZE) return refuse('The list of history artifacts ended short of its count.');
  }
}

/** The first row whose run belongs to the workflow file. One run lookup per row, in order. */
async function firstOfWorkflow(
  get: Get,
  repository: string,
  workflowFile: string,
  rows: readonly ArtifactRow[]
): Promise<{ row: ArtifactRow; runId: number } | null> {
  const path = `.github/workflows/${workflowFile}`;
  for (const row of rows) {
    if (row.run === null) continue;
    const runId = row.run.id;
    const run = await ask(get, `/repos/${repository}/actions/runs/${runId}`, 'Could not read a workflow run');
    if (!isPlainObject(run) || run.id !== runId || typeof run.path !== 'string') {
      return refuse('A workflow run is not in the expected form.');
    }
    if (run.path === path) return { row, runId };
  }
  return null;
}

async function hasSucceeded(get: Get, repository: string, workflowFile: string): Promise<boolean> {
  const body = await ask(
    get,
    `/repos/${repository}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?branch=main&status=success&per_page=1`,
    'Could not read the earlier runs of the workflow'
  );
  if (!isPlainObject(body) || !isCount(body.total_count) || !Array.isArray(body.workflow_runs)) {
    return refuse('The list of earlier runs is not in the expected form.');
  }
  if (body.total_count === 0 && body.workflow_runs.length > 0) {
    return refuse('The list of earlier runs is not in the expected form.');
  }
  return body.total_count > 0;
}

async function pick(options: FindBaseOptions): Promise<BaseOutcome> {
  const { get, repository, workflowFile, artifactName, baseRun, startFresh } = options;
  if (startFresh && baseRun !== null) return refuse('Use start-fresh or base-run, not both.');
  if (startFresh) return { kind: 'fresh' };
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return refuse('The repository name is not valid.');
  if (baseRun !== null && !isId(baseRun)) return refuse('The base run is not a run ID.');

  const trusted = trustedRows(await readListing(get, repository, artifactName), artifactName);

  if (baseRun !== null) {
    const ofRun = trusted.filter(row => row.run?.id === baseRun);
    const live = ofRun.filter(row => !row.expired);
    if (live.length === 0) {
      return refuse(
        ofRun.length === 0
          ? 'The base run has no history artifact on main.'
          : 'The history of the base run has expired.'
      );
    }
    const hit = await firstOfWorkflow(get, repository, workflowFile, live);
    if (hit === null) return refuse('The base run is not a run of the scheduled workflow.');
    return { kind: 'found', artifactId: hit.row.id, runId: hit.runId };
  }

  const hit = await firstOfWorkflow(
    get,
    repository,
    workflowFile,
    trusted.filter(row => !row.expired)
  );
  if (hit !== null) return { kind: 'found', artifactId: hit.row.id, runId: hit.runId };
  // An expired row may be this workflow's, so it is never "none ever".
  if (trusted.some(row => row.expired)) return refuse(LOST);
  // The first successful run always uploads, so a success with no artifact means the history is lost.
  if (await hasSucceeded(get, repository, workflowFile)) return refuse(LOST);
  return { kind: 'first' };
}

/** Never answers `first` for a failed or odd answer. */
export async function findBase(options: FindBaseOptions): Promise<BaseOutcome> {
  try {
    return await pick(options);
  } catch (error) {
    if (error instanceof Refusal) return { kind: 'refused', message: error.message };
    throw error;
  }
}
