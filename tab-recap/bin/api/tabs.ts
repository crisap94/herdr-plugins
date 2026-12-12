import { homedir } from 'node:os';
import { join } from 'node:path';
import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import { messagesOf } from '#src/daemon/config.ts';
import { installOf } from '#src/host/install.mjs';
import { USAGE_EXIT } from '#src/recap/domain/handoff-outcome.ts';
import type { ApiAnswer, ApiClient, Feature } from '#src/wire/api/index.ts';
import type { Messages } from '#src/i18n/index.ts';
import { currentTab, type CliEnv } from '../cli-ports.ts';
import { NOT_RUNNING, withFallback } from './fallback.ts';
import type { ExitCode, FallbackIo, GroupCall, GroupRun, PathResult } from './fallback.ts';

export type Printer = (line: string) => void;

export interface TabsWorld {
    readonly env: CliEnv;
    readonly messages: Messages['cli'];
    readonly sleep: (ms: number) => Promise<unknown>;
    readonly backendCommand: string;
    readonly holder: () => Promise<boolean>;
    readonly waited: () => void;
}

interface Printing extends FallbackIo {
    readonly out: Printer;
}

const OK = 0;
const FAILED = 1;
const NOT_COVERED = 3;

const isPrinting = (io: FallbackIo): io is Printing => 'out' in io && typeof io.out === 'function';

export const printerOf = (io: FallbackIo): Printer => (isPrinting(io) ? io.out : (line): void => { console.log(line); });

const downWhy = (answer: ApiAnswer<unknown>): 'no-daemon' | 'starting' | 'dropped' | null => {
    if (answer.kind === 'down') { return answer.why; }
    return answer.kind === 'refused' && answer.body.error === 'daemon-stopping' ? 'starting' : null;
};

export function resultOf<T>(answer: ApiAnswer<T>, then: (body: T) => ExitCode): PathResult {
    const down = downWhy(answer);
    if (down !== null) { return { kind: 'down', why: down }; }
    if (answer.kind === 'refused') { return { kind: 'refused', probe: { status: answer.status, error: answer.body.error } }; }
    return answer.kind === 'ok' ? { kind: 'done', code: then(answer.body) } : { kind: 'down', why: 'dropped' };
}

async function holderAlive(cli: GroupCall['cli'], env: CliEnv): Promise<boolean> {
    const [{ Pidfile }, { SYSTEM_PROCESS_TABLE }, { fsPathOf }, { locationsOf }, { desktopRootsOf }] = await Promise.all([import('#src/adapters/os/pidfile.ts'), import('#src/adapters/os/process-table.ts'), import('#src/recap/domain/fs-path.ts'), import('./connect.ts'), import('../desktop-roots.ts')]);
    const roots = desktopRootsOf(env, () => locationsOf(env, homedir()).stateDir);
    const states: readonly string[] = cli === 'terminal' ? [locationsOf(env, homedir()).stateDir] : [roots.root, roots.state];
    return states.some((state) => new Pidfile(fsPathOf(state), { table: SYSTEM_PROCESS_TABLE }).alive() !== null);
}

export const systemTabsWorld = (cli: GroupCall['cli']): TabsWorld => ({
    env: process.env,
    messages: messagesOf().cli,
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    backendCommand: join(installOf().root, 'bin', 'tab-recap.mjs'),
    holder: () => holderAlive(cli, process.env),
    waited: () => { process.env['TAB_RECAP_OPEN_DELAY_MS'] = '0'; },
});

export const textOf = (value: string): Text => must(parseText(value));

const post = (client: ApiClient, id: 'tabs.refresh' | 'tabs.openView' | 'columns.toggle' | 'columns.toggleAll', tab: string): Promise<ApiAnswer<unknown>> => client.call(id, id === 'columns.toggleAll' ? {} : { tab }, { body: {} });

async function through(call: GroupCall, world: TabsWorld, feature: Feature, path: (client: ApiClient) => Promise<PathResult>): Promise<ExitCode> {
    const state = { reached: false };
    const io: FallbackIo = { ...call.io, connect: async () => { const found = await call.io.connect(); state.reached = found !== null; return found; } };
    const previous = async (): Promise<ExitCode> => {
        if (state.reached || await world.holder()) { return call.legacy(); }
        call.io.err(NOT_RUNNING);
        return FAILED;
    };
    return withFallback(io, feature, path, previous, 'local');
}

function unknownTab(call: GroupCall, world: TabsWorld, code: ExitCode): ExitCode {
    call.io.err(`tab-recap: ${code} — ${world.messages.tabUnknown}`);
    return code;
}

async function refresh(call: GroupCall, world: TabsWorld, tab: string): Promise<ExitCode> {
    const out = printerOf(call.io);
    return through(call, world, 'tabs', async (client) => resultOf(await post(client, 'tabs.refresh', tab), () => { out(`tab-recap: ${world.messages.requested(textOf(tab))}`); return OK; }));
}

function show(call: GroupCall, world: TabsWorld, tab: string): Promise<ExitCode> {
    return through(call, world, 'tabs', async (client) => resultOf(await post(client, 'tabs.openView', tab), () => OK));
}

function column(call: GroupCall, world: TabsWorld, tab: string | null): Promise<ExitCode> {
    const out = printerOf(call.io);
    const line = tab === null ? world.messages.columnsToggled : world.messages.columnToggled(textOf(tab));
    return through(call, world, 'columns', async (client) => resultOf(await post(client, tab === null ? 'columns.toggleAll' : 'columns.toggle', tab ?? ''), () => { out(`tab-recap: ${line}`); return OK; }));
}

function configure(call: GroupCall, world: TabsWorld): Promise<ExitCode> {
    const tab = currentTab(world.env);
    return through(call, world, 'settings', async (client) => {
        await world.sleep(Number(world.env['TAB_RECAP_OPEN_DELAY_MS'] ?? 0) || 0);
        world.waited();
        const answer = await client.call('settings.openEditor', {}, { body: tab === null ? {} : { tab } });
        if (answer.kind === 'refused' && answer.body.error === 'setup-busy') {
            call.io.err(`tab-recap: ${world.messages.setupBusy(textOf(`${world.backendCommand} backend`))}`);
            return { kind: 'done', code: FAILED };
        }
        return resultOf(answer, () => OK);
    });
}

function document(call: GroupCall, world: TabsWorld, tab: string): Promise<ExitCode> {
    const out = printerOf(call.io);
    return through(call, world, 'tabs', async (client) => {
        const answer = await client.call('tabs.get', { tab });
        if (answer.kind === 'refused' && answer.body.error === 'unknown-tab') {
            call.io.err(`tab-recap: 1 — no recap for ${tab}`);
            return { kind: 'done', code: FAILED };
        }
        return resultOf(answer, (body) => { out(JSON.stringify(body)); return OK; });
    });
}

function terminalWord(call: GroupCall, world: TabsWorld): Promise<ExitCode> | ExitCode {
    if (call.word === 'columns') { return column(call, world, null); }
    if (call.word === 'configure') { return configure(call, world); }
    const tab = currentTab(world.env);
    if (tab === null) { return unknownTab(call, world, NOT_COVERED); }
    if (call.word === 'show') { return show(call, world, tab); }
    return call.word === 'column' ? column(call, world, tab) : refresh(call, world, tab);
}

function desktopWord(call: GroupCall, world: TabsWorld): Promise<ExitCode> | ExitCode {
    const tab = call.argv[1];
    if (tab === undefined) { return unknownTab(call, world, USAGE_EXIT); }
    return call.word === 'doc' ? document(call, world, tab) : refresh(call, world, tab);
}

export const tabsRun = (world: (cli: GroupCall['cli']) => TabsWorld): GroupRun => async (call) => (call.cli === 'terminal' ? terminalWord(call, world('terminal')) : desktopWord(call, world('desktop')));

export const run: GroupRun = tabsRun(systemTabsWorld);
