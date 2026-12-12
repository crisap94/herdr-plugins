import { homedir } from 'node:os';
import { must, parseDirectory, parseText, type Text } from '@stateforge-labs/session-ledger';
import { hcSocketOf, herdrSocketOf } from '#src/adapters/os/hosts-file.ts';
import { messagesOf, recapLanguageSource, systemConfig } from '#src/daemon/config.ts';
import { recapLanguageOfSetting } from '#src/i18n/index.ts';
import type { LanguageSource, Messages } from '#src/i18n/index.ts';
import { herdrConfigPathOf } from '#src/adapters/herdr/host-check.ts';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import type { ApiAnswer, ApiClient, HealthJson, HostChangeJson, HostJson, HostId, ListOf, OldHealthJson, SettingsJson } from '#src/wire/api/index.ts';
import { backendLine, blockedLine, languageLine, rollbackLine, statusHead, statusTail } from '../commands/status.ts';
import type { CliEnv } from '../cli-ports.ts';
import { desktopRootsOf } from '../desktop-roots.ts';
import { withFallback } from './fallback.ts';
import type { ExitCode, GroupCall, GroupRun, PathResult } from './fallback.ts';
import { printerOf, resultOf } from './tabs.ts';

export interface LifecycleWorld {
    readonly env: CliEnv;
    readonly messages: Messages['cli'];
    readonly locale: Messages['locale'];
    readonly stateDirectory: string;
    readonly head: () => readonly Text[];
    readonly tail: () => readonly Text[];
    readonly languageSource: () => LanguageSource;
}

const OK = 0;
const LOCAL = { whenDown: 'local', whenOlder: 'local' } as const;
const ENV_BACKEND = 'TAB_RECAP_BACKEND';
const ENV_LANGUAGE = 'TAB_RECAP_RECAP_LANG';

const herdrConfig = (): Text => herdrConfigPathOf(process.env, must(parseText(process.env['HOME'] ?? homedir())));

export interface Configured {
    readonly stateDirectory: () => string;
    readonly configDirectory: () => string;
}

export function lifecycleWorldOf(cli: GroupCall['cli'], env: CliEnv, config: Configured, messages: Messages): LifecycleWorld {
    const t = messages.cli;
    const state = cli === 'desktop' ? desktopRootsOf(env, config.stateDirectory).root : config.stateDirectory();
    return {
        env,
        messages: t,
        locale: messages.locale,
        stateDirectory: state,
        head: () => (cli === 'terminal' ? statusHead(t, herdrConfig()) : []),
        tail: () => (cli === 'terminal' ? statusTail(t, state, config.configDirectory()) : desktopTail(t, state)),
        languageSource: recapLanguageSource,
    };
}

export const systemLifecycleWorld = (cli: GroupCall['cli']): LifecycleWorld => lifecycleWorldOf(cli, process.env, systemConfig(), messagesOf());

function desktopTail(t: Messages['cli'], state: string): readonly Text[] {
    return [must(parseText(`${t.statusState} ${state}`)), rollbackLine(state, t)];
}

const hostOf = (call: GroupCall): HostId => (call.cli === 'terminal' ? 'terminal' : 'desktop');

const pidOf = (health: HealthJson | OldHealthJson | null): Pid | null => {
    if (health === null || !('pid' in health)) { return null; }
    const parsed = parsePid(health.pid);
    return parsed.kind === 'ok' ? parsed.value : null;
};

const fresh = (answer: ApiAnswer<ListOf<HostJson>>, host: HostId): HostJson | PathResult => {
    if (answer.kind !== 'ok') { return resultOf(answer, () => OK); }
    return answer.body.results.find((each) => each.id === host) ?? { kind: 'refused', probe: { status: 404, error: 'unknown-host' } };
};

const notServed = (found: PathResult): boolean => found.kind === 'refused' && found.probe.error === 'unknown-host';

const isView = (value: HostJson | PathResult): value is HostJson => 'isOn' in value;

const callerSocket = (call: GroupCall, world: LifecycleWorld): string | null => (hostOf(call) === 'terminal' ? herdrSocketOf(world.env) : hcSocketOf(world.env));

const followsSocket = (call: GroupCall, world: LifecycleWorld, view: HostJson): boolean => {
    const caller = callerSocket(call, world);
    return caller === null || view.socket === caller;
};

const bodyOf = (call: GroupCall, world: LifecycleWorld, view: HostJson, isOn: boolean | null): HostChangeJson => {
    const socket = isOn === false || followsSocket(call, world, view) ? null : callerSocket(call, world);
    return { ...(isOn === null ? {} : { isOn }), ...(socket === null ? {} : { socket }) };
};

interface Switch {
    readonly isOn: boolean | null;
    readonly quiet: boolean;
}

async function change(call: GroupCall, world: LifecycleWorld, client: ApiClient, view: HostJson, how: Switch): Promise<PathResult> {
    const { isOn, quiet } = how;
    const pid = pidOf(await client.health());
    const answer = await client.call<HostJson>('hosts.update', { host: view.id }, { body: bodyOf(call, world, view, isOn) });
    const result = resultOf(answer, () => OK);
    if (quiet || result.kind !== 'done' || answer.kind !== 'ok' || pid === null) { return result; }
    const t = world.messages.hosts;
    const others = view.id === 'terminal' ? t.offTerminalOnly : t.offDesktopOnly;
    const line = answer.body.daemon === 'stopping' ? world.messages.offClosing : others;
    printerOf(call.io)(`tab-recap: ${isOn === false ? line(pid) : world.messages.daemonRunning(pid)}`);
    return result;
}

async function switching(call: GroupCall, world: LifecycleWorld, client: ApiClient, want: 'on' | 'off' | 'opposite'): Promise<PathResult> {
    const found = fresh(await client.call<ListOf<HostJson>>('hosts.list', {}), hostOf(call));
    if (!isView(found)) { return notServed(found) ? { kind: 'done', code: await call.legacy() } : found; }
    const isOn = want === 'opposite' ? !found.isOn : want === 'on';
    if (isOn && found.daemon === 'stopping') { return { kind: 'done', code: await call.legacy() }; }
    return change(call, world, client, found, { isOn, quiet: false });
}

const switchWord = (call: GroupCall, world: LifecycleWorld, want: 'on' | 'off' | 'opposite'): Promise<ExitCode> => withFallback(call.io, 'hosts', (client) => switching(call, world, client, want), call.legacy, LOCAL);

async function ensuring(call: GroupCall, world: LifecycleWorld, client: ApiClient, quiet: boolean): Promise<PathResult> {
    const found = fresh(await client.call<ListOf<HostJson>>('hosts.list', {}), hostOf(call));
    if (!isView(found)) { return { kind: 'done', code: await call.legacy() }; }
    if (!found.isOn) { return { kind: 'done', code: OK }; }
    if (found.daemon !== 'serving' || found.state === 'blocked') { return { kind: 'done', code: await call.legacy() }; }
    if (!followsSocket(call, world, found)) {
        const changed = await change(call, world, client, found, { isOn: null, quiet });
        return changed.kind === 'done' ? changed : { kind: 'done', code: await call.legacy() };
    }
    const pid = quiet ? null : pidOf(await client.health());
    if (pid !== null) { printerOf(call.io)(`tab-recap: ${world.messages.daemonRunning(pid)}`); }
    return { kind: 'done', code: OK };
}

const ensureWord = (call: GroupCall, world: LifecycleWorld, quiet: boolean): Promise<ExitCode> => withFallback(call.io, 'hosts', (client) => ensuring(call, world, client, quiet), call.legacy, LOCAL);

interface Facts {
    readonly daemon: { readonly pid: number; readonly plugin: string };
    readonly hosts: readonly HostJson[];
    readonly settings: SettingsJson;
}

const valueOf = (settings: SettingsJson, env: string): string => settings.results.find((each) => each.env === env)?.value ?? '';

function hostLines(world: LifecycleWorld, hosts: readonly HostJson[]): readonly Text[] {
    const t = world.messages;
    const order = ['terminal', 'desktop'];
    const lines = [...hosts].toSorted((left, right) => order.indexOf(left.id) - order.indexOf(right.id)).map((host) => t.hosts.status(host.id, host.state, null));
    const blocked = blockedLine(must(parseDirectory(world.stateDirectory)), t);
    return blocked === null ? lines : [...lines, blocked];
}

function daemonLine(call: GroupCall, world: LifecycleWorld, found: Facts): Text {
    const off = hostOf(call) === 'terminal' && found.hosts.some((host) => host.id === 'terminal' && !host.isOn) ? 'present' : 'absent';
    return world.messages.statusDaemon(must(parsePid(found.daemon.pid)), off, must(parseText(found.daemon.plugin)));
}

function settingLines(world: LifecycleWorld, settings: SettingsJson): readonly Text[] {
    const backend = valueOf(settings, ENV_BACKEND) || 'auto';
    const language = valueOf(settings, ENV_LANGUAGE);
    const model = valueOf(settings, `TAB_RECAP_MODEL_${backend.toUpperCase()}`);
    return [backendLine(world.messages, backend, model), languageLine(world.messages, String(recapLanguageOfSetting(language === '' ? undefined : must(parseText(language)), world.locale)), world.languageSource())];
}

export function statusText(call: GroupCall, world: LifecycleWorld, found: Facts): string {
    const hosts = hostLines(world, found.hosts);
    const daemon = daemonLine(call, world, found);
    if (call.cli === 'desktop') { return `tab-recap: ${[...hosts, daemon, ...world.tail()].join('\n')}`; }
    return [...world.head(), daemon, ...hosts, ...settingLines(world, found.settings), ...world.tail()].join('\n');
}

async function factsOf(client: ApiClient): Promise<Facts | PathResult> {
    const [daemon, hosts, settings] = await Promise.all([client.call<Facts['daemon']>('daemon.get', {}), client.call<ListOf<HostJson>>('hosts.list', {}), client.call<SettingsJson>('settings.get', {})]);
    for (const answer of [daemon, hosts, settings]) {
        if (answer.kind !== 'ok') { return resultOf(answer, () => OK); }
    }
    return daemon.kind === 'ok' && hosts.kind === 'ok' && settings.kind === 'ok' ? { daemon: daemon.body, hosts: hosts.body.results, settings: settings.body } : { kind: 'down', why: 'dropped' };
}

const isFacts = (value: Facts | PathResult): value is Facts => 'daemon' in value;

function statusWord(call: GroupCall, world: LifecycleWorld): Promise<ExitCode> {
    const out = printerOf(call.io);
    return withFallback(call.io, 'daemon', async (client) => {
        const found = await factsOf(client);
        if (!isFacts(found)) { return found; }
        if (!found.hosts.some((host) => host.id === hostOf(call))) { return { kind: 'done', code: await call.legacy() }; }
        out(statusText(call, world, found));
        return { kind: 'done', code: OK };
    }, call.legacy, LOCAL);
}

function lifecycleWord(call: GroupCall, world: LifecycleWorld): Promise<ExitCode> | ExitCode {
    switch (call.word) {
        case 'start': return switchWord(call, world, 'on');
        case 'stop': return switchWord(call, world, 'off');
        case 'toggle': return switchWord(call, world, 'opposite');
        case 'ensure': return ensureWord(call, world, true);
        case 'startup': return ensureWord(call, world, false);
        case 'status': return statusWord(call, world);
        default: return call.legacy();
    }
}

export const lifecycleRun = (world: (cli: GroupCall['cli']) => LifecycleWorld): GroupRun => async (call) => lifecycleWord(call, world(call.cli));

export const run: GroupRun = lifecycleRun(systemLifecycleWorld);
