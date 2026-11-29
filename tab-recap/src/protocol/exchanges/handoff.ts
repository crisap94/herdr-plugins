import { answerStage, defineExchange, eventName, exchangeName, exchangeVersion, fieldName, flagText, must, optIn, requestPrefix, timingMs, timingName } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { HANDOFF_FAILURES, HANDOFF_REFUSALS, HANDOFF_UNSUPPORTED } from '../reasons.ts';
import { HANDOFF_ID_GRAMMAR, OWNER } from '../owner.ts';

export const HANDOFF_STAGES = { queued: 'queued', running: 'running', delivered: 'delivered' } as const;

export { HANDOFF_FAILURES, HANDOFF_REFUSALS, HANDOFF_UNSUPPORTED } from '../reasons.ts';

export const HANDOFF_EVENTS = {
    queued: 'handoff-queued',
    running: 'handoff-running',
    delivered: 'handoff-delivered',
    failed: 'handoff-failed',
} as const;

export const handoff = defineExchange({
    owner: OWNER,
    name: must(exchangeName('handoff')),
    version: must(exchangeVersion(1)),
    requestPrefix: must(requestPrefix('handoff-req-')),
    request: [
        { kind: 'id', grammar: HANDOFF_ID_GRAMMAR },
        { kind: 'word', name: must(fieldName('workspace')), optional: false, shape: 'pane-part' },
        { kind: 'word', name: must(fieldName('pane')), optional: false, shape: 'pane-part' },
        { kind: 'flag', name: must(fieldName('refresh')), text: must(flagText('refresh')) },
    ],
    answerStages: Object.values(HANDOFF_STAGES).map((stage) => must(answerStage(stage))),
    refusalReasons: HANDOFF_REFUSALS,
    unsupportedReasons: HANDOFF_UNSUPPORTED,
    failureReasons: HANDOFF_FAILURES,
    events: Object.values(HANDOFF_EVENTS).map((event) => must(eventName(event))),
    optIn: must(optIn('TAB_RECAP_HANDOFF_REQUESTS')),
    timing: { [must(timingName('deadline-ms'))]: must(timingMs(200_000)) },
    truncatesAnswer: false,
});
