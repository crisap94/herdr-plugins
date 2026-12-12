import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { must, parseNonEmptyText, parseText } from '@stateforge-labs/session-ledger';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { CommandName } from '#src/wire/api/index.ts';
import { API_PREFIX, DESKTOP_WORDS, ERROR_ROWS, FEATURES, LEGACY_ROUTES, RESTART_ENVS, ROUTES, TERMINAL_WORDS, appliesOnOf, errorJson, errorRow, isUuid7 } from '#src/wire/api/index.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { FAKE_COMPACTION_ID, FAKE_HANDOFF_ID, FAKE_PANE, FAKE_TAB, fakeDaemonCommands, type CommandKey } from './fakes/daemon-commands.ts';

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const portKeysAreCommandNames: Same<keyof DaemonApiPort, CommandName> = true;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = readFileSync(join(ROOT, 'schema', 'daemon-api.v1.openapi.yaml'), 'utf8');
const document: { readonly paths: Readonly<Record<string, Readonly<Record<string, unknown>>>> } = Bun.YAML.parse(spec) as never;
const METHODS = new Set(['get', 'post', 'patch', 'delete', 'put']);

function specOperations(): readonly string[] {
    return Object.entries(document.paths).flatMap(([path, item]) => Object.keys(item).filter((key) => METHODS.has(key)).map((method) => `${method.toUpperCase()} ${path}`));
}

function specErrors(): readonly string[] {
    const found = new Set<string>();
    for (const each of spec.matchAll(/`(\d{6})` \| `([a-z-]+)`/gu)) {
        found.add(`${each[1]} ${each[2]}`);
    }
    for (const each of spec.matchAll(/\b([1-5]\d{5}) ([a-z]+(?:-[a-z]+)*)\b/gu)) {
        found.add(`${each[1]} ${each[2]}`);
    }
    return [...found];
}

describe('the wire contract against the OpenAPI copy', () => {
    test('every method and path of the spec is a route row, and the reverse', () => {
        const rows = ROUTES.map((route) => `${route.method} ${route.path}`);
        assert.deepEqual(specOperations().toSorted(), rows.toSorted());
        assert.equal(ROUTES.length, 27);
    });

    test('every error word of the spec is an error row, and the reverse', () => {
        const rows = ERROR_ROWS.map((row) => `${row.code} ${row.error}`);
        assert.deepEqual(specErrors().toSorted(), rows.toSorted());
    });

    test('error codes are status times 1000 plus a case number, and unique', () => {
        assert.equal(new Set(ERROR_ROWS.map((row) => row.code)).size, ERROR_ROWS.length);
        assert.equal(new Set(ERROR_ROWS.map((row) => row.error)).size, ERROR_ROWS.length);
        for (const row of ERROR_ROWS) {
            assert.equal(Math.floor(row.code / 1000), row.status);
            assert.ok(row.code % 1000 > 0);
        }
    });

    test('errorRow and errorJson read the table', () => {
        assert.equal(errorRow('unknown-pane').code, 404003);
        assert.deepEqual(errorJson('validation', 'bad', { tab: ['missing'] }), { code: 400001, error: 'validation', message: 'bad', detail: { tab: ['missing'] } });
        assert.deepEqual(errorJson('internal', 'oops'), { code: 500001, error: 'internal', message: 'oops' });
    });
});

describe('the route table', () => {
    test('paths start with the prefix, ids are unique and flags sit on the right rows', () => {
        assert.equal(new Set(ROUTES.map((route) => route.id)).size, 27);
        for (const route of ROUTES) {
            assert.equal(route.path.startsWith(API_PREFIX), true);
            assert.equal(route.path.endsWith('/'), true);
        }
        assert.deepEqual(ROUTES.filter((route) => route.isOpen).map((route) => route.id), ['health']);
        assert.deepEqual(ROUTES.filter((route) => route.isHeld).map((route) => route.id), ['handoffs.get', 'events.list']);
        assert.deepEqual(ROUTES.filter((route) => route.isIdempotent).map((route) => route.id), ['needs.reply', 'compactions.create', 'handoffs.create']);
    });

    test('every feature is served by some row and every row feature is listed', () => {
        for (const feature of FEATURES) {
            assert.equal(ROUTES.some((route) => route.feature === feature), true);
        }
        for (const route of ROUTES) {
            assert.equal(route.feature === null ? route.id === 'health' : FEATURES.includes(route.feature), true);
        }
    });

    test('every command but curate is behind a route, and a route names a command or none', () => {
        const named = new Set(ROUTES.flatMap((route) => (route.command === null ? [] : [route.command])));
        const names: readonly CommandName[] = ['refresh', 'toggleColumn', 'compact', 'handoff', 'answerNeed', 'replyToNeed', 'saveSettings', 'changeHost', 'restart', 'openView', 'openSettingsEditor', 'daemon', 'hosts', 'settings', 'compaction', 'handoffById', 'closedLanes', 'previewCompaction', 'previewHandoff'];
        for (const name of names) {
            assert.equal(named.has(name), true);
        }
        assert.equal(named.has('curate'), false);
    });

    test('the legacy rows are the 14 pairs of today and each target exists', () => {
        assert.equal(LEGACY_ROUTES.length, 14);
        const ids = new Set(ROUTES.map((route) => route.id));
        for (const legacy of LEGACY_ROUTES) {
            assert.equal(ids.has(legacy.target), true);
        }
        assert.equal(new Set(LEGACY_ROUTES.map((legacy) => `${legacy.method} ${legacy.path}`)).size, 14);
    });
});

describe('the word table, settings and ids', () => {
    test('every word of the terminal and desktop commands is legacy, local or api, as its package flipped it', () => {
        assert.deepEqual(Object.keys(TERMINAL_WORDS).toSorted(), ['autocompact', 'backend', 'column', 'columns', 'compact', 'configure', 'ensure', 'eval', 'handoff', 'hooks', 'import-sessions', 'mcp', 'pane', 'refresh', 'rollback', 'show', 'start', 'startup', 'status', 'stop', 'toggle']);
        assert.deepEqual(Object.keys(DESKTOP_WORDS).toSorted(), ['doc', 'ensure', 'refresh', 'settings', 'start', 'status', 'stop']);
        const local = new Set(['autocompact', 'eval', 'hooks', 'import-sessions', 'mcp', 'pane', 'rollback']);
        const api = new Set(['backend', 'column', 'columns', 'compact', 'configure', 'ensure', 'handoff', 'refresh', 'show', 'start', 'startup', 'status', 'stop', 'toggle']);
        const kindOf = (word: string): string => {
            if (local.has(word)) { return 'local'; }
            return api.has(word) ? 'api' : 'legacy';
        };
        for (const [word, route] of Object.entries(TERMINAL_WORDS)) {
            assert.equal(route.kind, kindOf(word), word);
        }
        const desktopApi = new Set(['doc', 'ensure', 'refresh', 'settings', 'start', 'status', 'stop']);
        for (const [word, route] of Object.entries(DESKTOP_WORDS)) {
            assert.equal(route.kind, desktopApi.has(word) ? 'api' : 'legacy', word);
        }
    });

    test('RESTART_ENVS holds only keys of config.example.env and the agent tools', () => {
        const example = readFileSync(join(ROOT, 'config.example.env'), 'utf8');
        for (const env of RESTART_ENVS) {
            assert.ok(example.includes(`${env}=`));
            assert.equal(appliesOnOf(env), 'restart');
        }
        assert.ok(RESTART_ENVS.includes('TAB_RECAP_AGENT_TOOLS'));
        assert.equal(appliesOnOf('TAB_RECAP_LOCALE'), 'now');
        assert.equal(appliesOnOf('TAB_RECAP_HOOKS_FEED'), 'now');
    });

    test('isUuid7 accepts a version 7 id only', () => {
        assert.equal(isUuid7('0193a000-0000-7000-8000-000000000001'), true);
        assert.equal(isUuid7('0193a000-0000-4000-8000-000000000001'), false);
        assert.equal(isUuid7('nope'), false);
    });
});

const refused = async (): ReturnType<DaemonApiPort['refresh']> => ({ kind: 'refused', reason: 'unknown-tab', detail: null });

describe('the daemon command port and its fake', () => {
    test('the port keys are the command names', () => {
        assert.equal(portKeysAreCommandNames, true);
    });

    test('every member answers ok by default and records its call', async () => {
        const fake = fakeDaemonCommands();
        const gone = new AbortController().signal;
        const answers = await Promise.all([
            fake.refresh(FAKE_TAB), fake.toggleColumn('all'), fake.curate(FAKE_TAB, 'facts-on-hand'), fake.restart(), fake.openView(FAKE_TAB), fake.openSettingsEditor(null),
            fake.daemon(), fake.hosts(), fake.settings(), fake.compaction(FAKE_COMPACTION_ID), fake.handoffById(FAKE_HANDOFF_ID, null, gone), fake.closedLanes(FAKE_TAB),
            fake.answerNeed(FAKE_TAB, must(parseNonEmptyText('need-1'))),
            fake.compact({ tab: FAKE_TAB, pane: null, note: null, origin: 'operator' }),
            fake.handoff({ tab: FAKE_TAB, from: FAKE_PANE, to: FAKE_PANE, note: null, isRefreshFirst: NO, closed: null }),
            fake.replyToNeed({ tab: FAKE_TAB, need: must(parseNonEmptyText('need-1')), pane: FAKE_PANE, text: must(parseText('hi')) }),
            fake.saveSettings(new Map()),
            fake.changeHost('terminal', { isOn: YES, socket: null }),
            fake.previewCompaction({ tab: FAKE_TAB, pane: null, note: null, origin: 'operator' }),
            fake.previewHandoff({ tab: FAKE_TAB, from: FAKE_PANE, to: null, note: null, closed: null }),
        ]);
        for (const answer of answers) {
            assert.equal(answer.kind, 'ok');
        }
        assert.equal(fake.calls.length, 20);
        assert.deepEqual(fake.callsOf('refresh')[0]?.args, [FAKE_TAB]);
    });

    test('answer replaces one member, and seed replaces it at the start', async () => {
        const seeded = fakeDaemonCommands({ refresh: refused });
        assert.equal((await seeded.refresh(FAKE_TAB)).kind, 'refused');
        const fake = fakeDaemonCommands();
        fake.answer('refresh', refused);
        assert.equal((await fake.refresh(FAKE_TAB)).kind, 'refused');
        assert.equal((await fake.openView(FAKE_TAB)).kind, 'ok');
        const keys: readonly CommandKey[] = ['refresh', 'openView'];
        assert.deepEqual(keys.map((key) => fake.callsOf(key).length), [1, 1]);
        assert.notEqual(FAKE_PANE, undefined);
    });
});
