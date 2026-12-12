import { duration, instant, must, textOf, type Instant } from '@stateforge-labs/session-ledger';
import { modelListFileIn, startModelRefresh } from './model-lists.ts';
import type { FlushTab } from '#src/ports/frontend.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { stageHosts, storeHostOf } from './hosts.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { stopAskOf, type StopAsk } from '#src/adapters/os/stop-request.ts';
import { handoffRestartOf, pollHandoffs, pruneHandoffAnswers } from './handoff.ts';
import { withdrawAsked } from '#src/recap/application/handoff-exchange.ts';
import type { Board } from '#src/recap/domain/board.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { SLOT_TABLE } from './slot-table.ts';
import { contextOf, parseRoot, parseSwitch, parseVersion, startSlots, type Slots, type SlotKey, type Switch, type Version } from './slots.ts';
import { failureLog, killDaemon, stopDaemon, type StopParts } from './daemon-stop.ts';
import { aliasOf, blockOf, desktopEndpoint, followHosts, hostNamesOf, LiveFile, openedFor, serveHosts, terminalOf, wantedHosts, type Booting, type Opened } from './state.ts';
import { bindAutocompact, candidateOf, candidatesOf } from './autocompact.ts';
import { bindViewCommands } from './slots/view.ts';
import { settingGetOf } from './config.ts';
import { curated } from './curate.ts';
import { forgetClosedTabs } from './retention.ts';
import { restartAnswers } from '#src/recap/application/ask-restart.ts';
import { REGISTRY } from '#src/recap/domain/token-registry.ts';
import { ASK_KEEP_MS, CHECKPOINT_EVERY, REQUEST_POLL_MS, RESYNC_MS, RETENTION_EVERY } from './timing.ts';
import { claudeHomeOf, wire, type DaemonDeps, type ExitCode, type Logger } from './daemon-deps.ts';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { BUS_RING } from '#src/adapters/api/constants.ts';
import { apiLinkOf, type ApiLink } from '#src/adapters/desktop/frontend.ts';
import { DETACHED_TIMERS } from '#src/ports/timers.ts';
import { startDaemonApi } from './daemon-api.ts';
import { daemonCommands } from './commands/index.ts';
import { holderOf, newIdOf, type DaemonCore, type Wired } from './wired.ts';

export type { DaemonDeps, ExitCode } from './daemon-deps.ts';

function versionOf(): Version | null { const version = codeVersion(); return version === null ? null : parseVersion(version); }

function poll({ pidfile, log }: DaemonCore, wired: Wired): void {
    const { store, router, storeHost, compaction, engine, laneTokens, answers, events, handoffs, alias } = wired;
    pidfile.beat();
    alias?.beat();
    laneTokens.tick();
    answers.tick();
    events.tick();
    store.requests.takeRequests().forEach((tab) => { router.pushTo(store.tabHosts.ownerOf(tab) ?? storeHost, { kind: 'requested', tab }); });
    for (const asked of store.requests.takeCompactions()) {
        void failureLog(log, textOf(`compaction ${asked.tab}`), compaction.run(asked));
    }
    pollHandoffs({ runner: handoffs, requests: store.requests, log });
    for (const tab of store.requests.takeCurations()) {
        void failureLog(log, textOf(`curator ${tab}`), curated(engine, tab, log));
    }
    for (const asked of store.requests.takeVisibility()) {
        router.pushTo('terminal', { kind: 'visibility', target: asked.target === 'all' ? 'all' : { tab: must(parseTabId(asked.target)) }, hidden: asked.visibility === 'toggle' ? 'toggle' : asked.visibility === 'hidden' });
    }
}

function staged(daemon: DaemonCore, at: Booting, opened: Opened, link: ApiLink): Wired {
    const { deps, log } = daemon;
    const flushing: { run: FlushTab | null } = { run: null };
    const flush: FlushTab = (tab, why) => flushing.run === null ? Promise.resolve() : flushing.run(tab, why);
    const names = hostNamesOf(deps.env, deps.config, log);
    const stage = stageHosts(opened.store, { names, storeHost: at.storeHost, timers: deps.timers });
    const shared = wire({ deps, root: at.root, router: stage.router, store: stage.shared, storeHost: at.storeHost, log });
    const hosts = stage.hosts({ root: at.root, informerFor: shared.informerFor, log, flush, desktop: desktopEndpoint(opened), api: link, time: deps.desktopTimers === undefined ? { clock: deps.clock } : { clock: deps.clock, timers: deps.desktopTimers }, ...terminalOf(opened) });
    opened.frontend.bindRouter(stage.router);
    flushing.run = (tab, why): Promise<void> => shared.recaps.flush(tab, why);
    const live = new LiveFile(at, opened.sockets);
    live.write(hosts);
    const held = holderOf();
    const commands = daemonCommands({ wired: held.wired, daemon, bus: link.bus, newId: newIdOf, now: () => deps.clock.now(), log });
    const wired: Wired = { ...shared, hosts, wanted: (): readonly RecapHostName[] => wantedHosts(at, names), alias: aliasOf(at), live, daemonBus: link.bus, commands };
    held.hold(wired);
    shared.answers.useCommands(commands);
    bindAutocompact(shared.autocompact, commands);
    bindViewCommands(shared.store, commands);
    return wired;
}

function tick(daemon: DaemonCore, wired: Wired, slots: () => Slots | null): () => void {
    const { store, router, events, sweep, retention, worktrees, backends } = wired;
    const { log, deps } = daemon;
    let ticks = 0;
    return (): void => {
        ticks += 1;
        if (ticks % CHECKPOINT_EVERY === 0) {
            store.checkpoint();
        }
        if (ticks % RETENTION_EVERY === 1) {
            forgetClosedTabs(store, log);
        }
        router.running().forEach((each) => { each.live.informer.tick(); });
        store.asks.prune(instant(deps.clock.now() - ASK_KEEP_MS));
        pruneHandoffAnswers({ answers: store.handoffs, now: () => deps.clock.now() });
        events.prune(deps.clock.now());
        sweep.tick();
        retention.tick();
        worktrees.registry.tick(router.current);
        worktrees.perf.tick();
        slots()?.tick();
        void backends.refresh();
    };
}

function restarted({ deps, log }: DaemonCore, wired: Wired): void {
    const { store, fleet, handoffs } = wired;
    const count = restartAnswers({
        exchanges: REGISTRY.exchanges, ledger: store.asks, requests: store.requests, compactions: store.compactions, tokens: fleet,
        enabled: () => deps.config.herdrEventsPresence(), local: (ask): void => { log(textOf(`ask ${ask.id} from ${ask.requester}: interrupted, no local flow answers yet`)); },
        handoff: handoffRestartOf(handoffs), withdraw: (ask): void => { withdrawAsked(store.requests, ask); },
        log, now: () => deps.clock.now(), restartedWhy: textOf(deps.config.messagesOf().compaction.stage.restarted),
    });
    if (count > 0) { log(textOf(`${count} compaction(s) were in progress when the daemon stopped: not confirmed`)); }
}

const stamped = (deps: DaemonDeps): Logger => (line) => { deps.log(textOf(`${new Date(deps.clock.now()).toISOString()} ${line}`)); };

function bootingOf(deps: DaemonDeps): Booting {
    const root = deps.config.stateDirectory();
    const pidfileAt = (folder: FsPath): Pidfile => new Pidfile(folder, { table: deps.processes, pause: deps.pause, now: () => deps.clock.now() });
    const storeHost = storeHostOf(hostNamesOf(deps.env, deps.config, () => undefined), deps.config.guiFrontend());
    return { root, pidfile: pidfileAt(fsPathOf(root)), storeHost, blocked: { value: blockOf(root) }, self: deps.self, clock: deps.clock, pidfileAt, sockets: deps.sockets, claudeHome: claudeHomeOf(deps.home) };
}

type StopCause = 'signal' | 'no-host';

const STOP_LINES = {
    signal: 'a tab-recap command asked for it',
    unasked: 'a stop signal that no tab-recap command sent, so a service manager may start the daemon again',
    'no-host': 'no host is switched on',
} as const;

const exitOf = (cause: StopCause, ask: StopAsk): ExitCode => (cause === 'signal' && ask === 'unasked' ? 1 : 0);

const guiOwnerOf = (at: Booting): Presence => (at.storeHost === 'terminal' && at.blocked.value === 'blocked' ? 'absent' : 'present');

function serving(daemon: DaemonCore, at: Booting, wired: Wired, link: ApiLink): Promise<ExitCode> {
    const { deps, log, pidfile } = daemon;
    const { hosts, alias, router, fleet, store, events, engine, recaps, transcripts, clock, viewers, statuses, ledger, preCompacts } = wired;
    let stopping: Presence = 'absent';
    const halted = (): Presence => stopping;
    let slots: Slots | null = null;
    const cancels: (() => void)[] = [];
    const parts: StopParts = { announce: () => events.daemon('daemon-stopping', textOf(codeVersion() ?? 'unknown')), hosts, slots: () => slots?.stop() ?? Promise.resolve(), flush: () => recaps.flushAll(), registry: wired.worktrees.registry, store, cancels, log };
    const stop = (cause: StopCause): void => {
        if (stopping === 'present') {
            return;
        }
        stopping = 'present';
        const code = exitOf(cause, stopAskOf(at.root, deps.self));
        log(textOf(`stopping: ${STOP_LINES[cause === 'signal' && code === 1 ? 'unasked' : cause]} (exit ${code})`));
        void stopDaemon(parts).finally(() => { alias?.releaseAlias(deps.self); pidfile.release(deps.self); log(textOf(`daemon ${deps.self} stopped`)); deps.exit(code); });
    };
    const noHost = (): void => { stop('no-host'); };
    const kill = (): void => {
        stopping = 'present';
        void killDaemon(parts);
    };
    cancels.push(deps.signals.onStop(() => { stop('signal'); }), deps.signals.onKill(kill));
    if (halted() === 'present') {
        return Promise.resolve(1);
    }
    cancels.push(startDaemonApi(wired, link, log, guiOwnerOf(at)).close);
    restarted(daemon, wired);
    cancels.push(deps.timers.every(duration(REQUEST_POLL_MS), () => { poll(daemon, wired); followHosts(wired, noHost); slots?.poll(); }));
    cancels.push(deps.timers.every(duration(RESYNC_MS), tick(daemon, wired, () => slots)));
    if (deps.models !== undefined) {
        cancels.push(startModelRefresh(deps.timers, deps.models, modelListFileIn(fsPathOf(at.root)), log));
    }
    return (async (): Promise<ExitCode> => {
        await wired.backends.refresh();
        const started = await startSlots(SLOT_TABLE, contextOf({ root: parseRoot(at.root), store, fleet, engine, recaps, transcripts, events, board: (): Board => router.current, observe: (observation): void => { router.push(observation); }, statuses, ledger, candidates: () => candidatesOf(router.current, log), consider: (candidate) => wired.autocompact.consider(candidate), clock, viewers, preCompacts, proposals: wired.proposals, claimIdle: (lane) => { const found = candidateOf(lane); return found === null ? 'declined' : wired.autocompact.claimIdle(found); }, log }, versionOf(), (key: SlotKey): Switch => parseSwitch(settingGetOf(deps.config)(key))));
        if (halted() === 'present') {
            await started.stop();
            return 0;
        }
        slots = started;
        log(textOf(`daemon ${deps.self} up, state in ${at.root}`));
        void events.daemon('daemon-started', textOf(codeVersion() ?? 'unknown'));
        return serveHosts(wired, noHost);
    })();
}

export async function runDaemon(deps: DaemonDeps): Promise<ExitCode> {
    const log = stamped(deps);
    const at = bootingOf(deps);
    const daemon: DaemonCore = { deps, log, pidfile: at.pidfile };
    const opened = await openedFor(at, log);
    if (typeof opened === 'number') {
        return opened;
    }
    const now = (): Instant => deps.clock.now();
    const link = apiLinkOf(new DaemonBus(now, BUS_RING, deps.desktopTimers ?? DETACHED_TIMERS), now);
    return serving(daemon, at, staged(daemon, at, opened, link), link);
}
