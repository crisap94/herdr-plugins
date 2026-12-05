import { parsePaneId } from '#src/recap/domain/ids.ts';
import { isRemoteTerminal } from './remote-terminal.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';
import { parseNonEmptyText } from '@stateforge-labs/session-ledger';
import type { FleetFrame } from '#src/ports/fleet-source.ts';
import { CoreRoster, parseHcAddress } from './sdk-core.ts';
import type { Count as CoreCount, HcCoreFeed, HcPayload, HcTerminal } from './sdk-core.ts';
import { framesBetween } from './frames.ts';
import { agentOfApp } from './kinds.ts';
import { seenOfHcTerminal } from './seen.ts';
import type { SessionOfTerminal } from './sessions.ts';

export class HcCoreRoster {
    private readonly core = new CoreRoster();
    private readonly cache = new WeakMap<HcTerminal, SeenLane | null>();
    private readonly sessions: SessionOfTerminal;
    private known: readonly SeenLane[] = [];
    private remote: readonly SeenLane[] = [];

    constructor(sessions: SessionOfTerminal) {
        this.sessions = sessions;
    }

    get revision(): CoreCount {
        return this.core.revision;
    }

    load(terminals: readonly HcPayload[]): void {
        this.core.load(terminals);
        this.known = this.derive();
        this.remote = this.deriveRemote();
    }

    loadIfCurrent(since: CoreCount, terminals: readonly HcPayload[]): void {
        if (this.core.loadIfCurrent(since, terminals) !== null) {
            this.known = this.derive();
            this.remote = this.deriveRemote();
        }
    }

    fold(feed: HcCoreFeed): readonly FleetFrame[] {
        const step = this.core.fold(feed);
        const lanes = this.derive();
        const frames = step.initial ? [] : framesBetween(this.known, lanes);
        this.known = lanes;
        this.remote = this.deriveRemote();
        return frames;
    }

    lanes(): readonly SeenLane[] {
        return this.known;
    }

    remoteLanes(): readonly SeenLane[] {
        return this.remote;
    }

    panes(): readonly SessionKey[] {
        return this.core.addresses().flatMap((address) => {
            const pane = parsePaneId(address);
            return pane.kind === 'ok' ? [pane.value] : [];
        });
    }

    terminal(pane: SessionKey): HcTerminal | null {
        const address = parseHcAddress(pane);
        return address.kind === 'ok' ? this.core.get(address.value) : null;
    }

    private derive(): readonly SeenLane[] {
        return [...this.core.terminals.values()].flatMap((terminal) => {
            const lane = isRemoteTerminal(terminal) === 'present' ? null : this.laneOf(terminal);
            return lane === null ? [] : [lane];
        });
    }

    private deriveRemote(): readonly SeenLane[] {
        return [...this.core.terminals.values()].flatMap((terminal) => {
            const app = parseNonEmptyText(terminal.app);
            const agent = app.kind === 'ok' ? agentOfApp(app.value) : null;
            return isRemoteTerminal(terminal) === 'present' && agent !== null ? [seenOfHcTerminal(terminal, null, agent)] : [];
        });
    }

    private laneOf(terminal: HcTerminal): SeenLane | null {
        const cached = this.cache.get(terminal);
        if (cached !== undefined) {
            return cached;
        }
        const app = parseNonEmptyText(terminal.app);
        const agent = app.kind === 'ok' ? agentOfApp(app.value) : null;
        if (agent === null) {
            this.cache.set(terminal, null);
            return null;
        }
        const session = this.sessions(terminal);
        const lane = seenOfHcTerminal(terminal, session, agent);
        if (session !== null) {
            this.cache.set(terminal, lane);
        }
        return lane;
    }
}
