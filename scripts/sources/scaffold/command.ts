import { closeSync, constants, fstatSync, openSync, readSync } from 'fs';
import { isAbsolute, join, resolve, sep } from 'path';
import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../../src/sources/references.js';
import { generate } from './generate.js';
import { readCandidate } from './input.js';
import type { CandidateFinding, FindingLevel } from './input.js';
import { ScaffoldError, checkTarget, writeCandidate } from './write.js';

/**
 * `sources:add`: from its arguments to `{ stdout, stderr, exitCode }`. The entry only prints that.
 * Order: arguments, input file, JSON, readCandidate, checkTarget, generate, then the write, so a
 * preview also reports a bad `--out`.
 *
 * Exit 0: a preview or a write, blockers included. Exit 2: the arguments, the input, or a refused
 * candidate. Exit 3: the target or the write. Findings go to stdout; the other errors to stderr.
 * No message quotes a `JSON.parse` or library error: each holds text from the file or the host.
 */

export const ADD_INPUT_MAX_BYTES = 65_536;
export const ADD_DEFAULT_OUT = '.claude/scratch/source-candidates';

export const ADD_USAGE = [
  'Usage: npm run --silent sources:add -- <input.json> [--out DIR] [--write]',
  '  Previews a candidate weather source by default. --write writes the review files.',
  `  --out DIR   where candidate folders go (default: ${ADD_DEFAULT_OUT} under the repository)`,
  '  The input is one JSON object of at most 64 KiB, with these fields:',
  '    productId, producerId, family ("garnish-json" or "national-cap"), title, cadence,',
  '    hosts, capability, tool, kind ("observed", "modelled" or "official"),',
  '    coverage { area, radiusKm }, rights { basis, evidenceUrl, attribution, reviewedOn },',
  '    feedCode (national-cap only)',
  '  The command never activates a source: nothing under src/ is changed.',
].join('\n');

export interface AddResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type AddArguments =
  | { readonly input: string; readonly out: string | null; readonly write: boolean }
  | { readonly error: string };

/** One input path, `--out DIR` and `--write`, each once, in any order. */
export function parseAddArguments(argv: readonly string[]): AddArguments {
  const bad = { error: ADD_USAGE };
  let input: string | null = null;
  let out: string | null = null;
  let write = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--write') {
      if (write) return bad;
      write = true;
    } else if (arg === '--out') {
      if (out !== null) return bad;
      i += 1;
      const value = argv[i];
      if (value === undefined || value === '' || value.startsWith('-')) return bad;
      out = value;
    } else if (arg === '' || arg.startsWith('-')) {
      return bad;
    } else {
      if (input !== null) return bad;
      input = arg;
    }
  }
  return input === null ? bad : { input, out, write };
}

const errnoCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  return typeof code === 'string' ? code : undefined;
};

class InputError extends Error {}

/** At most 64 KiB of a regular file, as text. One byte past the limit is read, and refused (G81). */
function readInputText(path: string): string {
  let fd: number;
  try {
    // O_NONBLOCK, or a FIFO blocks the open before fstat can refuse it (G235).
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    throw new InputError(
      errnoCode(error) === 'ENOENT' ? `Input file ${path} does not exist.` : `Input file ${path} cannot be read.`
    );
  }
  try {
    let isFile: boolean;
    try {
      isFile = fstatSync(fd).isFile();
    } catch {
      throw new InputError(`Input file ${path} cannot be read.`);
    }
    if (!isFile) throw new InputError(`Input ${path} is not a regular file.`);
    const buf = Buffer.alloc(ADD_INPUT_MAX_BYTES + 1);
    let total = 0;
    try {
      while (total < buf.length) {
        const n = readSync(fd, buf, total, buf.length - total, null);
        if (n === 0) break;
        total += n;
      }
    } catch {
      throw new InputError(`Input file ${path} cannot be read.`);
    }
    if (total > ADD_INPUT_MAX_BYTES) {
      throw new InputError(`Input file ${path} is larger than ${ADD_INPUT_MAX_BYTES} bytes.`);
    }
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, total));
    } catch {
      throw new InputError(`Input file ${path} is not valid UTF-8 text.`);
    }
  } finally {
    closeSync(fd);
  }
}

const SECTIONS: readonly (readonly [FindingLevel, string])[] = [
  ['refused', 'Refused'],
  ['blocker', 'Blocks activation'],
  ['flag', 'To review'],
];

function findingLines(findings: readonly CandidateFinding[]): string[] {
  const lines: string[] = [];
  for (const [level, title] of SECTIONS) {
    const group = findings.filter(finding => finding.level === level);
    lines.push('', `${title} (${group.length})`);
    if (group.length === 0) lines.push('  none');
    for (const finding of group) lines.push(`  ${finding.code}: ${finding.message}`);
  }
  return lines;
}

/**
 * Runs the command. `root` is the repository root; `cwd` resolves a relative input or `--out`.
 */
export function runAdd(argv: readonly string[], { root, cwd }: { readonly root: string; readonly cwd: string }): AddResult {
  const fail = (exitCode: number, text: string): AddResult => ({ stdout: '', stderr: `${text}\n`, exitCode });
  const args = parseAddArguments(argv);
  if ('error' in args) return fail(2, args.error);

  let value: unknown;
  try {
    const text = readInputText(resolve(cwd, args.input));
    try {
      value = JSON.parse(text);
    } catch {
      return fail(2, `Input file ${args.input} is not valid JSON.`);
    }
  } catch (error) {
    if (error instanceof InputError) return fail(2, error.message);
    throw error;
  }

  const read = readCandidate(value);
  if (!read.ok) {
    return fail(2, ['The candidate input has problems:', ...read.problems.map(problem => `  ${problem}`)].join('\n'));
  }
  const { input } = read;

  // Not `resolve(cwd, ...)`: that drops a `..` as text before the kernel resolves the link in front
  // of it. checkTarget canonicalises this one path, and the same path is printed and written.
  const out =
    args.out === null ? join(root, ADD_DEFAULT_OUT) : isAbsolute(args.out) ? args.out : `${cwd}${sep}${args.out}`;
  let candidateDir: string;
  try {
    candidateDir = checkTarget({ root, out, productId: input.productId });
  } catch (error) {
    if (error instanceof ScaffoldError) return fail(3, error.message);
    throw error;
  }

  const set = generate(input, { registry: SOURCE_REGISTRY, context: REGISTRY_CONTEXT });
  const refused = set.findings.some(finding => finding.level === 'refused');
  const names = [...set.files.keys()];
  const head = [
    `Candidate: ${input.productId} (${input.family})`,
    ...(refused ? [] : [`Target: ${candidateDir}`]),
    `Files (${names.length + (names.length > 0 ? 1 : 0)})`,
    ...(names.length === 0 ? ['  none'] : [...names, '.scaffold-manifest'].map(name => `  ${name}`)),
  ];
  const findings = findingLines(set.findings);

  if (refused) {
    const lines = [...head, ...findings, '', 'Refused. Nothing was written.'];
    return { stdout: `${lines.join('\n')}\n`, stderr: '', exitCode: 2 };
  }
  if (!args.write) {
    const lines = [...head, ...findings, '', 'Preview only. Nothing was written. Add --write to write these files.'];
    return { stdout: `${lines.join('\n')}\n`, stderr: '', exitCode: 0 };
  }

  let result;
  try {
    result = writeCandidate({ root, out, productId: input.productId, files: set.files });
  } catch (error) {
    if (error instanceof ScaffoldError) return fail(3, error.message);
    throw error;
  }
  const lines = [
    ...head,
    ...findings,
    '',
    `Outcome: ${result.outcome}`,
    ...(result.leftover === null ? [] : [`The old copy could not be removed and is still at ${result.leftover}`]),
    'The source is not active: nothing under src/ changed. Activation stays manual.',
  ];
  return { stdout: `${lines.join('\n')}\n`, stderr: '', exitCode: 0 };
}
