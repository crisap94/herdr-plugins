import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CURL_MIN_VERSION, curlSupports, parseCurlVersion, renderCurlShim } from '@stateforge-labs/harness-hooks';
import { writeAtomically } from '#src/adapters/os/atomic-file.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import { HOOK_LIMITS, type HookHarness } from '#src/wire/hooks/contract.ts';
import { hookShimPath, hooksSocketPath } from '#src/wire/paths.ts';
import { antigravitySettings, installAntigravitySpec, planAntigravityRemoval } from './antigravity-settings.ts';
import { claudeSettings } from './claude-settings.ts';
import { codexSettings } from './codex-settings.ts';
import { isOwnedOpencodePlugin, opencodeSettings, renderOpencodeHookPlugin } from './opencode-settings.ts';
import { parseSettingsDocument, serializeSettings, type HarnessSettings, type HookCommands, type SettingsDocument } from './settings.ts';
import { renderPreCompactScript } from './pre-compact-script.ts';

export type RefusalReason = 'malformed' | 'curl-missing' | 'curl-old' | 'unwritable';

export interface Done {
    readonly kind: 'done';
    readonly changed: Flag;
}

export interface Refused {
    readonly kind: 'refused';
    readonly why: RefusalReason;
    readonly detail: Text;
}

export type InstallResult = Done | Refused;

export interface InstallIo {
    readonly curlVersionText: () => Text | null;
}

interface Loaded {
    readonly kind: 'loaded';
    readonly document: SettingsDocument;
    readonly original: Text | null;
}

const SHIM_MODE = 0o700;
const NEW_SETTINGS_MODE = 0o644;
const PERMISSION_BITS = 0o777;

const SETTINGS_OF: ReadonlyMap<HookHarness, () => HarnessSettings> = new Map<HookHarness, () => HarnessSettings>([
    ['claude', () => claudeSettings()],
    ['codex', () => codexSettings()],
    ['opencode', () => opencodeSettings()],
    ['antigravity', () => antigravitySettings()],
]);

const refused = (why: RefusalReason, detail: Text): Refused => ({ kind: 'refused', why, detail });

export const hookPreCompactPath = (stateDir: FsPath): FsPath => must(parseFsPath(join(stateDir, 'hook-claude-pre-compact.sh')));

const sharedShimPath = (stateDir: FsPath): FsPath => must(parseFsPath(join(stateDir, 'hook.sh')));

const commandsOf = (stateDir: FsPath, settings: HarnessSettings): HookCommands => ({
    shim: must(parseFsPath(hookShimPath(stateDir, settings.harness))),
    preCompactScript: hookPreCompactPath(stateDir),
});

function withoutSharedShim(stateDir: FsPath, settings: HarnessSettings, document: SettingsDocument): SettingsDocument {
    const shared = sharedShimPath(stateDir);
    return settings.remove(document, { shim: shared, preCompactScript: shared });
}

function sharedShimUse(stateDir: FsPath, settings: HarnessSettings): Flag {
    if ((settings.transport ?? 'curl-shim') !== 'curl-shim') return NO;
    const loaded = load(settings.path);
    return loaded.kind === 'refused' || !isDeepStrictEqual(withoutSharedShim(stateDir, settings, loaded.document), loaded.document) ? YES : NO;
}

export function retireSharedShim(stateDir: FsPath, everyHarness: readonly HarnessSettings[]): Flag {
    const shared = sharedShimPath(stateDir);
    if (!existsSync(shared) || everyHarness.map((settings) => sharedShimUse(stateDir, settings)).includes(YES)) return NO;
    rmSync(shared, { force: true });
    return YES;
}

const curlOnPath = (): Text | null => {
    const probe = spawnSync('curl', ['--version'], { encoding: 'utf8' });
    return probe.status === 0 ? must(parseText(probe.stdout)) : null;
};

let curlProbe: () => Text | null = curlOnPath;

export function swapCurlProbe(next: () => Text | null): () => void {
    const before = curlProbe;
    curlProbe = next;
    return () => { curlProbe = before; };
}

export const systemInstallIo: InstallIo = {
    curlVersionText: () => curlProbe(),
};

export function harnessSettings(name: Text | null): readonly HarnessSettings[] | null {
    const chosen = [...SETTINGS_OF].filter(([harness]) => name === null || name === harness);
    return chosen.length === 0 ? null : chosen.map(([, make]) => make());
}

function curlProblem(io: InstallIo): Refused | null {
    const text = io.curlVersionText();
    const version = text === null ? undefined : parseCurlVersion(text);
    if (version === undefined) return refused('curl-missing', must(parseText('curl --version did not run')));
    return curlSupports(version, 'none') ? null : refused('curl-old', must(parseText(`curl ${version} is older than ${CURL_MIN_VERSION.none}`)));
}

function load(path: FsPath): Loaded | Refused {
    if (!existsSync(path)) return { kind: 'loaded', document: must(parseSettingsDocument({})), original: null };
    const original = readFileSync(path, 'utf8');
    const parsed = parseSettingsDocument(original);
    return parsed.kind === 'ok' ? { kind: 'loaded', document: parsed.value, original: must(parseText(original)) } : refused('malformed', must(parseText(`${path}: ${parsed.error}`)));
}

function writeSettings(path: FsPath, document: SettingsDocument, original: Text | null): void {
    const target = original === null ? path : realpathSync(path);
    const temporary = `${target}.${process.pid}.tmp`;
    mkdirSync(dirname(target), { recursive: true });
    rmSync(temporary, { force: true });
    const mode = original === null ? NEW_SETTINGS_MODE : statSync(target).mode & PERMISSION_BITS;
    writeFileSync(temporary, serializeSettings(document, original), { mode });
    chmodSync(temporary, mode);
    renameSync(temporary, target);
}

function writeExecutable(path: FsPath, text: Text): Flag {
    if (existsSync(path) && readFileSync(path, 'utf8') === text && (statSync(path).mode & PERMISSION_BITS) === SHIM_MODE) return NO;
    writeAtomically(path, text, SHIM_MODE);
    return YES;
}

function writeShim(stateDir: FsPath, settings: HarnessSettings): Flag {
    const text = renderCurlShim({ harness: settings.harness, socketPath: hooksSocketPath(stateDir), timeoutMs: HOOK_LIMITS.shimMs, tokenSource: 'none', failClosed: false });
    return writeExecutable(must(parseFsPath(hookShimPath(stateDir, settings.harness))), must(parseText(text)));
}

function writePreCompactScript(stateDir: FsPath, settings: HarnessSettings): Flag {
    if (settings.preCompactScript !== 'script') return NO;
    return writeExecutable(hookPreCompactPath(stateDir), renderPreCompactScript(must(parseFsPath(hooksSocketPath(stateDir)))));
}

function removePreCompactScript(stateDir: FsPath, settings: HarnessSettings): Flag {
    const path = hookPreCompactPath(stateDir);
    if (settings.preCompactScript !== 'script' || !existsSync(path)) return NO;
    rmSync(path, { force: true });
    return YES;
}

function installAntigravity(stateDir: FsPath, settings: HarnessSettings, io: InstallIo): InstallResult {
    const curl = curlProblem(io);
    if (curl !== null) return curl;
    const shim = commandsOf(stateDir, settings).shim;
    try {
        const merged = installAntigravitySpec(settings.path, shim);
        if (merged === 'differs') return refused('malformed', must(parseText(`${settings.path}: existing tab-recap hook entry differs`)));
        const shimChanged = writeShim(stateDir, settings);
        return { kind: 'done', changed: merged === 'wrote' || shimChanged === YES ? YES : NO };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function uninstallAntigravity(stateDir: FsPath, settings: HarnessSettings): InstallResult {
    const shim = commandsOf(stateDir, settings).shim;
    const planned = planAntigravityRemoval(settings.path, shim);
    if (planned === 'malformed') return refused('malformed', must(parseText(`${settings.path}: invalid JSON object`)));
    const shimFound = existsSync(shim);
    try {
        if (planned !== 'none') {
            const temporary = `${planned.target}.${process.pid}.tmp`;
            const mode = statSync(planned.target).mode & PERMISSION_BITS;
            rmSync(temporary, { force: true });
            writeFileSync(temporary, planned.body, { mode });
            chmodSync(temporary, mode);
            renameSync(temporary, planned.target);
        }
        rmSync(shim, { force: true });
        return { kind: 'done', changed: planned !== 'none' || shimFound ? YES : NO };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function installOpencode(stateDir: FsPath, settings: HarnessSettings): InstallResult {
    const plugin = renderOpencodeHookPlugin(must(parseFsPath(hooksSocketPath(stateDir))));
    try {
        if (existsSync(settings.path) && readFileSync(settings.path, 'utf8') === plugin) {
            return { kind: 'done', changed: NO };
        }
        mkdirSync(dirname(settings.path), { recursive: true });
        writeAtomically(settings.path, plugin, NEW_SETTINGS_MODE);
        return { kind: 'done', changed: YES };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function uninstallOpencode(stateDir: FsPath, settings: HarnessSettings): InstallResult {
    if (!existsSync(settings.path)) {
        return { kind: 'done', changed: NO };
    }
    try {
        const current = must(parseText(readFileSync(settings.path, 'utf8')));
        if (isOwnedOpencodePlugin(current, must(parseFsPath(hooksSocketPath(stateDir)))) === 'absent') {
            return { kind: 'done', changed: NO };
        }
        rmSync(settings.path, { force: true });
        return { kind: 'done', changed: YES };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function installCurlShim(stateDir: FsPath, settings: HarnessSettings, io: InstallIo): InstallResult {
    const curl = curlProblem(io);
    if (curl !== null) return curl;
    const loaded = load(settings.path);
    if (loaded.kind === 'refused') return loaded;
    const next = settings.add(withoutSharedShim(stateDir, settings, loaded.document), commandsOf(stateDir, settings));
    const settingsChanged = loaded.original === null || !isDeepStrictEqual(next, loaded.document);
    try {
        const shimChanged = writeShim(stateDir, settings);
        const scriptChanged = writePreCompactScript(stateDir, settings);
        if (settingsChanged) writeSettings(settings.path, next, loaded.original);
        return { kind: 'done', changed: settingsChanged || [shimChanged, scriptChanged].includes(YES) ? YES : NO };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function uninstallCurlShim(stateDir: FsPath, settings: HarnessSettings): InstallResult {
    const loaded = load(settings.path);
    if (loaded.kind === 'refused') return loaded;
    const commands = commandsOf(stateDir, settings);
    const next = settings.remove(withoutSharedShim(stateDir, settings, loaded.document), commands);
    const settingsChanged = loaded.original !== null && !isDeepStrictEqual(next, loaded.document);
    const shimFound = existsSync(commands.shim);
    try {
        if (settingsChanged) writeSettings(settings.path, next, loaded.original);
        rmSync(commands.shim, { force: true });
        const scriptRemoved = removePreCompactScript(stateDir, settings);
        return { kind: 'done', changed: settingsChanged || shimFound || scriptRemoved === YES ? YES : NO };
    } catch (error) {
        return refused('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

export function installHooks(stateDir: FsPath, settings: HarnessSettings, io: InstallIo): InstallResult {
    const transport = settings.transport ?? 'curl-shim';
    if (transport === 'antigravity-hooks') return installAntigravity(stateDir, settings, io);
    if (transport === 'opencode-plugin') return installOpencode(stateDir, settings);
    return installCurlShim(stateDir, settings, io);
}

export function uninstallHooks(stateDir: FsPath, settings: HarnessSettings): InstallResult {
    const transport = settings.transport ?? 'curl-shim';
    if (transport === 'antigravity-hooks') return uninstallAntigravity(stateDir, settings);
    if (transport === 'opencode-plugin') return uninstallOpencode(stateDir, settings);
    return uninstallCurlShim(stateDir, settings);
}
