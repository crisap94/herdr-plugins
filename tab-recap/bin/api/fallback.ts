import { fallbackReason } from '#src/wire/api/index.ts';
import type { ApiClient, Feature, Probe } from '#src/wire/api/index.ts';
import { isConnection } from './connect.ts';
import type { Connection, Reached } from './connect.ts';

export type ExitCode = number;
export type CliName = 'terminal' | 'desktop';
export type WhenDown = 'say' | 'local';
export type PathResult =
    | { readonly kind: 'done'; readonly code: ExitCode }
    | { readonly kind: 'refused'; readonly probe: Probe }
    | { readonly kind: 'down'; readonly why: 'no-daemon' | 'starting' | 'dropped' };
export type ApiPath = (client: ApiClient) => Promise<PathResult>;
export type LegacyPath = () => Promise<ExitCode>;

export interface FallbackIo {
    readonly connect: () => Promise<Reached>;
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
export const RESTARTING = 'tab-recap: 1 — the daemon is restarting, try again';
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

function settled(io: FallbackIo, connection: Connection, feature: Feature, result: PathResult, rest: { readonly whenDown: WhenDown; readonly legacy: LegacyPath }): Promise<ExitCode> | ExitCode {
    if (result.kind === 'done') {
        return result.code;
    }
    if (result.kind === 'down') {
        return downOf(io, result.why, rest.whenDown, rest.legacy);
    }
    const reason = fallbackReason(result.probe, connection.health, feature, io.plugin());
    return reason === null ? say(io, `tab-recap: 1 — ${result.probe.error ?? `HTTP ${result.probe.status}`}`) : rest.legacy();
}

export async function withFallback(io: FallbackIo, feature: Feature, apiPath: ApiPath, legacy: LegacyPath, whenDown: WhenDown = 'say'): Promise<ExitCode> {
    const connection = await io.connect();
    if (!isConnection(connection)) {
        return downOf(io, connection === null ? 'no-daemon' : 'starting', whenDown, legacy);
    }
    if (fallbackReason(null, connection.health, feature, io.plugin()) !== null) {
        return legacy();
    }
    return settled(io, connection, feature, await apiPath(connection.client), { whenDown, legacy });
}
