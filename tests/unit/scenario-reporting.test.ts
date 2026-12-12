import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  browserReport,
  dappRequiredChecks,
  exitCode,
  formatTerminal,
  parseJournal,
  prepareOutput,
  projectResult,
  select,
  serialize,
  walletReport,
  type JournalRecord,
  type PlanEntry,
} from '../../src/internal/scenario-reporting.js';
import { requiredCheckIds } from '../../src/scenarios/wallet-scenario.js';

const normal = { code: 0, signal: null };
const failed = { code: 1, signal: null };
const wallet = select('wallet', ['--scenario', 'account-switch']).plan[0];
const dapp = select('dapp', [
  '--scenario',
  'account-switch',
  '--target',
  'session-notebook',
]).plan[0];
const secret = 'https://private.example/auth?token=hidden-value';
const required = (entry: PlanEntry) =>
  entry.target === 'wallet-mock'
    ? requiredCheckIds[entry.scenarioId]
    : dappRequiredChecks(entry.scenarioId);

function raw(entry: PlanEntry, status = 'passed') {
  return {
    id: entry.scenarioId,
    demo: entry.target,
    scope: entry.target === 'wallet-mock' ? 'wallet' : 'dapp',
    status,
    checks: required(entry).map((id) => ({
      id,
      expected: true as unknown,
      observed: true as unknown,
      passed: true,
    })),
  };
}

function passing(entry: PlanEntry) {
  return projectResult(entry, raw(entry), required(entry));
}

function event(
  entry: PlanEntry,
  overrides: Partial<Extract<JournalRecord, { kind: 'scenario' }>> = {},
): JournalRecord {
  return {
    kind: 'scenario',
    ordinal: 1,
    entry,
    attempt: 0,
    status: 'passed',
    row: passing(entry),
    ...overrides,
  };
}

function journal(
  rows: JournalRecord[],
  status: 'passed' | 'failed' = 'passed',
): JournalRecord[] {
  return [
    { kind: 'begin', total: rows.length },
    ...rows.map((row, index) => ({ ...row, ordinal: index + 1 })),
    { kind: 'end', status },
  ];
}

function temporary(test: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), 'levma-report-test-'));
  try {
    test(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe('scenario selection', () => {
  it('plans the fixed wallet and dApp matrices and filters either dimension', () => {
    expect(select('wallet', []).plan).toHaveLength(3);
    const full = select('dapp', ['--full-suite', '--out', 'out/report.json']);
    expect(full).toMatchObject({ fullSuite: true, out: 'out/report.json' });
    expect(full.plan).toHaveLength(6);
    expect(select('dapp', ['--target', 'message-receipt']).plan).toHaveLength(
      3,
    );
    expect(select('dapp', ['--scenario', 'account-switch']).plan).toHaveLength(
      2,
    );
    expect(
      select('dapp', [
        '--scenario',
        'account-switch',
        '--target',
        'session-notebook',
      ]).plan,
    ).toEqual([dapp]);
  });

  it.each([
    ['--scenario', 'unknown'],
    ['--target', 'wallet-mock'],
    ['--full-suite', '--scenario', 'account-switch'],
    ['--out', ''],
    ['--target'],
    ['--arbitrary'],
    ['--scenario', 'account-switch', '--scenario', 'account-switch'],
  ])('rejects invalid and empty selections (%j)', (...args: string[]) => {
    expect(() => select('dapp', args)).toThrow();
  });

  it('keeps browser-only options out of the wallet runner', () => {
    expect(() => select('wallet', ['--full-suite'])).toThrow();
    expect(() => select('wallet', ['--target', 'wallet-mock'])).toThrow();
  });
});

describe('scenario evidence', () => {
  it('rejects missing, substituted, duplicated, reordered, and inconsistent checkpoints', () => {
    const good = raw(wallet);
    const [first, second, ...rest] = good.checks;
    for (const checks of [
      [second, ...rest],
      [{ ...first, id: 'foreign' }, second, ...rest],
      [first, first, ...rest],
      [second, first, ...rest],
      [{ ...first, observed: false }, second, ...rest],
      [{ ...first, passed: false }, second, ...rest],
      [{ ...first, observed: NaN }, second, ...rest],
      [{ ...first, observed: new Date(0) }, second, ...rest],
      [{ ...first, expected: secret, observed: secret }, second, ...rest],
    ]) {
      const row = projectResult(wallet, { ...good, checks }, required(wallet));
      expect(row).toMatchObject({ status: 'incomplete', reason: 'partial' });
      expect(exitCode(walletReport([wallet], [row]))).toBe(2);
    }
  });

  it('compares original evidence before redaction and keeps an observed mismatch', () => {
    const bad = raw(dapp, 'assertion-failed');
    Object.assign(bad.checks[0], {
      expected: '/private/path',
      observed: secret,
      passed: false,
    });
    const row = projectResult(dapp, bad, required(dapp));
    expect(row).toMatchObject({ status: 'assertion-failed' });
    expect(row.checks[0]).toMatchObject({
      expected: { redacted: true },
      observed: { redacted: true },
      passed: false,
    });
    const { report } = browserReport(
      [dapp],
      journal([event(dapp, { row, status: 'failed' })], 'failed'),
      failed,
    );
    const output = serialize(report) + formatTerminal(report);
    expect(exitCode(report)).toBe(1);
    expect(output).not.toContain(secret);
    expect(output).not.toContain('/private/path');
    expect(output).toContain('"redacted"');
  });

  it('preserves ordered execution and cleanup phases and earlier checks without copying messages', () => {
    const original = raw(dapp, 'error');
    const row = projectResult(
      dapp,
      {
        ...original,
        checks: original.checks.slice(0, 1),
        errors: [
          { phase: 'execute', operation: 'scenario', message: secret },
          {
            phase: 'cleanup',
            operation: '/home/local',
            message: 'credential=secret',
          },
        ],
      },
      required(dapp),
    );
    expect(row).toMatchObject({
      status: 'error',
      checks: [original.checks[0]],
      errors: [
        { phase: 'execute', code: 'execution-failed' },
        { phase: 'cleanup', code: 'cleanup-failed' },
      ],
    });
    expect(
      exitCode(
        browserReport(
          [dapp],
          journal([event(dapp, { status: 'failed', row })], 'failed'),
          failed,
        ).report,
      ),
    ).toBe(2);
    expect(JSON.stringify(row)).not.toMatch(
      /hidden-value|\/home\/local|credential=/,
    );
  });

  it('normalizes nested key order without trusting unsupported structures', () => {
    function reportFor(observation: unknown) {
      const value = raw(dapp);
      Object.assign(value.checks[0], {
        expected: observation,
        observed: observation,
      });
      const row = projectResult(dapp, value, required(dapp));
      return browserReport([dapp], journal([event(dapp, { row })]), normal)
        .report;
    }
    const a = reportFor({ status: 'ok', account: { label: 'alice', id: 1 } });
    const b = reportFor({ account: { id: 1, label: 'alice' }, status: 'ok' });
    expect(a.status).toBe('passed');
    expect(serialize(a)).toBe(serialize(b));
    expect(reportFor({ auth: secret }).status).toBe('incomplete');
  });
});

describe('browser journal and aggregation', () => {
  it('uses the canonical plan regardless of worker completion order', () => {
    const { plan } = select('dapp', []);
    const rows = plan.map((entry) => event(entry));
    const records = journal(rows);
    const a = browserReport(plan, records, normal).report;
    const b = browserReport(
      plan,
      [records[0], ...records.slice(1, -1).reverse(), records.at(-1)!],
      normal,
    ).report;
    expect(serialize(a)).toBe(serialize(b));
    expect(a.counts).toEqual({
      planned: 6,
      passed: 6,
      assertionFailed: 0,
      error: 0,
      incomplete: 0,
    });
  });

  it('rejects empty or incomplete execution and retains available evidence', () => {
    expect(walletReport([], []).status).toBe('incomplete');
    const { plan } = select('dapp', []);
    const [entry] = plan;
    const result = browserReport(
      plan,
      [{ kind: 'begin', total: 6 }, event(entry)],
      {
        code: null,
        signal: 'SIGTERM',
      },
    ).report;
    expect(result.status).toBe('incomplete');
    expect(result.scenarios[0]).toEqual(passing(entry));
    expect(result.scenarios.slice(1).map(({ reason }) => reason)).toEqual(
      Array(5).fill('interrupted'),
    );
    expect(exitCode(result)).toBe(2);
    expect(
      browserReport(plan, journal([event(entry), event(entry)]), normal).report
        .scenarios[0].reason,
    ).toBe('duplicate');
    expect(
      browserReport(
        plan,
        journal([event(entry, { status: 'skipped', row: null })]),
        normal,
      ).report.scenarios[0].reason,
    ).toBe('skipped');
    expect(
      browserReport(plan, journal([event(entry)]), normal).report.scenarios[1]
        .reason,
    ).toBe('missing');
  });

  it('rejects malformed, unexpected, stale, and disagreeing records', () => {
    const corrupt = passing(dapp);
    corrupt.checks[0].observed = false;
    const records = [
      journal([event(dapp, { row: corrupt })]),
      journal([event(dapp, { row: null })]),
      journal([event({ ...dapp, target: 'message-receipt' })]),
      journal([event(dapp)]).concat({ kind: 'end', status: 'passed' }),
      parseJournal('{"kind":"begin","total":1}\n{malformed\n'),
      journal([event(dapp, { attempt: 1 })]),
    ];
    for (const rows of records)
      expect(exitCode(browserReport([dapp], rows, normal).report)).toBe(2);
    expect(
      exitCode(walletReport([wallet], [passing(wallet), passing(dapp)])),
    ).toBe(2);
  });

  it('lets real test failures defeat passing attachments and all-six scenario passes', () => {
    const attached = browserReport(
      [dapp],
      journal([event(dapp, { status: 'failed' })], 'failed'),
      failed,
    ).report;
    expect(attached).toMatchObject({
      status: 'assertion-failed',
      counts: { assertionFailed: 1 },
    });
    const { plan } = select('dapp', []);
    const nonScenario = journal(
      [
        ...plan.map((entry) => event(entry)),
        { kind: 'other', status: 'failed', ordinal: 7 },
      ],
      'failed',
    );
    const result = browserReport(plan, nonScenario, failed, true).report;
    expect(result).toMatchObject({
      status: 'assertion-failed',
      counts: { planned: 6, passed: 6 },
    });
    expect(exitCode(result)).toBe(1);
    expect(
      exitCode(
        browserReport(plan, nonScenario, { code: 9, signal: null }, true)
          .report,
      ),
    ).toBe(2);
  });

  it('rejects a duplicated unrelated result that masks a missing test', () => {
    const plan = select('dapp', []).plan;
    const records = [
      { kind: 'begin', total: 8 },
      ...plan.map((entry, index) => ({ ...event(entry), ordinal: index + 1 })),
      { kind: 'other', status: 'passed', ordinal: 7 },
      { kind: 'other', status: 'passed', ordinal: 7 },
      { kind: 'end', status: 'passed' },
    ];
    const result = browserReport(plan, records, normal, true).report;
    expect(result.counts.passed).toBe(6);
    expect(exitCode(result)).toBe(2);
  });

  it('preserves a recorded execution error despite a contradictory Playwright pass', () => {
    const row = projectResult(
      dapp,
      {
        ...raw(dapp, 'error'),
        checks: [],
        errors: [{ phase: 'cleanup', operation: 'dispose', message: secret }],
      },
      required(dapp),
    );
    const result = browserReport(
      [dapp],
      journal([event(dapp, { row })]),
      normal,
    ).report;
    expect(result).toMatchObject({
      status: 'error',
      counts: { error: 1, incomplete: 0 },
      scenarios: [
        {
          status: 'error',
          errors: [{ phase: 'cleanup', code: 'cleanup-failed' }],
        },
      ],
    });
  });

  it('uses error, incomplete, assertion failure, then pass as overall precedence', () => {
    const plan = select('wallet', []).plan;
    const [first, second, third] = plan;
    const mismatch = raw(first, 'assertion-failed');
    Object.assign(mismatch.checks[0], { observed: false, passed: false });
    const bad = projectResult(first, mismatch, required(first));
    const error = projectResult(
      second,
      {
        ...raw(second, 'error'),
        checks: [],
        errors: [{ phase: 'setup', operation: 'start', message: secret }],
      },
      required(second),
    );
    expect(walletReport(plan, [bad, passing(third)]).status).toBe('incomplete');
    expect(walletReport(plan, [bad, error]).status).toBe('error');
    expect(
      walletReport(plan, [bad, passing(second), passing(third)]).status,
    ).toBe('assertion-failed');
  });
});

describe('CLI and output lifecycle', () => {
  it('atomically invalidates old success, locks a destination, and preserves unrelated files', () => {
    temporary((directory) => {
      const path = join(directory, 'report.json');
      const unrelated = join(directory, 'keep');
      writeFileSync(unrelated, 'user data');
      const before = walletReport([wallet], [passing(wallet)]);
      const pending = walletReport([wallet], []);
      const first = prepareOutput(path, before);
      first.close();
      const second = prepareOutput(path, pending);
      try {
        expect(JSON.parse(readFileSync(path, 'utf8')).status).toBe(
          'incomplete',
        );
        expect(() => prepareOutput(path, pending)).toThrow();
        second.write(before);
        expect(readFileSync(path, 'utf8')).toBe(serialize(before));
      } finally {
        second.close();
      }
      expect(existsSync(path + '.lock')).toBe(false);
      expect(() => prepareOutput(unrelated, pending)).toThrow();
      const symlink = join(directory, 'link');
      symlinkSync(unrelated, symlink);
      expect(() => prepareOutput(symlink, pending)).toThrow();
      expect(readFileSync(unrelated, 'utf8')).toBe('user data');
    });
  });

  it('refuses to overwrite a replacement output and leaves it untouched', () => {
    temporary((directory) => {
      const file = join(directory, 'report.json');
      const output = prepareOutput(file, walletReport([wallet], []));
      try {
        writeFileSync(file, 'external replacement');
        expect(() =>
          output.write(walletReport([wallet], [passing(wallet)])),
        ).toThrow();
        expect(readFileSync(file, 'utf8')).toBe('external replacement');
      } finally {
        output.close();
      }
    });
  });

  it('preserves an unrelated replacement lock', () => {
    temporary((directory) => {
      const file = join(directory, 'report.json');
      const lock = file + '.lock';
      const output = prepareOutput(file, walletReport([wallet], []));
      unlinkSync(lock);
      writeFileSync(lock, 'another owner');
      expect(() =>
        output.write(walletReport([wallet], [passing(wallet)])),
      ).toThrow();
      expect(() => output.close()).toThrow();
      expect(readFileSync(lock, 'utf8')).toBe('another owner');
    });
  });

  it('keeps the incomplete placeholder when the final atomic write fails', () => {
    temporary((directory) => {
      const file = join(directory, 'report.json');
      const pending = walletReport([wallet], []);
      const output = prepareOutput(file, pending);
      try {
        const failed = walletReport([wallet], [passing(wallet)]);
        // Inject an unserializable value at the last publication step.
        Object.assign(failed, { metadata: { durationMs: 1n } });
        expect(() => output.write(failed)).toThrow();
        expect(readFileSync(file, 'utf8')).toBe(serialize(pending));
      } finally {
        output.close();
      }
    });
  });

  it('runs real CLI argument, child status, stale report, output error, and safe terminal paths', () => {
    temporary((directory) => {
      const shim = join(directory, 'python3');
      const tape = join(directory, 'tape');
      const out = join(directory, 'report.json');
      writeFileSync(
        shim,
        `#!/usr/bin/env node
const fs = require('node:fs');
if (fs.readFileSync(process.env.LEVMA_REPORT_JOURNAL, 'utf8') !== '') process.exit(9);
fs.appendFileSync(process.env.LEVMA_REPORT_JOURNAL, fs.readFileSync(process.env.REPORT_TEST_TAPE));
console.log('${secret}');
process.exit(Number(process.env.REPORT_TEST_EXIT));`,
        { mode: 0o700 },
      );
      const script = fileURLToPath(
        new URL('../../scripts/run-scenarios.mjs', import.meta.url),
      );
      function cli(
        records: JournalRecord[],
        code: number,
        args: string[] = [],
      ) {
        writeFileSync(
          tape,
          records.map((record) => JSON.stringify(record)).join('\n') +
            (records.length ? '\n' : ''),
        );
        return spawnSync(
          process.execPath,
          [
            script,
            'dapp',
            '--scenario',
            'account-switch',
            '--target',
            'session-notebook',
            '--out',
            out,
            ...args,
          ],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              PATH: directory + delimiter + process.env.PATH,
              REPORT_TEST_TAPE: tape,
              REPORT_TEST_EXIT: String(code),
            },
            timeout: 5000,
          },
        );
      }
      expect(cli(journal([event(dapp)]), 0).status).toBe(0);
      expect(JSON.parse(readFileSync(out, 'utf8')).status).toBe('passed');
      const assertion = cli(
        journal([event(dapp, { status: 'failed' })], 'failed'),
        1,
      );
      expect(assertion.status).toBe(1);
      expect(assertion.stdout + assertion.stderr).not.toContain(secret);
      expect(JSON.parse(readFileSync(out, 'utf8')).status).toBe(
        'assertion-failed',
      );
      expect(cli([], 1).status).toBe(2);
      expect(JSON.parse(readFileSync(out, 'utf8')).status).not.toBe('passed');
      expect(cli([], 1, ['--bad']).status).toBe(64);
      writeFileSync(out, 'user content');
      expect(cli([], 1).status).toBe(2);
      expect(readFileSync(out, 'utf8')).toBe('user content');
    });
  });
  it('isolates Playwright output and signals artifacts only for the current report', () => {
    temporary((directory) => {
      const shim = join(directory, 'python3');
      const tape = join(directory, 'tape');
      const out = join(directory, 'report.json');
      const marker = join(directory, 'step-output');
      writeFileSync(
        shim,
        `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const journal = process.env.LEVMA_REPORT_JOURNAL;
const output = process.argv[process.argv.indexOf('--output') + 1];
if (process.env.GITHUB_OUTPUT || path.dirname(output) !== path.dirname(journal) ||
    !fs.existsSync(process.env.REPORT_TEST_OUT + '.lock')) process.exit(9);
fs.appendFileSync(journal, fs.readFileSync(process.env.REPORT_TEST_TAPE));
if (process.env.REPORT_TEST_REPLACE) fs.writeFileSync(process.env.REPORT_TEST_OUT, 'unrelated replacement');
process.exit(1);`,
        { mode: 0o700 },
      );
      const { plan } = select('dapp', []);
      const rows = journal(
        [
          ...plan.map((entry) => event(entry)),
          { kind: 'other', status: 'failed', ordinal: 7 },
        ],
        'failed',
      );
      writeFileSync(
        tape,
        rows.map((row) => JSON.stringify(row) + '\n').join(''),
      );
      const script = fileURLToPath(
        new URL('../../scripts/run-scenarios.mjs', import.meta.url),
      );
      function run(replace: boolean) {
        return spawnSync(
          process.execPath,
          [script, 'dapp', '--full-suite', '--out', out],
          {
            encoding: 'utf8',
            timeout: 5000,
            env: {
              ...process.env,
              PATH: directory + delimiter + process.env.PATH,
              GITHUB_OUTPUT: marker,
              REPORT_TEST_TAPE: tape,
              REPORT_TEST_OUT: out,
              REPORT_TEST_REPLACE: replace ? 'true' : '',
            },
          },
        );
      }
      expect(run(false).status).toBe(1);
      expect(readFileSync(marker, 'utf8')).toBe('report-ready=true\n');
      expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
        status: 'assertion-failed',
        counts: { passed: 6 },
      });
      unlinkSync(marker);
      expect(run(true).status).toBe(2);
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(out, 'utf8')).toBe('unrelated replacement');
    });
  });
});
