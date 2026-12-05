import { AsyncQueue } from '#src/recap/application/async-queue.ts';
import { parseCount } from '@stateforge-labs/session-ledger';
import { instant, type Clock, type Instant, type Milliseconds } from '@stateforge-labs/session-ledger';
import { SYSTEM_CLOCK, SYSTEM_TIMERS, type Timers } from '#src/ports/timers.ts';
import { type TokenName, type TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import type { Text } from '@stateforge-labs/session-ledger';
import type { LaneTokenMap } from '#src/ports/lane-tokens.ts';
import type { Count } from '@stateforge-labs/session-ledger';
import { uncheckedWorkspaceId, type SessionKey, type SessionId, type ScopeId } from '#src/recap/domain/ids.ts';
import { must } from '@stateforge-labs/session-ledger';
import type { ClosedEvery, Done, ColumnLayoutResult, OpenResult } from '#src/ports/columns.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { FleetFrame, FleetSnapshotResult, FleetStreamResult } from '#src/ports/fleet-source.ts';
import type { HarnessDirectory, HarnessList } from '#src/ports/harnesses.ts';
import type { Notice } from '#src/ports/notifier.ts';
import type { PaneTokensResult } from '#src/ports/pane-tokens.ts';
import type { ScreenOutcome } from '#src/ports/screens.ts';
import { unknown } from '@stateforge-labs/session-ledger';
import type { Unknown } from '@stateforge-labs/session-ledger';
import type { WorkspaceList } from '#src/ports/workspace-tokens.ts';
import { causeOf } from '@stateforge-labs/session-ledger';
import { parseText, textOf } from '@stateforge-labs/session-ledger';
import { HC_LEASE_PREFIX, HC_SHUT, HC_NO_COLUMN, HC_NO_NOTICE, HC_ODD_SCREEN } from '../desktop/constants.ts';
import { HcCoreAgents } from './agents.ts';
import type { HcSeenResult } from './agents.ts';
import { HcCoreRoster } from './roster.ts';
import { HcCoreRemoteGui } from './remote-gui.ts';
import { RemoteLaneWatch, type RemoteChange } from './remote-watch.ts';
import { isRemoteLane } from '#src/recap/domain/remote-lane.ts';
import type { RemoteGui } from '#src/ports/remote-gui.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';
import { CoreEvents, CoreLink, CoreTerminals, HC_CALL_TIMEOUT, HC_READ_METHOD, hcCoreSocketPath, lastLines, parseCount as parseCoreCount, parseHcParams, parseHcScreen, unknownOfCore } from './sdk-core.ts';
import type { CoreEventsTiming, CoreLinkTiming, SocketPath } from './sdk-core.ts';
import type { SessionOfTerminal } from './sessions.ts';

interface HeldToken {
    readonly value: TokenValue;
    readonly expires: Instant;
}

type Phase = 'cold' | 'warm';
type Life = 'up' | 'shut';

const ZERO = must(parseCount(0));

export interface HcCoreFleetParts {
    readonly harnesses: HarnessDirectory;
    readonly sessions: SessionOfTerminal;
    readonly path?: SocketPath;
    readonly linkTiming?: CoreLinkTiming;
    readonly eventsTiming?: CoreEventsTiming;
    readonly clock?: Clock;
    readonly timers?: Timers;
}

export class HcCoreFleet implements Fleet {
    private readonly harnesses: HarnessDirectory;
    private readonly sessions: SessionOfTerminal;
    private readonly path: SocketPath;
    private readonly eventsTiming: CoreEventsTiming | undefined;
    private readonly clock: Clock;
    private readonly timers: Timers;
    private readonly link: CoreLink;
    private readonly roster: HcCoreRoster;
    private readonly watch = new RemoteLaneWatch();
    private readonly streams = new Set<CoreEvents>();
    private screens: Count = ZERO;
    private readonly leases = new Map<SessionKey, ReadonlyMap<TokenName, HeldToken>>();
    private phase: Phase = 'cold';
    private life: Life = 'up';

    constructor(parts: HcCoreFleetParts) {
        this.harnesses = parts.harnesses;
        this.sessions = parts.sessions;
        this.path = parts.path ?? hcCoreSocketPath();
        this.eventsTiming = parts.eventsTiming;
        this.clock = parts.clock ?? SYSTEM_CLOCK;
        this.timers = parts.timers ?? SYSTEM_TIMERS;
        this.link = new CoreLink(parts.linkTiming === undefined ? { path: this.path } : { path: this.path, timing: parts.linkTiming });
        this.roster = new HcCoreRoster(parts.sessions);
    }

    private async load(): Promise<Unknown | null> {
        const since = this.roster.revision;
        const listing = await new CoreTerminals(this.link).list();
        if (listing.kind === 'unknown') {
            return unknownOfCore(listing);
        }
        this.roster.loadIfCurrent(since, listing.terminals);
        this.watch.update(this.roster.remoteLanes());
        this.phase = 'warm';
        return null;
    }

    private async current(): Promise<Unknown | null> {
        return this.phase === 'warm' ? null : this.load();
    }

    private async seen(pane: SessionKey): Promise<HcSeenResult> {
        const failed = await this.current();
        return failed ?? { kind: 'seen', terminal: isRemoteLane(pane) === 'present' ? null : this.roster.terminal(pane) };
    }

    remoteLanes(): readonly SeenLane[] {
        return this.roster.remoteLanes();
    }

    onRemoteChange(listener: RemoteChange): void {
        this.watch.listen(listener);
    }

    remoteGui(): RemoteGui {
        return new HcCoreRemoteGui(this.link);
    }

    async sessionOf(pane: SessionKey): Promise<SessionId | null | Unknown> {
        const found = await this.seen(pane);
        if (found.kind !== 'seen') {
            return found;
        }
        return found.terminal === null ? null : this.sessions(found.terminal);
    }

    async snapshot(): Promise<FleetSnapshotResult> {
        const failed = await this.load();
        if (failed !== null) {
            return failed;
        }
        return { kind: 'snapshot', seen: { focusedTab: null, lanes: this.roster.lanes(), panes: this.roster.panes().map((pane) => textOf(pane)), columns: [], widths: new Map() }, focusedTab: null, paneTokens: new Map() };
    }

    private async pump(events: CoreEvents, queue: AsyncQueue<FleetFrame>): Promise<void> {
        const own = new HcCoreRoster(this.sessions);
        for await (const feed of events.feed) {
            this.roster.fold(feed);
            this.watch.update(this.roster.remoteLanes());
            for (const frame of own.fold(feed)) {
                queue.push(frame);
            }
        }
        queue.end();
        this.streams.delete(events);
    }

    subscribe(): Promise<FleetStreamResult> {
        if (this.life === 'shut') {
            return Promise.resolve(unknown({ why: 'unreachable', detail: causeOf(must(parseText(HC_SHUT))) }));
        }
        const queue = new AsyncQueue<FleetFrame>();
        const events = new CoreEvents(this.eventsTiming === undefined ? { path: this.path } : { path: this.path, timing: this.eventsTiming });
        this.streams.add(events);
        events.start();
        void this.pump(events, queue);
        const close = (): void => { void events.close(); queue.end(); this.streams.delete(events); };
        return Promise.resolve({ kind: 'stream', stream: { frames: () => queue, close } });
    }

    async shutdown(): Promise<Done> {
        this.life = 'shut';
        const open = [...this.streams];
        this.streams.clear();
        await Promise.all(open.map((events) => events.close()));
        await this.link.close();
        return { kind: 'done' };
    }

    layout(tab: ScopeId): Promise<ColumnLayoutResult> {
        return Promise.resolve(unknown({ why: 'not-found', what: textOf(`the layout of ${tab}`) }));
    }

    open(): Promise<OpenResult> {
        return Promise.resolve(unknown({ why: 'unreachable', detail: causeOf(must(parseText(HC_NO_COLUMN))) }));
    }

    resize(): Promise<Done> {
        return Promise.resolve({ kind: 'done' });
    }

    close(): Promise<Done> {
        return Promise.resolve({ kind: 'done' });
    }

    closeEvery(): Promise<ClosedEvery> {
        return Promise.resolve({ kind: 'closed', closed: ZERO, failed: ZERO });
    }

    available(): Promise<HarnessList> {
        return this.harnesses.available();
    }

    async readScreen(pane: SessionKey, lines: Count): Promise<ScreenOutcome> {
        if (isRemoteLane(pane) === 'present') {
            return unknown({ why: 'not-found', what: textOf(`the screen of ${pane}, a lane on another machine`) });
        }
        const answer = await this.link.call(HC_READ_METHOD, must(parseHcParams({ terminal: pane, lines: ZERO })), HC_CALL_TIMEOUT);
        if (answer.kind === 'unknown') {
            return unknownOfCore(answer);
        }
        const screen = parseHcScreen(answer.value);
        if (screen.kind === 'err') {
            return unknown({ why: 'unreadable', detail: causeOf(must(parseText(HC_ODD_SCREEN))) });
        }
        const trimmed = lastLines(screen.value.text, must(parseCoreCount(lines)));
        this.screens = must(parseCount(this.screens + 1));
        return { kind: 'screen', text: textOf(trimmed.text), revision: this.screens, truncated: trimmed.truncated ? 'present' : 'absent' };
    }

    report(pane: SessionKey, tokens: LaneTokenMap, ttlMs: Milliseconds): Promise<Done> {
        const held = new Map(this.leases.get(pane));
        const expires = instant(this.clock.now() + Number(ttlMs));
        for (const [name, value] of tokens) {
            if (!name.startsWith(HC_LEASE_PREFIX)) { continue; }
            if (value === null) { held.delete(name); } else { held.set(name, { value, expires }); }
        }
        this.leases.set(pane, held);
        return Promise.resolve({ kind: 'done' });
    }

    read(pane: SessionKey): Promise<PaneTokensResult> {
        const live = new Map<Text, Text>();
        for (const [name, held] of this.leases.get(pane) ?? []) {
            if (held.expires > this.clock.now()) { live.set(textOf(name), textOf(held.value)); }
        }
        return Promise.resolve({ kind: 'tokens', tokens: live });
    }

    reportWorkspace(): Promise<Done> {
        return Promise.resolve({ kind: 'done' });
    }

    workspaces(): Promise<WorkspaceList> {
        return Promise.resolve({ kind: 'workspaces', ids: [...new Set(this.roster.lanes().map((lane) => uncheckedWorkspaceId(lane.workspaceId)))] });
    }

    notify(): Promise<Notice> {
        return Promise.resolve(unknown({ why: 'unreachable', detail: causeOf(must(parseText(HC_NO_NOTICE))) }));
    }

    agents(): HcCoreAgents {
        return new HcCoreAgents((pane) => this.seen(pane), this.link, (wait): Promise<void> => this.timers.sleep(wait));
    }
}
