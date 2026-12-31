import { must, parseInstant, parseNonEmptyText, parseText, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort, CommandResult, ClosedLaneView, CompactionView, DaemonView, HandoffView, HostView, NeedView, OpenedView, SettingsView } from '#src/ports/daemon-commands.ts';
import { YES, NO } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCompactionId, parseHandoffId, parsePaneId, parseTabId, type CompactionId, type HandoffId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import { parsePid } from '#src/recap/domain/pid.ts';

export type CommandKey = keyof DaemonApiPort;
export interface FakeCall { readonly name: CommandKey; readonly args: readonly unknown[] }
export interface FakeDaemonCommands extends DaemonApiPort {
    readonly calls: FakeCall[];
    answer<K extends CommandKey>(name: K, impl: DaemonApiPort[K]): void;
    callsOf(name: CommandKey): readonly FakeCall[];
}

export const FAKE_TAB: ScopeId = must(parseTabId('tab-1'));
export const FAKE_PANE: SessionKey = must(parsePaneId('pane-1'));
export const FAKE_COMPACTION_ID: CompactionId = must(parseCompactionId('0193a000-0000-7000-8000-000000000001'));

function handoffIdOf(raw: string): HandoffId {
    const parsed = parseHandoffId(raw);
    if (parsed === null) {
        throw new Error(`not a handoff id: ${raw}`);
    }
    return parsed;
}

export const FAKE_HANDOFF_ID: HandoffId = handoffIdOf('hnd_01h455vb4pex5vsknk084sn02q');

const AT: Instant = must(parseInstant(1_700_000_000_000));
const text = (value: string): Text => must(parseText(value));
const named = (value: string): NonEmptyText => must(parseNonEmptyText(value));
const ok = <T>(value: T): CommandResult<T> => ({ kind: 'ok', value });

const compaction: CompactionView = { id: FAKE_COMPACTION_ID, tab: FAKE_TAB, pane: FAKE_PANE, origin: 'operator', stage: 'queued', reason: null, createdAt: AT, updatedAt: AT, text: text('queued') };
const handoff: HandoffView = { id: FAKE_HANDOFF_ID, tab: FAKE_TAB, from: FAKE_PANE, to: FAKE_PANE, state: 'queued', outcome: null, reason: null, createdAt: AT, updatedAt: AT, text: null };
const need: NeedView = { id: named('need-1'), tab: FAKE_TAB, isOpen: NO };
const opened: OpenedView = { tab: FAKE_TAB, isOpened: YES };
const closedLane: ClosedLaneView = { pane: FAKE_PANE, tab: FAKE_TAB, closedAt: AT };
const settings: SettingsView = { settings: [], effectiveLocale: text('en') };
const host: HostView = { id: 'terminal', isOn: YES, state: 'connected', socket: null, daemon: 'serving', text: text('terminal on') };
const daemon: DaemonView = { pid: must(parsePid(1)), plugin: text('0.0.0'), startedAt: AT, beatAt: AT, state: 'serving', slots: { hooks: 'on', view: 'on', roll: 'off', timing: 'on', agent: 'off' } };

const defaults = (): DaemonApiPort => ({
    refresh: async (tab) => ok({ tab, host: 'terminal', isQueued: YES }),
    toggleColumn: async (target) => ok({ tab: target === 'all' ? null : target, isColumnHidden: YES, text: text('hidden') }),
    compact: async () => ok({ compactions: [compaction], isAskingNote: NO, text: text('queued') }),
    curate: async (tab) => ok({ tab, outcome: 'ran' }),
    handoff: async () => ok(handoff),
    answerNeed: async () => ok(need),
    replyToNeed: async () => ok(need),
    saveSettings: async () => ok({ ...settings, saved: [], rejected: [], isRewriting: NO, isRestartNeeded: NO }),
    changeHost: async () => ok(host),
    restart: async () => ok(daemon),
    openView: async () => ok(opened),
    openSettingsEditor: async (tab) => ok({ tab, isOpened: YES }),
    daemon: async () => ok(daemon),
    hosts: async () => ok([host]),
    settings: async () => ok(settings),
    compaction: async () => ok(compaction),
    handoffById: async () => ok(handoff),
    closedLanes: async () => ok([closedLane]),
    previewCompaction: async () => ok({ tab: FAKE_TAB, pane: FAKE_PANE, laneKind: text('claude'), text: text('guidance') }),
    previewHandoff: async () => ok({ tab: FAKE_TAB, from: FAKE_PANE, to: FAKE_PANE, text: text('handoff'), info: null }),
});

const NAMES: readonly CommandKey[] = Object.keys(defaults()) as CommandKey[];

export function fakeDaemonCommands(seed: Partial<DaemonApiPort> = {}): FakeDaemonCommands {
    const members: Record<string, (...args: never[]) => unknown> = { ...defaults(), ...seed };
    const calls: FakeCall[] = [];
    const port = {} as Record<string, unknown>;
    for (const name of NAMES) {
        port[name] = (...args: unknown[]): unknown => {
            calls.push({ name, args });
            return (members[name] as (...inner: unknown[]) => unknown)(...args);
        };
    }
    port['calls'] = calls;
    port['answer'] = <K extends CommandKey>(name: K, impl: DaemonApiPort[K]): void => { members[name] = impl; };
    port['callsOf'] = (name: CommandKey): readonly FakeCall[] => calls.filter((call) => call.name === name);
    return port as unknown as FakeDaemonCommands;
}
