import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, answerValue, exchangeVersion, idTextOf, parseRequest, terminalStage, terminalsOf, timingName, tokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { byteBudgetOf, cleanHandoffText, countOf, fits, instant, must, textOf, vetHandoffText } from '@stateforge-labs/session-ledger';
import { handoff, HANDOFF_EVENTS } from '#src/protocol/exchanges/handoff.ts';
import { EXCHANGES } from '#src/protocol/exchanges/index.ts';
import { HANDOFF_EXCHANGE_REFUSALS } from '#src/protocol/reasons.ts';
import { HANDOFF_DEADLINE_MS, HANDOFF_FLOW_MAX_MS, HANDOFF_TAKE_MAX_AGE_MS } from '#src/recap/application/handoff-limits.ts';
import { handoffStageOf } from '#src/recap/application/handoff-mirror.ts';
import { eventValue } from '#src/recap/domain/event-token.ts';
import { FORBIDDEN_PATTERNS, FORBIDDEN_PHRASES, FORBIDDEN_WORDS } from '#src/recap/domain/forbidden-words.ts';
import { newerPromptsOf, type Freshness, type NewerPrompts } from '#src/recap/domain/freshness.ts';
import { HANDOFF_OUTCOME_ROWS } from '#src/recap/domain/handoff-outcome.ts';
import { REGISTRY } from '#src/recap/domain/token-registry.ts';
import { freshnessTextOf } from '#src/recap/render/freshness.ts';
import { handoffOutcomeOf } from './fakes/handoff-outcome-readers.ts';
import { capabilityValue } from './fakes/protocol-exchanges.ts';
import { stageOf } from './fakes/wire-tokens.ts';

describe('handoff descriptor and mirror', () => {
    test('request name, stages, target parsing, capability listing, pane token count, and deadline match the descriptor', () => {
        assert.equal(handoff.requestPrefix.length + LIMITS.toolMax, LIMITS.nameMax);
        const stages = [...handoff.answerStages, ...terminalsOf(handoff).map(terminalStage)];
        const longest = Math.max(...stages.map((stage) => stage.length));
        assert.equal(LIMITS.idMax + 1 + longest, 45);
        assert.ok(LIMITS.idMax + 1 + longest <= LIMITS.valueMax);

        assert.deepEqual(must(parseRequest(handoff, must(tokenValue('h1:w2:p7:refresh')))), { id: 'h1', workspace: 'w2', pane: 'p7', refresh: true });
        assert.deepEqual(must(parseRequest(handoff, must(tokenValue('h1:w2:p7')))), { id: 'h1', workspace: 'w2', pane: 'p7', refresh: false });
        assert.equal(parseRequest(handoff, must(tokenValue('h1:w2:refresh'))).kind, 'err');

        const version = must(exchangeVersion(1));
        assert.equal(must(capabilityValue(EXCHANGES, version, (setting) => setting === 'TAB_RECAP_HERDR_EVENTS')), 'compact1,kinds1');
        assert.equal(must(capabilityValue(EXCHANGES, version, () => true)), 'compact1,handoff1,kinds1');
        assert.equal(REGISTRY.ownNames.length, 9);
        assert.equal(handoff.timing[must(timingName('deadline-ms'))], HANDOFF_DEADLINE_MS);
        assert.equal(HANDOFF_DEADLINE_MS, HANDOFF_TAKE_MAX_AGE_MS + HANDOFF_FLOW_MAX_MS);

        const declared = new Set(terminalsOf(handoff).map(terminalStage));
        for (const row of HANDOFF_OUTCOME_ROWS) {
            if (row.storable && row.reason !== null) {
                assert.ok(declared.has(`${row.outcome}-${row.reason}`), `${row.outcome}-${row.reason}`);
            }
        }
    });

    test('every storable outcome maps to the stage the descriptor names and fits 80 characters with a 16-character id', () => {
        for (const row of HANDOFF_OUTCOME_ROWS.filter((each) => each.storable)) {
            const outcome = handoffOutcomeOf(row.outcome, row.reason);
            assert.ok(outcome !== null);
            const stage = handoffStageOf(outcome);
            const expected = row.reason === null ? 'delivered' : `${row.outcome}-${row.reason}`;
            assert.equal(stage, expected);
            assert.ok(stage === 'delivered' || terminalsOf(handoff).some((terminal) => terminalStage(terminal) === stage), `${stage} is a declared stage`);
            assert.ok(`${'x'.repeat(16)}:${stage}`.length <= 80);
        }
        assert.equal(handoffStageOf({ kind: 'printed' }), 'failed-internal-error', 'a non-storable outcome is an internal failure, never a silent stage');
    });
});

describe('handoff outcome table', () => {
    test('slice 1 outcome table, exchange-only refusals, 80-char answer limit, and event truncation guard hold', () => {
        assert.deepEqual(HANDOFF_OUTCOME_ROWS.map((row) => [row.outcome, row.reason, row.storable]), [
            ['delivered', null, true],
            ['printed', null, false],
            ['refused', 'source-unavailable', true],
            ['refused', 'task-ambiguous', true],
            ['refused', 'source-equals-target', true],
            ['refused', 'not-a-lane', true],
            ['refused', 'status-not-ready', true],
            ['refused', 'in-flight', true],
            ['refused', 'lane-busy', true],
            ['refused', 'typing-lease-busy', true],
            ['refused', 'content-empty', true],
            ['refused', 'ledger-empty', true],
            ['refused', 'too-large', true],
            ['refused', 'daemon-not-running', false],
            ['refused', 'daemon-outdated', false],
            ['unsupported', 'no-plan', true],
            ['failed', 'transport', true],
            ['failed', 'unconfirmed', true],
            ['failed', 'internal-error', true],
            ['failed', 'source-unreadable', true],
            ['failed', 'expired', true],
            ['failed', 'interrupted', true],
            ['failed', 'not-answered-withdrawn', false],
            ['failed', 'not-answered-taken', false],
        ]);
        const reasons = new Set<string | null>(HANDOFF_OUTCOME_ROWS.map((row) => row.reason));
        assert.deepEqual(HANDOFF_EXCHANGE_REFUSALS.filter((reason) => reasons.has(reason)), []);

        const stages = [
            ...(handoff.refusalReasons ?? []).map((reason) => `refused-${reason}`),
            ...(handoff.unsupportedReasons ?? []).map((reason) => `unsupported-${reason}`),
            ...handoff.failureReasons.map((reason) => `failed-${reason}`),
        ];
        for (const stage of stages) {
            assert.ok(must(answerValue(handoff, idTextOf('x'.repeat(16)), stageOf(stage))).length <= 80, stage);
        }
        for (const reason of HANDOFF_EXCHANGE_REFUSALS) {
            assert.ok((handoff.refusalReasons ?? []).some((each) => each === reason), `${reason} is a refusal of the descriptor`);
        }
        const detail = `${'x'.repeat(16)}:refused-source-equals-target`;
        const full = `zzzzzzzz:${HANDOFF_EVENTS.failed}:${detail}`;
        assert.equal(eventValue(textOf('zzzzzzzz'), HANDOFF_EVENTS.failed, textOf(detail)), full);
        assert.ok(full.length <= 80);
    });
});

const describeNewer = (prompts: NewerPrompts): string => {
    switch (prompts.kind) {
        case 'none':
            return 'none';
        case 'at-least':
            return `at least ${prompts.count}`;
        case 'unknown':
            return 'unknown';
        default: {
            const exhaustive: never = prompts;
            return exhaustive;
        }
    }
};

const isForbidden = (raw: string): boolean => vetHandoffText(cleanHandoffText(textOf(raw)), FORBIDDEN_PATTERNS).kind === 'err';

describe('handoff values, freshness text, and vetting', () => {
    test('newer prompts, byte budgets, and freshness words', () => {
        assert.deepEqual(newerPromptsOf(null), { kind: 'unknown' });
        assert.deepEqual(newerPromptsOf(countOf(0)), { kind: 'none' });
        assert.deepEqual(newerPromptsOf(countOf(7)), { kind: 'at-least', count: 7 });
        assert.equal(describeNewer(newerPromptsOf(countOf(7))), 'at least 7');
        assert.equal(describeNewer(newerPromptsOf(null)), 'unknown');

        const budget = byteBudgetOf(countOf(16_384));
        assert.equal(fits(budget, countOf(16_384)), true);
        assert.equal(fits(budget, countOf(16_385)), false);
        for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            assert.throws(() => byteBudgetOf(countOf(bad)), RangeError, String(bad));
        }

        const fresh: Freshness = { lastRun: { at: instant(Date.parse('2026-10-11T10:00:00Z')), cause: 'turn-ended' }, status: 'idle', newerPrompts: { kind: 'none' }, refresh: 'not-requested' };
        assert.doesNotMatch(freshnessTextOf(fresh), /\b(recaps?|plugins?|herdr|tabs?)\b/i);
    });

    test('forbidden-word vetting blocks every shared template, ignores stems and tool, and is repeatable', () => {
        const samples = ['recap', 'recaps', 'plugin', 'plugins', 'herdr', 'tab', 'tabs', 'tab-recap', 'recap column'];
        for (const template of [...FORBIDDEN_WORDS, ...FORBIDDEN_PHRASES]) {
            assert.ok(samples.some((sample) => new RegExp(`^(${template})$`, 'iu').test(sample)), `no sample for ${template}`);
        }
        for (const sample of samples) {
            assert.ok(isForbidden(sample), sample);
            assert.ok(isForbidden(`the ${sample.toUpperCase()} is here`), sample);
        }
        assert.equal(isForbidden('the tool call returned an error'), false);
        assert.equal(isForbidden('the tabular export is ready'), false);
        assert.equal(isForbidden('a summary of the herdrless state'), false);
        assert.equal(isForbidden('plugin'), true);
        assert.equal(isForbidden('plugin'), true);
        assert.equal(isForbidden('tab-recap and recap column'), true);
    });
});
