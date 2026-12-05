import { parsePaneId } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { isRemoteLane } from '#src/recap/domain/remote-lane.ts';
import type { HcTerminal } from './sdk-core.ts';

export function isRemoteTerminal(terminal: HcTerminal): Presence {
    const pane = parsePaneId(terminal.address);
    return pane.kind === 'ok' ? isRemoteLane(pane.value) : 'absent';
}
