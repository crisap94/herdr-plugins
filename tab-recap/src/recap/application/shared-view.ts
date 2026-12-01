import { renderRecap, sectionsOfOpen, textOf, type Recap, type RecapTask, type Text } from '@stateforge-labs/session-ledger';
import type { Messages } from '#src/i18n/index.ts';
import type { SessionShare, SharedLane, SharedOrigin, SharedTask } from '#src/ports/session-history.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import type { TabViewRecord } from '#src/ports/tab-views.ts';

export const SHARED_PREFIX = 'shared-';

export interface SharedPick {
    readonly id: Text;
    readonly pane: SessionKey;
    readonly origin: SharedOrigin;
    readonly task: SharedTask;
}

export function sharedPicks(lanes: readonly SharedLane[]): readonly SharedPick[] {
    const origins = lanes.flatMap((lane) => lane.origins.map((origin) => ({ pane: lane.pane, origin })));
    return origins.flatMap(({ pane, origin }, at) => origin.tasks.map((task, index): SharedPick => ({ id: textOf(`${SHARED_PREFIX}${at}-${index}`), pane, origin, task })));
}

const fromOf = (origin: SharedOrigin, messages: Messages): Text => {
    if (origin.host === 'terminal') {
        return messages.shared.fromTerminal;
    }
    return origin.host === 'desktop' ? messages.shared.fromDesktop : messages.shared.fromTab(origin.tab);
};

export const sharedNameOf = (pick: SharedPick, messages: Messages): Text => messages.shared.task(pick.task.name ?? pick.task.key, fromOf(pick.origin, messages));

function recapTaskOf(pick: SharedPick, messages: Messages, lone: SharedLone): RecapTask {
    const name = sharedNameOf(pick, messages);
    const parts = [lone === 'lone' ? name : null, renderRecap(sectionsOfOpen(pick.task.facts), messages.locale), pick.task.more > 0 ? messages.shared.more(pick.task.more) : null];
    return { id: pick.id, name, sessions: [pick.pane], sections: null, markdown: textOf(parts.filter((part) => part !== null).join('\n\n')) };
}

type SharedLone = 'lone' | 'among-others';

export function withPicks(recap: Recap, picks: readonly SharedPick[], messages: Messages): Recap {
    const lone: SharedLone = recap.tasks.length === 0 && picks.length === 1 ? 'lone' : 'among-others';
    return picks.length === 0 ? recap : { ...recap, tasks: [...recap.tasks, ...picks.map((pick) => recapTaskOf(pick, messages, lone))] };
}

export function withShared(recap: Recap, shared: readonly SharedLane[], messages: Messages, share: SessionShare): Recap {
    return share === 'off' ? recap : withPicks(recap, sharedPicks(shared), messages);
}

export const panesOf = (recap: Recap | null, view: TabViewRecord | null): readonly SessionKey[] =>
    [...new Set([...(recap?.sessions ?? []).map((lane) => lane.key), ...(view?.lanes ?? []).map((lane) => lane.pane)])];
