import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { must, parseDuration, parseInstant, parseNonEmptyText, parseText, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { DaemonBus } from '#src/adapters/api/bus.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import type { DaemonCore } from '#src/daemon/wired.ts';
import { holderOf, newIdOf } from '#src/daemon/wired.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import { isUuid7 } from '#src/wire/api/index.ts';
import { parseRecapHostName } from '#src/ports/recap-host.ts';
import { FAKE_COMPACTION_ID, FAKE_HANDOFF_ID, FAKE_PANE, FAKE_TAB } from './fakes/daemon-commands.ts';

const AT: Instant = must(parseInstant(1_700_000_000_000));
const text = (value: string): Text => must(parseText(value));
const host = must(parseRecapHostName('terminal'));

const lines: NonEmptyText[] = [];
const deps = (): CommandDeps => ({
    wired: holderOf().wired,
    daemon: {} as DaemonCore,
    bus: new DaemonBus(() => AT),
    newId: newIdOf,
    now: () => AT,
    log: (line) => { lines.push(line); },
});

const CALLS: Readonly<Record<keyof DaemonApiPort, (port: DaemonApiPort) => Promise<unknown>>> = {
    refresh: (port) => port.refresh(FAKE_TAB),
    toggleColumn: (port) => port.toggleColumn('all'),
    compact: (port) => port.compact({ tab: FAKE_TAB, pane: null, note: null, origin: 'operator' }),
    curate: (port) => port.curate(FAKE_TAB, 'facts-on-hand'),
    handoff: (port) => port.handoff({ tab: FAKE_TAB, from: FAKE_PANE, to: FAKE_PANE, note: null, isRefreshFirst: NO, closed: null }),
    answerNeed: (port) => port.answerNeed(FAKE_TAB, must(parseNonEmptyText('need-1'))),
    replyToNeed: (port) => port.replyToNeed({ tab: FAKE_TAB, need: must(parseNonEmptyText('need-1')), pane: FAKE_PANE, text: text('yes') }),
    saveSettings: (port) => port.saveSettings(new Map()),
    changeHost: (port) => port.changeHost(host, { isOn: null, socket: null }),
    restart: (port) => port.restart(),
    openView: (port) => port.openView(FAKE_TAB),
    openSettingsEditor: (port) => port.openSettingsEditor(null),
    daemon: (port) => port.daemon(),
    hosts: (port) => port.hosts(),
    settings: (port) => port.settings(),
    compaction: (port) => port.compaction(FAKE_COMPACTION_ID),
    handoffById: (port) => port.handoffById(FAKE_HANDOFF_ID, must(parseDuration(0)), new AbortController().signal),
    closedLanes: (port) => port.closedLanes(FAKE_TAB),
    previewCompaction: (port) => port.previewCompaction({ tab: FAKE_TAB, pane: null, note: null, origin: 'operator' }),
    previewHandoff: (port) => port.previewHandoff({ tab: FAKE_TAB, from: FAKE_PANE, to: null, note: null, closed: null }),
};

const FILLED: ReadonlySet<string> = new Set(['refresh', 'toggleColumn', 'compact', 'curate', 'handoff', 'answerNeed', 'replyToNeed', 'saveSettings', 'changeHost', 'restart', 'openView', 'compaction', 'handoffById', 'closedLanes', 'previewCompaction', 'previewHandoff', 'settings', 'openSettingsEditor', 'daemon', 'hosts']);

describe('daemon command stubs', () => {
    test('daemonCommands gives every key of DaemonApiPort', () => {
        const port = daemonCommands(deps());
        assert.deepEqual(Object.keys(port).toSorted(), Object.keys(CALLS).toSorted());
        for (const key of Object.keys(CALLS)) {
            assert.equal(typeof (port as unknown as Record<string, unknown>)[key], 'function');
        }
    });

    test('every member no package has filled yet answers kind unknown', async () => {
        const port = daemonCommands(deps());
        for (const [name, call] of Object.entries(CALLS).filter(([key]) => !FILLED.has(key))) {
            const answer = await call(port);
            assert.equal((answer as { kind: string }).kind, 'unknown', name);
        }
        assert.deepEqual(lines, []);
    });

    test('an unwired holder refuses to give Wired before the daemon holds one', () => {
        assert.throws(() => holderOf().wired(), /before the daemon was wired/u);
    });

    test('newId gives a fresh UUIDv7 each time, in order', () => {
        const ids = Array.from({ length: 50 }, newIdOf);
        for (const id of ids) {
            assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
            assert.equal(isUuid7(id), true);
        }
        assert.equal(new Set(ids).size, ids.length);
        assert.deepEqual(ids, ids.toSorted());
    });
});
