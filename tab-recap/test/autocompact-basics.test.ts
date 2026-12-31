import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { must, parseCount } from '@stateforge-labs/session-ledger';
import { DecisionLedgerRepository } from '#src/adapters/db/autocompact-records.ts';
import { captured } from '#test/support/captured.ts';
import { main as probeMain } from '../bin/autocompact-probe.ts';
import { main as reportMain } from '../bin/autocompact-report.ts';
import { removeFixture, writeFixture } from './autocompact-report-cells.ts';
import { SAFE, lane, world } from './autocompact-world.ts';

const REPORT = "## Labels\n\n4 points, 4 labelled, 3 at or above the minimum; positives per question: closes_request 4 \u00b7 announces_continuation 0 \u00b7 asks_detailed_choice 0 \u00b7 needs_verbatim 2 \u00b7 changes_subject 0 \u00b7 stuck 0; labelled safe (verdict compact): 2.\n\n## Operator kappa\n\nOperator labels are pending: no question is gated by kappa yet.\n\n## Per arm and question (both repetitions)\n\n| arm | question | n | labelled 1 | AUC | Brier | undecided | drift | median ms | p95 ms | tokens | usd |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n| jev | closes_request | 4 | 4 | n/a | 0.246 | 0 | 0.175 | 100 | 100 | 80 | 0.080 |\n| jev | announces_continuation | 4 | 0 | n/a | 0.010 | 0 | 0 | 100 | 100 | 80 | 0.080 |\n| jev | asks_detailed_choice | 4 | 0 | n/a | 0.010 | 0 | 0 | 100 | 100 | 80 | 0.080 |\n| jev | needs_verbatim | 4 | 2 | 0.500 | 0.410 | 0 | 0 | 100 | 100 | 80 | 0.080 |\n| jev | changes_subject | 4 | 0 | n/a | 0.010 | 0 | 0 | 100 | 100 | 80 | 0.080 |\n| jev | stuck | 4 | 0 | n/a | 0.010 | 0 | 0 | 100 | 100 | 80 | 0.080 |\n| jev | brief_keeps_fact | 0 | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| jev | brief_keeps_reason | 0 | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | closes_request | n/a | 4 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | announces_continuation | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | asks_detailed_choice | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | needs_verbatim | n/a | 2 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | changes_subject | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | stuck | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | brief_keeps_fact | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-low | brief_keeps_reason | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | closes_request | n/a | 4 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | announces_continuation | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | asks_detailed_choice | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | needs_verbatim | n/a | 2 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | changes_subject | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | stuck | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | brief_keeps_fact | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| haiku-medium | brief_keeps_reason | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | closes_request | n/a | 4 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | announces_continuation | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | asks_detailed_choice | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | needs_verbatim | n/a | 2 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | changes_subject | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | stuck | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | brief_keeps_fact | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n| luna-low | brief_keeps_reason | n/a | 0 | n/a | n/a | n/a | n/a | n/a | n/a | 0 | 0 |\n\n## Per policy (mean of the repetitions)\n\n| arm | precision (all) | recall (all) | compact verdicts | precision (share \u2265 40) | recall (share \u2265 40) | drift (mean of 6) | coverage AUC |\n|---|---|---|---|---|---|---|---|\n| jev | 0.583 | 0.750 | 2.500 | 0.250 | 0.500 | 0.029 | n/a |\n| haiku-low | n/a | n/a | n/a | n/a | n/a | n/a | n/a |\n| haiku-medium | n/a | n/a | n/a | n/a | n/a | n/a | n/a |\n| luna-low | n/a | n/a | n/a | n/a | n/a | n/a | n/a |\n\n## Outcome set (0 compactions with a stored run before them, 0 with something after)\n\n| arm | allowed n | allowed re-reads | allowed restated | blocked n | blocked re-reads | blocked restated |\n|---|---|---|---|---|---|---|\n| jev | 0 | n/a | n/a | 0 | n/a | n/a |\n| haiku-low | 0 | n/a | n/a | 0 | n/a | n/a |\n| haiku-medium | 0 | n/a | n/a | 0 | n/a | n/a |\n| luna-low | 0 | n/a | n/a | 0 | n/a | n/a |\n\n## needs_verbatim against the code cross-check as labels\n\n| arm | positives | AUC | Brier |\n|---|---|---|---|\n| jev | 0 | n/a | 0.010 |\n| haiku-low | 0 | n/a | n/a |\n| haiku-medium | 0 | n/a | n/a |\n| luna-low | 0 | n/a | n/a |\n\n## Rule\n\nDefault decider: **jev**. Coverage decider: **none**.\n\njev: no recap-writer harness is within 3 points of the best precision with drift \u2264 0.15";

describe('autocompact probe, report, and typed ledger', () => {
    test('the probe without --dir prints the usage and exits 2', async () => {
        const ran = await captured(() => probeMain(['--arm', 'jev', '--rep', '1']));
        assert.equal(ran.status, 2);
        assert.match(ran.stderr, /^usage: autocompact-probe\.ts --dir <exp002 dir>/m);
    });

    test('the autocompact report prints the same text as release 3.7.3 for valid rows, count means included', () => {
        const dir = writeFixture();
        try {
            assert.equal(reportMain(dir), REPORT);
        } finally {
            removeFixture(dir);
        }
    });

    test('a sweep records a draft through the decision ledger and the same ledger reads back an equal stored row', async () => {
        const w = world();
        await w.service.consider(lane());
        const ledger = new DecisionLedgerRepository(w.store.db);
        const [stored] = ledger.newest(must(parseCount(5)));
        assert.ok(stored !== undefined);
        assert.deepEqual(
            [stored.scope, stored.key, stored.agent, stored.mode, stored.gate, stored.verdict, stored.askedVerdict, stored.share, stored.tokens, stored.window, stored.decider, stored.tookMs, stored.costUsd, stored.sessionStatus],
            ['w1:t1', 'w1:p1', 'claude', 'on', 'ask', 'compact', 'compact', 62, 620_000, 1_000_000, 'fake · m', 550, 0.00003, 'idle'],
        );
        assert.deepEqual(Object.fromEntries(stored.answers), SAFE);
        assert.deepEqual(ledger.lastDecision(stored.scope, stored.key), { at: stored.at, tokens: stored.tokens, mode: 'on', verdict: 'compact', gate: 'ask' });
    });
});
