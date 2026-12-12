import { isDeepStrictEqual, parseArgs } from 'node:util';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CoreUxScenarioId } from '../scenarios/wallet-scenario.js';

export const scenarioIds = [
  'signature-rejection-ux',
  'account-switch',
  'wallet-disconnection',
] as const;
export const dappTargets = ['message-receipt', 'session-notebook'] as const;
export const dappCheckpoints = {
  'signature-rejection-ux': [
    'connected',
    'pending',
    'first-delivery',
    'rejection-ui',
    'no-auto-retry',
    'no-rejected-effect',
    'retry-pending',
    'retry-delivery',
    'retry-provider',
    'retry-ui',
    'one-retry-effect',
  ],
  'account-switch': [
    'alice-pending',
    'switch',
    'bob-active',
    'negative-switches',
    'notification-order',
    'bob-unchanged',
    'bob-pending',
    'requested-accounts',
    'stale-account-delivery',
    'stale-account-response',
    'no-stale-account-effect',
    'bob-settled',
    'one-bob-effect',
  ],
  'wallet-disconnection': [
    'old-session-pending',
    'disconnected-controls',
    'retained-authorization',
    'same-address-reconnect',
    'current-session-pending',
    'session-signing',
    'stale-session-delivery',
    'stale-session-response',
    'no-stale-session-effect',
    'current-session-settled',
    'one-current-effect',
    'withdrawal-ui',
    'withdrawal-event',
  ],
};
export const dappFinalCheckpoints = [
  'offline',
  'teardown',
  'final-provider-count',
  'final-effects',
] as const;

export function dappRequiredChecks(id: CoreUxScenarioId) {
  return [...dappCheckpoints[id], ...dappFinalCheckpoints];
}

export type Scope = 'wallet' | 'dapp';
export type Target = 'wallet-mock' | (typeof dappTargets)[number];
export type Status = 'passed' | 'assertion-failed' | 'error' | 'incomplete';
export type IncompleteReason =
  'missing' | 'duplicate' | 'partial' | 'skipped' | 'interrupted';
export type SafeJson =
  null | boolean | number | string | SafeJson[] | { [key: string]: SafeJson };

const runnerCodes = [
  'runner-start-failed',
  'runner-failed',
  'runner-timed-out',
  'runner-interrupted',
  'test-suite-failed',
  'invalid-journal',
  'journal-cleanup-failed',
  'unexpected-record',
  'output-failed',
] as const;
type RunnerCode = (typeof runnerCodes)[number];

export interface ReportError {
  phase: 'setup' | 'execute' | 'cleanup' | 'runner';
  code: 'setup-failed' | 'execution-failed' | 'cleanup-failed' | RunnerCode;
}
export interface PlanEntry {
  scenarioId: CoreUxScenarioId;
  target: Target;
}
interface ReportCheck {
  id: string;
  passed: boolean;
  expected: SafeJson;
  observed: SafeJson;
}
export interface ReportRow extends PlanEntry {
  status: Status;
  reason?: IncompleteReason;
  checks: ReportCheck[];
  errors: ReportError[];
}
export interface ReportV1 {
  schemaVersion: 1;
  scope: Scope;
  status: Status;
  counts: {
    planned: number;
    passed: number;
    assertionFailed: number;
    error: number;
    incomplete: number;
  };
  scenarios: ReportRow[];
  errors: ReportError[];
  metadata?: { durationMs?: number };
}

export const scenarioTag = (id: CoreUxScenarioId) => `@levma-scenario-${id}`;
export const targetTag = (target: Target) => `@levma-target-${target}`;

export function select(scope: Scope, args: string[]) {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      help: { type: 'boolean' },
      scenario: { type: 'string' },
      out: { type: 'string' },
      target: { type: 'string' },
      'full-suite': { type: 'boolean' },
    },
  });
  const names = tokens.flatMap((token) =>
    token.kind === 'option' ? [token.name] : [],
  );
  if (new Set(names).size !== names.length)
    throw new Error('Duplicate options');
  const { help, scenario, out, target, 'full-suite': fullSuite } = values;
  if (out !== undefined && !out.trim()) throw new Error('Empty output path');
  if (scope === 'wallet' && (target !== undefined || fullSuite))
    throw new Error('Browser option on wallet command');
  if (fullSuite && (scenario !== undefined || target !== undefined))
    throw new Error('Filters with full suite');
  const ids = scenarioIds.filter(
    (id) => scenario === undefined || scenario === id,
  );
  const targets: readonly Target[] =
    scope === 'wallet'
      ? ['wallet-mock']
      : dappTargets.filter((name) => target === undefined || target === name);
  if (!ids.length || !targets.length) throw new Error('Empty selection');
  return {
    help: help ?? false,
    out,
    fullSuite: fullSuite ?? false,
    plan: ids.flatMap((scenarioId) =>
      targets.map((target) => ({ scenarioId, target })),
    ),
  };
}

const statuses = ['passed', 'assertion-failed', 'error', 'incomplete'] as const;
const reasons: readonly IncompleteReason[] = [
  'missing',
  'duplicate',
  'partial',
  'skipped',
  'interrupted',
];
const safeStrings = new Set([
  'ok',
  'rejected',
  'approved',
  'delivered',
  'failed',
  'pending',
  'cancelled',
  'alice',
  'bob',
  'absent',
  'connected',
  'disconnected',
  'connecting',
  'connect',
  'disconnect',
  'switchAccount',
  'signMessage',
  'INVALID_CONFIG',
  'DISCONNECTED',
  'UNKNOWN_ACCOUNT',
  'ALREADY_CONNECTED',
  'INVALID_MESSAGE',
  'SIGNING_OUTCOMES_EXHAUSTED',
  'SIGNING_FAILED',
  'REENTRANT_CALL',
  'switched',
  'unknown-account',
  'unchanged',
  'user-rejected',
  'wallet-error',
  'observable checkpoint',
]);
const safeKeys = new Set([
  'account',
  'activeAccount',
  'address',
  'code',
  'id',
  'label',
  'sequence',
  'status',
]);
const redacted = Object.freeze({ redacted: true });

function object(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Comparison is performed on original evidence before any public projection.
function comparable(value: unknown, scope: Scope, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return true;
  if (typeof value === 'number')
    return Number.isFinite(value) && !Object.is(value, -0);
  if (Array.isArray(value)) {
    return (
      value.length <= 256 &&
      Object.keys(value).length === value.length &&
      Array.from(value).every((item) => comparable(item, scope, depth + 1))
    );
  }
  return (
    scope === 'dapp' &&
    object(value) &&
    Object.keys(value).length <= 16 &&
    Object.values(value).every((item) => comparable(item, scope, depth + 1))
  );
}

function project(
  value: unknown,
  addresses: ReadonlyMap<string, 'alice' | 'bob'>,
): SafeJson {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 && value <= 255
      ? value
      : redacted;
  if (typeof value === 'string') {
    const fixtureAccount = addresses.get(value);
    if (fixtureAccount) return { fixtureAccount };
    return safeStrings.has(value) ? value : redacted;
  }
  if (Array.isArray(value)) {
    // Long byte arrays are published only for the fixed demo message or known wallet fixtures.
    if (value.length > 16 && value.every((item) => typeof item === 'number')) {
      const fixtureBytes =
        value.length === 64 &&
        [7, 11, 22].includes(value[0]) &&
        value.every((byte) => byte === value[0]);
      const message = Array.from(
        new TextEncoder().encode('LevMa Wallet UX Lab offline demo message'),
      );
      if (!fixtureBytes && !isDeepStrictEqual(value, message)) return redacted;
    }
    return value.map((item) => project(item, addresses));
  }
  if (object(value) && Object.keys(value).every((key) => safeKeys.has(key))) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, project(value[key], addresses)]),
    );
  }
  return redacted;
}

function hasRedaction(value: SafeJson): boolean {
  if (Array.isArray(value)) return value.some(hasRedaction);
  return (
    object(value) &&
    ('redacted' in value ||
      Object.values(value).some((item) => hasRedaction(item as SafeJson)))
  );
}

function validProjection(value: unknown, depth = 0): value is SafeJson {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return safeStrings.has(value);
  if (typeof value === 'number')
    return (
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= 255 &&
      !Object.is(value, -0)
    );
  if (Array.isArray(value)) {
    if (
      value.length > 256 ||
      !Array.from(value).every((item) => validProjection(item, depth + 1))
    )
      return false;
    return (
      value.length <= 16 ||
      value.some((item) => typeof item !== 'number') ||
      !isDeepStrictEqual(project(value, new Map()), redacted)
    );
  }
  if (!object(value)) return false;
  const keys = Object.keys(value);
  if (
    keys.length === 1 &&
    (value.redacted === true ||
      value.fixtureAccount === 'alice' ||
      value.fixtureAccount === 'bob')
  )
    return true;
  return keys.every(
    (key) => safeKeys.has(key) && validProjection(value[key], depth + 1),
  );
}

function ordered(value: SafeJson): SafeJson {
  if (Array.isArray(value)) return value.map(ordered);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, ordered(value[key])]),
    );
  }
  return value;
}

function incomplete(
  entry: PlanEntry,
  reason: IncompleteReason,
  evidence?: ReportRow,
): ReportRow {
  return {
    ...entry,
    status: 'incomplete',
    reason,
    checks: evidence?.checks ?? [],
    errors: evidence?.errors ?? [],
  };
}

const phaseCodes = {
  setup: 'setup-failed',
  execute: 'execution-failed',
  cleanup: 'cleanup-failed',
} as const;

function scenarioError(
  value: unknown,
  projected: boolean,
): ReportError | undefined {
  if (
    !object(value) ||
    typeof value.phase !== 'string' ||
    !Object.hasOwn(phaseCodes, value.phase)
  )
    return;
  const phase = value.phase as keyof typeof phaseCodes;
  const code = phaseCodes[phase];
  if (projected && value.code !== code) return;
  if (
    !projected &&
    (typeof value.operation !== 'string' || typeof value.message !== 'string')
  )
    return;
  return { phase, code };
}

function checkedRow(
  entry: PlanEntry,
  value: unknown,
  scope: Scope,
  required: readonly string[],
  addresses: ReadonlyMap<string, 'alice' | 'bob'>,
  projected: boolean,
): ReportRow {
  if (!object(value)) return incomplete(entry, 'partial');
  const identity = projected
    ? value.scenarioId === entry.scenarioId && value.target === entry.target
    : value.id === entry.scenarioId &&
      value.scope === scope &&
      (scope === 'wallet' || value.demo === entry.target);
  if (
    !identity ||
    !statuses.includes(value.status as Status) ||
    (!projected && value.status === 'incomplete') ||
    !Array.isArray(value.checks)
  ) {
    return incomplete(entry, 'partial');
  }
  const status = value.status as Status;
  const row: ReportRow = { ...entry, status, checks: [], errors: [] };
  let malformed = false;
  let previous = -1;
  const seen = new Set<number>();
  for (const check of value.checks as unknown[]) {
    if (
      !object(check) ||
      typeof check.id !== 'string' ||
      typeof check.passed !== 'boolean'
    ) {
      malformed = true;
      continue;
    }
    const position = required.indexOf(check.id);
    if (position < 0 || seen.has(position)) {
      malformed = true;
      continue;
    }
    if (position <= previous) malformed = true;
    previous = Math.max(position, previous);
    seen.add(position);
    const { expected, observed, passed } = check;
    let a: SafeJson;
    let b: SafeJson;
    if (projected) {
      if (!validProjection(expected) || !validProjection(observed)) {
        malformed = true;
        continue;
      }
      a = ordered(expected);
      b = ordered(observed);
    } else {
      if (
        !comparable(expected, scope) ||
        !comparable(observed, scope) ||
        passed !==
          (scope === 'wallet'
            ? JSON.stringify(expected) === JSON.stringify(observed)
            : isDeepStrictEqual(expected, observed))
      ) {
        malformed = true;
        continue;
      }
      a = project(expected, addresses);
      b = project(observed, addresses);
    }
    const hidden = hasRedaction(a) || hasRedaction(b);
    // Compare published values only when the projection preserves identity.
    if ((hidden && passed) || (!hidden && passed !== isDeepStrictEqual(a, b))) {
      malformed = true;
      continue;
    }
    row.checks.push({ id: check.id, passed, expected: a, observed: b });
  }
  row.checks.sort((a, b) => required.indexOf(a.id) - required.indexOf(b.id));
  const errors = value.errors ?? [];
  if (!Array.isArray(errors) || (projected && !Array.isArray(value.errors)))
    malformed = true;
  else
    for (const error of errors) {
      const normalized = scenarioError(error, projected);
      if (normalized) row.errors.push(normalized);
      else malformed = true;
    }
  if (
    status === 'incomplete' &&
    projected &&
    reasons.includes(value.reason as IncompleteReason)
  ) {
    return incomplete(
      entry,
      malformed ? 'partial' : (value.reason as IncompleteReason),
      row,
    );
  }
  if (
    malformed ||
    (status === 'error'
      ? row.errors.length === 0
      : status === 'incomplete' ||
        row.errors.length !== 0 ||
        required.length === 0 ||
        row.checks.length !== required.length ||
        row.checks.every((check) => check.passed) !== (status === 'passed'))
  ) {
    return incomplete(entry, 'partial', row);
  }
  return row;
}

export function projectResult(
  entry: PlanEntry,
  value: unknown,
  required: readonly string[],
  addresses: ReadonlyMap<string, 'alice' | 'bob'> = new Map(),
): ReportRow {
  return checkedRow(
    entry,
    value,
    entry.target === 'wallet-mock' ? 'wallet' : 'dapp',
    required,
    addresses,
    false,
  );
}

export const scenarioAttachment = 'levma-scenario-report-v1';

const testStatuses = [
  'passed',
  'failed',
  'timedOut',
  'skipped',
  'interrupted',
] as const;
type TestStatus = (typeof testStatuses)[number];
const endStatuses = ['passed', 'failed', 'timedout', 'interrupted'] as const;

export type JournalRecord =
  | { kind: 'begin'; total: number }
  | { kind: 'end'; status: (typeof endStatuses)[number] }
  | { kind: 'runner-error' }
  | { kind: 'other'; ordinal: number; status: TestStatus }
  | {
      kind: 'scenario';
      ordinal: number;
      entry: PlanEntry;
      status: TestStatus;
      attempt: number;
      row: ReportRow | null;
    }
  | { kind: 'invalid' };

export function parseJournal(text: string): unknown[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return null;
    }
  });
}

function collect(
  plan: readonly PlanEntry[],
  entries: readonly ReportRow[],
  errors: ReportError[] = [],
  assertion = false,
  missing: IncompleteReason = 'missing',
): ReportV1 {
  const scenarios = plan.map((entry) => {
    const matches = entries.filter(
      (row) =>
        row.scenarioId === entry.scenarioId && row.target === entry.target,
    );
    if (matches.length <= 1) return matches[0] ?? incomplete(entry, missing);
    // Keep the most complete duplicate evidence with a stable tie break.
    const [evidence] = matches.sort((a, b) => {
      const byEvidence =
        b.checks.length + b.errors.length - a.checks.length - a.errors.length;
      const left = JSON.stringify(a);
      const right = JSON.stringify(b);
      return byEvidence || (left < right ? -1 : left > right ? 1 : 0);
    });
    return incomplete(entry, 'duplicate', evidence);
  });
  const counts = {
    planned: scenarios.length,
    passed: 0,
    assertionFailed: 0,
    error: 0,
    incomplete: 0,
  };
  for (const row of scenarios)
    counts[
      row.status === 'assertion-failed' ? 'assertionFailed' : row.status
    ]++;
  const failedRunner = errors.some(
    ({ code }) => code !== 'runner-interrupted' && code !== 'test-suite-failed',
  );
  const status =
    counts.error > 0 || failedRunner
      ? 'error'
      : counts.incomplete > 0 ||
          !counts.planned ||
          errors.some(({ code }) => code === 'runner-interrupted')
        ? 'incomplete'
        : counts.assertionFailed > 0 || assertion
          ? 'assertion-failed'
          : 'passed';
  return {
    schemaVersion: 1,
    scope: plan[0]?.target === 'wallet-mock' ? 'wallet' : 'dapp',
    status,
    counts,
    scenarios,
    errors,
  };
}

export function pendingReport(
  scope: Scope,
  plan: readonly PlanEntry[],
): ReportV1 {
  return { ...collect(plan, []), scope };
}

export function walletReport(
  plan: readonly PlanEntry[],
  rows: readonly ReportRow[],
  interrupted = false,
  startFailed = false,
) {
  const errors: ReportError[] = [];
  if (interrupted) errors.push({ phase: 'runner', code: 'runner-interrupted' });
  if (startFailed)
    errors.push({ phase: 'runner', code: 'runner-start-failed' });
  if (
    rows.some(
      (row) =>
        !plan.some(
          ({ scenarioId, target }) =>
            scenarioId === row.scenarioId && target === row.target,
        ),
    )
  ) {
    errors.push({ phase: 'runner', code: 'unexpected-record' });
  }
  const report = collect(
    plan,
    rows,
    errors,
    false,
    interrupted ? 'interrupted' : 'missing',
  );
  return { ...report, scope: 'wallet' as const };
}

export interface BrowserExit {
  code: number | null;
  signal: string | null;
  interrupted?: boolean;
  startFailed?: boolean;
}

export function browserReport(
  plan: readonly PlanEntry[],
  records: readonly unknown[],
  exit: BrowserExit,
  fullSuite = false,
) {
  const entries: ReportRow[] = [];
  const issues = new Set<RunnerCode>();
  let total: number | undefined;
  let ended: string | undefined;
  let reported = 0;
  let testsPassed = 0;
  const ordinals = new Set<number>();
  let assertion = false;
  let infrastructure = false;
  let interrupted = Boolean(
    exit.interrupted || exit.signal === 'SIGINT' || exit.signal === 'SIGTERM',
  );

  for (const record of records) {
    if (!object(record)) {
      issues.add('invalid-journal');
      continue;
    }
    if (ended !== undefined) {
      issues.add('invalid-journal');
      continue;
    }
    if (
      record.kind === 'begin' &&
      total === undefined &&
      reported === 0 &&
      typeof record.total === 'number' &&
      Number.isSafeInteger(record.total) &&
      record.total > 0
    ) {
      total = record.total;
    } else if (
      record.kind === 'end' &&
      endStatuses.includes(record.status as (typeof endStatuses)[number])
    ) {
      ended = record.status as string;
    } else if (record.kind === 'runner-error') {
      infrastructure = true;
    } else if (
      (record.kind === 'other' || record.kind === 'scenario') &&
      testStatuses.includes(record.status as TestStatus)
    ) {
      reported++;
      const { ordinal } = record;
      if (
        typeof ordinal !== 'number' ||
        !Number.isSafeInteger(ordinal) ||
        total === undefined ||
        ordinal < 1 ||
        ordinal > total ||
        ordinals.has(ordinal)
      ) {
        issues.add('invalid-journal');
      } else {
        ordinals.add(ordinal);
        if (record.status === 'passed') testsPassed++;
      }
      if (record.status === 'interrupted') interrupted = true;
      if (record.status === 'timedOut') issues.add('runner-timed-out');
      if (record.kind === 'other') {
        if (!fullSuite) issues.add('unexpected-record');
        if (record.status === 'failed') {
          assertion = true;
          issues.add('test-suite-failed');
        }
        if (record.status === 'skipped') issues.add('unexpected-record');
        continue;
      }

      const key = record.entry;
      const entry =
        object(key) &&
        plan.find(
          ({ scenarioId, target }) =>
            scenarioId === key.scenarioId && target === key.target,
        );
      if (!entry) {
        issues.add('unexpected-record');
        continue;
      }
      const row = checkedRow(
        entry,
        record.row,
        'dapp',
        dappRequiredChecks(entry.scenarioId),
        new Map(),
        true,
      );
      if (record.attempt !== 0)
        entries.push(incomplete(entry, 'duplicate', row));
      else if (record.status === 'skipped')
        entries.push(incomplete(entry, 'skipped', row));
      else if (record.status === 'interrupted')
        entries.push(incomplete(entry, 'interrupted', row));
      else if (record.status === 'timedOut')
        entries.push(incomplete(entry, 'partial', row));
      else if (record.status === 'failed' && row.status === 'passed') {
        issues.add('test-suite-failed');
        entries.push({
          ...row,
          status: 'assertion-failed',
          errors: [{ phase: 'runner', code: 'test-suite-failed' }],
        });
      } else if (record.status === 'passed' && row.status !== 'passed') {
        entries.push(
          row.status === 'error' ? row : incomplete(entry, 'partial', row),
        );
      } else {
        entries.push(row);
      }
    } else {
      issues.add('invalid-journal');
    }
  }

  if (ended === 'interrupted') interrupted = true;
  if (ended === 'timedout') issues.add('runner-timed-out');
  if (interrupted) issues.add('runner-interrupted');
  if (exit.startFailed) issues.add('runner-start-failed');
  if (infrastructure || (exit.signal && !interrupted))
    issues.add('runner-failed');
  const ordinaryFailure =
    assertion || entries.some(({ status }) => status === 'assertion-failed');
  if (
    exit.code !== 0 &&
    !interrupted &&
    !exit.startFailed &&
    !ordinaryFailure &&
    !entries.some(({ status }) => status === 'error' || status === 'incomplete')
  )
    issues.add('runner-failed');
  if (
    !interrupted &&
    !exit.startFailed &&
    (ended === undefined || total === undefined)
  )
    issues.add('invalid-journal');
  if (exit.code === 0 && (ended !== 'passed' || total !== reported))
    issues.add('invalid-journal');
  if (!interrupted && !exit.startFailed && exit.code !== 0 && exit.code !== 1)
    issues.add('runner-failed');
  if (
    ended === 'failed' &&
    !issues.size &&
    !entries.some(({ status }) => status !== 'passed')
  )
    issues.add('runner-failed');
  const errors = runnerCodes
    .filter((code) => issues.has(code))
    .map((code): ReportError => ({ phase: 'runner', code }));
  const report = collect(
    plan,
    entries,
    errors,
    assertion,
    interrupted ? 'interrupted' : 'missing',
  );
  return { report, testsPassed, total };
}

export function exitCode(report: ReportV1): 0 | 1 | 2 {
  return report.status === 'passed'
    ? 0
    : report.status === 'assertion-failed'
      ? 1
      : 2;
}

export function serialize(report: ReportV1): string {
  return JSON.stringify(report, null, 2) + '\n';
}

export function formatTerminal(report: ReportV1): string {
  const labels = {
    passed: 'PASS',
    'assertion-failed': 'FAIL',
    error: 'ERROR',
    incomplete: 'INCOMPLETE',
  };
  const lines: string[] = [];
  for (const row of report.scenarios) {
    lines.push(`${labels[row.status]}  ${row.target} / ${row.scenarioId}`);
    if (row.reason) lines.push(`      ${row.reason}`);
    for (const check of row.checks)
      if (!check.passed) {
        lines.push(
          `      ${check.id}: expected ${JSON.stringify(check.expected)}, observed ${JSON.stringify(check.observed)}`,
        );
      }
    for (const error of row.errors)
      lines.push(`      ${error.phase}: ${error.code}`);
  }
  for (const { code } of report.errors) lines.push(`runner: ${code}`);
  const {
    passed,
    planned,
    assertionFailed,
    error,
    incomplete: missing,
  } = report.counts;
  lines.push(
    `${labels[report.status]}  ${passed}/${planned} passed · ${assertionFailed} assertion failed · ${error} error · ${missing} incomplete`,
  );
  return lines.join('\n');
}

function atomicWrite(path: string, report: ReportV1) {
  const directory = mkdtempSync(join(dirname(path), '.levma-report-'));
  const temp = join(directory, 'report.json');
  try {
    const content = serialize(report);
    writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
    return content;
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
    rmdirSync(directory);
  }
}

export function prepareOutput(destination: string, pending: ReportV1) {
  const file = resolve(destination);
  mkdirSync(dirname(file), { recursive: true });
  const lock = file + '.lock';
  const descriptor = openSync(lock, 'wx', 0o600);
  function ownsLock() {
    const current = lstatSync(lock, { throwIfNoEntry: false });
    if (!current?.isFile()) return false;
    const original = fstatSync(descriptor);
    return current.dev === original.dev && current.ino === original.ino;
  }
  let live = true;
  function close() {
    if (!live) return;
    live = false;
    try {
      if (!ownsLock()) throw new Error('Report lock was replaced');
      unlinkSync(lock);
    } finally {
      closeSync(descriptor);
    }
  }
  try {
    const previous = lstatSync(file, { throwIfNoEntry: false });
    if (previous) {
      if (!previous.isFile() || previous.size > 1_000_000)
        throw new Error('Unusable output destination');
      const report = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (
        !object(report) ||
        report.schemaVersion !== 1 ||
        (report.scope !== 'wallet' && report.scope !== 'dapp') ||
        !object(report.counts) ||
        !Array.isArray(report.scenarios) ||
        !Array.isArray(report.errors) ||
        !statuses.includes(report.status as Status) ||
        report.counts.planned !== report.scenarios.length ||
        report.scenarios.length === 0 ||
        (report.status === 'passed' &&
          report.counts.passed !== report.counts.planned) ||
        ['passed', 'assertionFailed', 'error', 'incomplete'].some((key) => {
          const value = (report.counts as Record<string, unknown>)[key];
          return (
            typeof value !== 'number' ||
            !Number.isSafeInteger(value) ||
            value < 0
          );
        })
      )
        throw new Error('Unrelated output file');
    }
    let written = atomicWrite(file, pending);
    function hasCurrentReport() {
      try {
        const current = lstatSync(file, { throwIfNoEntry: false });
        return (
          current?.isFile() === true &&
          current.size === Buffer.byteLength(written) &&
          readFileSync(file, 'utf8') === written
        );
      } catch {
        return false;
      }
    }
    return {
      write(report: ReportV1) {
        if (!live || !ownsLock() || !hasCurrentReport())
          throw new Error('Report destination changed');
        written = atomicWrite(file, report);
      },
      hasCurrentReport,
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
