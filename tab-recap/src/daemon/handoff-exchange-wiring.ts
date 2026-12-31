import type { Store } from '#src/adapters/db/database.ts';
import { HandoffQueueRepository } from '#src/adapters/db/handoff-queue.ts';
import type { HandoffAskRecord } from '#src/ports/requests.ts';
import type { LaneTokenReporter } from '#src/ports/lane-tokens.ts';
import { HandoffExchangeResponder } from '#src/recap/application/handoff-exchange.ts';
import { HandoffMirror, type HandoffLog } from '#src/recap/application/handoff-mirror.ts';
import type { LaneEvents } from '#src/recap/application/lane-events.ts';
import type { Board } from '#src/recap/domain/board.ts';
import type { HandoffOffer } from '#src/recap/domain/handoff-ask.ts';
import type { HandoffRequests } from '#src/recap/domain/handoff-requests.ts';
import type { HerdrEvents } from '#src/recap/domain/herdr-events.ts';
import type { Clock, Instant } from '@stateforge-labs/session-ledger';
import { SYSTEM_CLOCK, SYSTEM_TIMERS, type Timers } from '#src/ports/timers.ts';

export interface HandoffExchangeParts {
    readonly store: Pick<Store, 'asks' | 'db'>;
    readonly start: (row: HandoffAskRecord) => void;
    readonly tokens: LaneTokenReporter;
    readonly events: LaneEvents;
    readonly board: () => Board;
    readonly sharing: () => HerdrEvents;
    readonly requests: () => HandoffRequests;
    readonly log: HandoffLog;
    readonly clock?: Clock;
    readonly timers?: Timers;
}

export interface HandoffExchangeWiring {
    readonly mirror: HandoffMirror;
    readonly responder: HandoffExchangeResponder;
}

const offerOf = (sharing: HerdrEvents, requests: HandoffRequests): HandoffOffer => {
    if (sharing === 'off') {
        return 'sharing-off';
    }
    return requests === 'on' ? 'offered' : 'not-offered';
};

export function handoffExchangeOf(parts: HandoffExchangeParts): HandoffExchangeWiring {
    const clock = parts.clock ?? SYSTEM_CLOCK;
    const mirror = new HandoffMirror({ asks: parts.store.asks, tokens: parts.tokens, events: parts.events, sharing: parts.sharing, log: parts.log, timers: parts.timers ?? SYSTEM_TIMERS });
    const queue = new HandoffQueueRepository(parts.store.db, parts.store.asks, { now: (): Instant => clock.now(), start: parts.start });
    const responder = new HandoffExchangeResponder({ offer: (): HandoffOffer => offerOf(parts.sharing(), parts.requests()), board: parts.board, queue, asks: parts.store.asks, mirror, tokens: parts.tokens, now: (): Instant => clock.now(), log: parts.log });
    return { mirror, responder };
}
