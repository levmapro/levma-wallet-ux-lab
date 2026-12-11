import { appendFileSync } from 'node:fs';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';
import {
  dappTargets,
  scenarioAttachment,
  scenarioIds,
  scenarioTag,
  targetTag,
} from '../../src/internal/scenario-reporting.js';

export default class ScenarioReporter implements Reporter {
  private journal = process.env.LEVMA_REPORT_JOURNAL;
  private indexes = new Map<string, number>();

  private append(record: object) {
    if (!this.journal) throw new Error('Missing scenario journal');
    appendFileSync(this.journal, JSON.stringify(record) + '\n');
  }

  onBegin(_config: FullConfig, suite: Suite) {
    const tests = suite.allTests();
    tests.forEach((test, index) => this.indexes.set(test.id, index + 1));
    this.append({ kind: 'begin', total: tests.length });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const ordinal = this.indexes.get(test.id);
    if (ordinal === undefined) {
      this.append({ kind: 'invalid' });
      return;
    }
    if (!test.tags.includes('@levma-recovery')) {
      this.append({ kind: 'other', status: result.status, ordinal });
      return;
    }
    const ids = scenarioIds.filter((id) => test.tags.includes(scenarioTag(id)));
    const targets = dappTargets.filter((target) =>
      test.tags.includes(targetTag(target)),
    );
    if (ids.length !== 1 || targets.length !== 1) {
      this.append({ kind: 'invalid' });
      return;
    }
    const entry = { scenarioId: ids[0], target: targets[0] };
    const attachments = result.attachments.filter(
      ({ name }) => name === scenarioAttachment,
    );
    const attachment = attachments[0];
    const duplicate = attachments.length > 1;
    // Keep only the already projected inline attachment. Never read arbitrary
    // attachment paths, stdout, stderr, or Playwright error details.
    const body =
      attachment?.contentType === 'application/json' && attachment.body;
    let row: unknown = null;
    if (body && body.length <= 64 * 1024) {
      try {
        row = JSON.parse(body.toString('utf8')) as unknown;
      } catch {
        /* The aggregator marks a missing or malformed row incomplete. */
      }
    }
    this.append({
      kind: 'scenario',
      ordinal,
      entry,
      status: result.status,
      attempt: duplicate ? 1 : Math.max(result.retry, test.repeatEachIndex),
      row,
    });
  }

  onError() {
    this.append({ kind: 'runner-error' });
  }

  onEnd(result: FullResult) {
    this.append({ kind: 'end', status: result.status });
  }

  printsToStdio() {
    return true;
  }
}
