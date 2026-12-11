import { spawn } from 'node:child_process';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import {
  browserReport,
  exitCode,
  formatTerminal,
  parseJournal,
  pendingReport,
  prepareOutput,
  projectResult,
  scenarioTag,
  select,
  targetTag,
  walletReport,
} from '../src/internal/scenario-reporting.ts';

const workspace = fileURLToPath(new URL('../', import.meta.url));

function help(scope) {
  const dapp = scope === 'dapp' ? ' [--target <id>] [--full-suite]' : '';
  return `Usage: npm run scenario:${scope} -- [--scenario <id>] [--out <file>]${dapp}

Scenarios: signature-rejection-ux, account-switch, wallet-disconnection
${scope === 'dapp' ? 'Targets: message-receipt, session-notebook\n' : 'Target: wallet-mock\n'}
Run npm run build first. Use --help for this message.`;
}

async function runWallet(plan, signalState) {
  const rows = [];
  let startFailed = false;
  try {
    const api = await import('../dist/index.js');
    const { requiredCheckIds } =
      await import('../dist/scenarios/wallet-scenario.js');
    const functions = {
      'signature-rejection-ux': api.runSignatureRejectionUxScenario,
      'account-switch': api.runAccountSwitchScenario,
      'wallet-disconnection': api.runWalletDisconnectionScenario,
    };
    for (const entry of plan) {
      if (signalState.received) break;
      try {
        rows.push(
          projectResult(
            entry,
            await functions[entry.scenarioId](),
            requiredCheckIds[entry.scenarioId],
          ),
        );
      } catch {
        rows.push({
          ...entry,
          status: 'error',
          checks: [],
          errors: [{ phase: 'execute', code: 'execution-failed' }],
        });
      }
    }
  } catch {
    startFailed = true;
  }
  return walletReport(plan, rows, Boolean(signalState.received), startFailed);
}

async function runBrowser({ plan, fullSuite }, signalState) {
  const scratch = mkdtempSync(join(tmpdir(), 'levma-scenarios-'));
  const journal = join(scratch, 'evidence.jsonl');
  let report;
  try {
    writeFileSync(journal, '', { mode: 0o600, flag: 'wx' });
    const args = [
      'scripts/run-offline.py',
      './node_modules/.bin/playwright',
      'test',
      '--reporter=./tests/e2e/scenario-reporter.ts',
      '--retries=0',
      '--repeat-each=1',
      '--output',
      join(scratch, 'playwright-output'),
    ];
    if (!fullSuite) {
      const selection = plan
        .map(
          ({ scenarioId, target }) =>
            `(?=.*${scenarioTag(scenarioId)}\\b)(?=.*${targetTag(target)}\\b)`,
        )
        .join('|');
      args.push(
        'dapp-recovery.spec.ts',
        '--grep',
        `(?=.*@levma-recovery\\b)(?:${selection})`,
      );
    }
    const outcome = await new Promise((resolve) => {
      if (signalState.received) {
        resolve({ code: null, signal: signalState.received });
        return;
      }
      const env = { ...process.env, LEVMA_REPORT_JOURNAL: journal };
      delete env.GITHUB_OUTPUT;
      const child = spawn('python3', args, {
        cwd: workspace,
        env,
        stdio: 'ignore',
      });
      signalState.child = child;
      let startFailed = false;
      child.once('error', () => {
        startFailed = true;
      });
      child.once('close', (code, signal) => {
        signalState.child = null;
        resolve({ code, signal, startFailed });
      });
    });
    let records;
    try {
      records = parseJournal(readFileSync(journal, 'utf8'));
    } catch {
      records = [{ kind: 'invalid' }];
    }
    const result = browserReport(
      plan,
      records,
      {
        ...outcome,
        interrupted: Boolean(signalState.received),
      },
      fullSuite,
    );
    report = result.report;
    if (result.total !== undefined) {
      process.stdout.write(
        `Playwright: ${result.testsPassed}/${result.total} tests passed\n`,
      );
    }
  } finally {
    try {
      rmSync(scratch, { recursive: true, force: true });
    } catch {
      if (report) {
        report.status = 'error';
        report.errors.push({ phase: 'runner', code: 'journal-cleanup-failed' });
      }
    }
  }
  return report;
}

async function main() {
  const [scope, ...args] = process.argv.slice(2);
  if (scope !== 'wallet' && scope !== 'dapp') return 64;
  let selection;
  try {
    selection = select(scope, args);
  } catch {
    process.stderr.write('Invalid scenario options.\n' + help(scope) + '\n');
    return 64;
  }
  if (selection.help) {
    process.stdout.write(help(scope) + '\n');
    return 0;
  }
  const { plan, out, fullSuite } = selection;
  let output;
  let termination;
  const signalState = { received: null, child: null };
  function signal(name) {
    signalState.received = name;
    if (signalState.child && !termination) {
      const child = signalState.child;
      child.kill(name);
      termination = setTimeout(() => child.kill('SIGKILL'), 3000);
      termination.unref();
    }
  }
  const interrupt = () => signal('SIGINT');
  const terminate = () => signal('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);

  let report;
  let failedOutput = false;
  try {
    if (out !== undefined) {
      try {
        output = prepareOutput(out, pendingReport(scope, plan));
      } catch {
        process.stderr.write(
          'ERROR  Could not prepare the requested report.\n',
        );
        return 2;
      }
    }
    try {
      report =
        scope === 'wallet'
          ? await runWallet(plan, signalState)
          : await runBrowser(selection, signalState);
    } catch {
      report =
        scope === 'wallet'
          ? walletReport(plan, [], false, true)
          : browserReport(plan, [], {
              code: null,
              signal: null,
              startFailed: true,
            }).report;
    }
    try {
      output?.write(report);
    } catch {
      failedOutput = true;
    }
  } finally {
    try {
      output?.close();
    } catch {
      failedOutput = true;
    }
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    if (termination) clearTimeout(termination);
  }
  if (output && fullSuite && process.env.GITHUB_OUTPUT) {
    try {
      if (!output.hasCurrentReport())
        throw new Error('Report destination changed');
      appendFileSync(process.env.GITHUB_OUTPUT, 'report-ready=true\n');
    } catch {
      failedOutput = true;
    }
  }
  if (failedOutput) {
    report = {
      ...report,
      status: 'error',
      errors: [...report.errors, { phase: 'runner', code: 'output-failed' }],
    };
  }
  process.stdout.write(formatTerminal(report) + '\n');
  return exitCode(report);
}

process.exitCode = await main();
