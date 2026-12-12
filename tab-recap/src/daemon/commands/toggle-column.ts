import { textOf } from '@stateforge-labs/session-ledger';
import { isHidden } from '#src/recap/domain/visibility.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ColumnView, DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { CommandMaker } from './deps.ts';
import { scopeKnown } from './open-view.ts';

const viewOf = (tab: ColumnView['tab'], hiddenNow: Flag): ColumnView => ({ tab, isColumnHidden: hiddenNow === YES ? NO : YES, text: textOf(hiddenNow === YES ? 'column shown' : 'column hidden') });

type Toggled = ReturnType<DaemonApiPort['toggleColumn']>;

export const makeToggleColumn: CommandMaker<'toggleColumn'> = (deps) => (target): Toggled => {
    const wired = deps.wired();
    const board = wired.router.current;
    if (target === 'all') {
        wired.router.pushTo('terminal', { kind: 'visibility', target: 'all', hidden: 'toggle' });
        return Promise.resolve({ kind: 'ok', value: viewOf(null, board.allHidden ? YES : NO) });
    }
    if (scopeKnown(wired, target) === NO) {
        return Promise.resolve({ kind: 'refused', reason: 'unknown-tab', detail: null });
    }
    wired.router.pushTo('terminal', { kind: 'visibility', target: { tab: target }, hidden: 'toggle' });
    return Promise.resolve({ kind: 'ok', value: viewOf(target, isHidden(board, target) === 'present' ? YES : NO) });
};
