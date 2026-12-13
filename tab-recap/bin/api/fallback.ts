import { fallbackReason } from '#src/wire/api/index.ts';
import type { ApiClient, Feature, Probe } from '#src/wire/api/index.ts';
import type { Connection } from './connect.ts';

export type ExitCode = number;
export type CliName = 'terminal' | 'desktop';
export type WhenDown = 'say' | 'local';
export type WhenOlder = 'say' | 'local';
export type PathResult =
    | { readonly kind: 'done'; readonly code: ExitCode }
    | { readonly kind: 'refused'; readonly probe: Probe }
    | { readonly kind: 'down'; readonly why: 'no-daemon' | 'starting' | 'dropped' };
export type ApiPath = (client: ApiClient) => Promise<PathResult>;
export type LegacyPath = () => Promise<ExitCode>;

export interface FallbackIo {
    readonly connect: () => Promise<Connection | null>;
    readonly plugin: () => string;
    readonly err: (line: string) => void;
}

export interface GroupCall {
    readonly cli: CliName;
    readonly word: string;
    readonly argv: readonly string[];
    readonly io: FallbackIo;
    readonly legacy: LegacyPath;
}

export type GroupRun = (call: GroupCall) => Promise<ExitCode>;

export const NOT_RUNNING = 'tab-recap: 1 — the daemon is not running';
export const NEEDS_DAEMON = 'tab-recap: 1 — this command needs the daemon: start it, or restart it if it is older';
export const RESTARTING = 'tab-recap: 1 — the daemon is restarting, try again';
export const olderLine = (daemon: string | null, client: string): string => (daemon === client ? 'tab-recap: 1 — the daemon does not serve this command: restart the daemon' : `tab-recap: 1 — the daemon is ${daemon === null ? `older than v${client}` : `v${daemon}, this client is v${client}`}: restart the daemon`);
const FAILED = 1;
const NO_VERSION = '0.0.0';
const VERSION_LINE = /^version\s*=\s*"(\d+\.\d+\.\d+)"/mu;

export function pluginVersionOf(root: string, read: (path: string) => string | null): string {
    const manifest = read(`${root}/herdr-plugin.toml`);
    return (manifest === null ? null : VERSION_LINE.exec(manifest)?.[1]) ?? NO_VERSION;
}

function say(io: FallbackIo, line: string): ExitCode {
    io.err(line);
    return FAILED;
}

function downOf(io: FallbackIo, why: 'no-daemon' | 'starting' | 'dropped', whenDown: WhenDown, legacy: LegacyPath): Promise<ExitCode> | ExitCode {
    if (why !== 'no-daemon') {
        return say(io, RESTARTING);
    }
    return whenDown === 'local' ? legacy() : say(io, NOT_RUNNING);
}

export const daemonVersionOf = (connection: Connection): string | null => ('plugin' in connection.health ? connection.health.plugin : null);

function older(io: FallbackIo, connection: Connection, whenOlder: WhenOlder, legacy: LegacyPath): Promise<ExitCode> | ExitCode {
    return whenOlder === 'local' ? legacy() : say(io, olderLine(daemonVersionOf(connection), io.plugin()));
}

function settled(io: FallbackIo, connection: Connection, feature: Feature, result: PathResult, rest: { readonly whenDown: WhenDown; readonly whenOlder: WhenOlder; readonly legacy: LegacyPath }): Promise<ExitCode> | ExitCode {
    if (result.kind === 'done') {
        return result.code;
    }
    if (result.kind === 'down') {
        return downOf(io, result.why, rest.whenDown, rest.legacy);
    }
    const reason = fallbackReason(result.probe, connection.health, feature, io.plugin());
    return reason === null ? say(io, `tab-recap: 1 — ${result.probe.error ?? `HTTP ${result.probe.status}`}`) : older(io, connection, rest.whenOlder, rest.legacy);
}

export interface Modes {
    readonly whenDown?: WhenDown;
    readonly whenOlder?: WhenOlder;
}

export async function withFallback(io: FallbackIo, feature: Feature, apiPath: ApiPath, legacy: LegacyPath, modes: Modes = {}): Promise<ExitCode> {
    const { whenDown = 'say', whenOlder = 'say' } = modes;
    const connection = await io.connect();
    if (connection === null) {
        return downOf(io, 'no-daemon', whenDown, legacy);
    }
    if (fallbackReason(null, connection.health, feature, io.plugin()) !== null) {
        return older(io, connection, whenOlder, legacy);
    }
    return settled(io, connection, feature, await apiPath(connection.client), { whenDown, whenOlder, legacy });
}
