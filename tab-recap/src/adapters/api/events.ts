import { must } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parseNonEmptyText, parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { duration, type Instant } from '@stateforge-labs/session-ledger';
import { API_POLL_CAP_S, API_POLL_DEFAULT_S } from './constants.ts';
import type { EventRead } from '#src/ports/daemon-events.ts';
import type { ApiCall, ApiContext } from './call.ts';
import { sendFailure, sendJson } from './reply.ts';

const SINCE: NonEmptyText = must(parseNonEmptyText('since'));
const WAIT: NonEmptyText = must(parseNonEmptyText('wait'));
const DIGITS = /^\d{1,15}$/u;

function digits(url: URL, name: NonEmptyText, fallback: Count): Count | null {
    const raw = url.searchParams.get(name);
    if (raw === null) { return fallback; }
    return DIGITS.test(raw) ? must(parseCount(Number(raw))) : null;
}

function wireOf(read: EventRead, epoch: Instant): Text {
    return must(parseText(JSON.stringify({ seq: read.seq, epoch, reset: read.reset === YES, events: read.events.map((event) => ({ seq: event.seq, topic: event.topic, tab: event.tab, at: event.at })) })));
}

export async function eventsHandler(call: ApiCall, context: ApiContext): Promise<void> {
    const since = digits(call.url, SINCE, must(parseCount(0)));
    const wait = digits(call.url, WAIT, API_POLL_DEFAULT_S);
    if (since === null || wait === null) {
        sendFailure(call.response, 400, 'bad-request', must(parseText('since and wait are whole numbers')));
        return;
    }
    const seconds = Math.min(wait, API_POLL_CAP_S);
    const read = await context.bus.wait(since, duration(seconds * 1000), call.gone);
    sendJson(call.response, 200, wireOf(read, call.startedAt));
}
