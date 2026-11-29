import { answerStage, defineExchange, eventName, exchangeName, exchangeVersion, fieldName, must, optIn, requestPrefix } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { COMPACT_FAILURES } from '../reasons.ts';
import { COMPACT_ID_GRAMMAR, OWNER } from '../owner.ts';

export const COMPACT_STAGES = { queued: 'queued', running: 'running', done: 'done' } as const;

export { COMPACT_FAILURES } from '../reasons.ts';
export type { CompactFailure } from '../reasons.ts';

export const COMPACT_EVENTS = {
    queued: 'compact-queued',
    running: 'compact-running',
    done: 'compact-done',
    failed: 'compact-failed',
} as const;

export const compact = defineExchange({
    owner: OWNER,
    name: must(exchangeName('compact')),
    version: must(exchangeVersion(1)),
    requestPrefix: must(requestPrefix('compact-req-')),
    request: [
        { kind: 'id', grammar: COMPACT_ID_GRAMMAR },
        { kind: 'rest', name: must(fieldName('note')), optional: true, maxChars: null },
    ],
    answerStages: Object.values(COMPACT_STAGES).map((stage) => must(answerStage(stage))),
    failureReasons: Object.values(COMPACT_FAILURES),
    events: Object.values(COMPACT_EVENTS).map((event) => must(eventName(event))),
    optIn: must(optIn('TAB_RECAP_HERDR_EVENTS')),
    timing: {},
    truncatesAnswer: true,
});
