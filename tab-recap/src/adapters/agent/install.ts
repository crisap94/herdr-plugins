import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { writeAtomically } from '#src/adapters/os/atomic-file.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { apiSocketPath } from '#src/wire/paths.ts';
import { AGENT_HARNESSES, renderRelayScript, RELAY_SERVER_NAME, type AgentHarness } from './relay-script.ts';

export { AGENT_HARNESSES, type AgentHarness };

export type McpRefusal = 'unwritable' | 'claude-failed' | 'malformed';
export interface McpDone { readonly kind: 'done'; readonly changed: Flag }
export interface McpRefused { readonly kind: 'refused'; readonly why: McpRefusal; readonly detail: Text }
export type McpResult = McpDone | McpRefused;
export interface CommandOk { readonly kind: 'ok' }
export interface CommandFailed { readonly kind: 'failed'; readonly detail: Text }
export type CommandOutcome = CommandOk | CommandFailed;
export interface RegisteredKnown { readonly kind: 'known'; readonly registered: Flag; readonly command: Text }
export type RegisteredAnswer = RegisteredKnown | CommandFailed;
export interface McpCommands {
    readonly registered: () => RegisteredAnswer;
    readonly add: (script: FsPath) => CommandOutcome;
    readonly remove: () => CommandOutcome;
}

interface ClaudeRun { readonly ran: Flag; readonly succeeded: Flag; readonly detail: Text }
type JsonHarness = Exclude<AgentHarness, 'claude'>;
interface JsonTarget { readonly path: FsPath; readonly container: Text }

const RELAY_MODE = 0o600;
const DIR_MODE = 0o700;
const PERMISSION_BITS = 0o777;
const CLAUDE = 'claude';
const EXIT_OK = 0;
const NAME = textOf(RELAY_SERVER_NAME);
const WORD_MCP = textOf('mcp');
const RELAY_PROGRAM = 'bun';
const COMMAND_LINE = /^\s*Command:\s*(.*?)\s*$/mu;
const ARGS_LINE = /^\s*Args:\s*(.*?)\s*$/mu;
const LEGACY_RELAY_NAME = 'agent-mcp.mjs';

export const parseAgentHarness = (raw: Text): AgentHarness | null =>
    AGENT_HARNESSES.find((candidate) => candidate === raw) ?? null;

export const relayScriptPath = (stateDir: FsPath, harness: AgentHarness = 'claude'): FsPath =>
    must(parseFsPath(join(stateDir, `agent-mcp-${harness}.mjs`)));

const homeDir = (): FsPath => {
    const home = process.env['HOME'];
    return must(parseFsPath(home === undefined || home === '' ? homedir() : home));
};

export const antigravityMcpPath = (home: FsPath = homeDir()): FsPath =>
    must(parseFsPath(join(home, '.gemini', 'config', 'mcp_config.json')));

export const opencodeMcpPath = (home: FsPath = homeDir()): FsPath =>
    must(parseFsPath(join(home, '.config', 'opencode', 'opencode.json')));

const refuse = (why: McpRefusal, detail: Text): McpRefused => ({ kind: 'refused', why, detail });
const failed = (detail: Text): CommandFailed => ({ kind: 'failed', detail });

function runClaude(args: readonly Text[]): ClaudeRun {
    const run = spawnSync(CLAUDE, [...args], { encoding: 'utf8' });
    if (run.error !== undefined) return { ran: NO, succeeded: NO, detail: must(parseText(`${CLAUDE} did not run: ${run.error.message}`)) };
    const output = `${run.stderr}${run.stdout}`.trim();
    return { ran: YES, succeeded: run.status === EXIT_OK ? YES : NO, detail: must(parseText(output === '' ? `${CLAUDE} ${args.join(' ')} failed` : output)) };
}

const outcomeOf = (run: ClaudeRun): CommandOutcome => (run.succeeded === YES ? { kind: 'ok' } : failed(run.detail));
export const relayCommandOf = (script: FsPath): Text => textOf(`${RELAY_PROGRAM} ${script}`);

export function registeredCommandOf(output: Text): Text {
    const program = COMMAND_LINE.exec(output)?.[1] ?? '';
    const args = ARGS_LINE.exec(output)?.[1] ?? '';
    return textOf(`${program} ${args}`.trim());
}

export const systemMcpCommands: McpCommands = {
    registered: (): RegisteredAnswer => {
        const run = runClaude([WORD_MCP, textOf('get'), NAME]);
        return run.ran === NO ? failed(run.detail) : { kind: 'known', registered: run.succeeded, command: registeredCommandOf(run.detail) };
    },
    add: (script: FsPath): CommandOutcome => outcomeOf(runClaude([WORD_MCP, textOf('add'), textOf('-s'), textOf('user'), NAME, textOf('--'), textOf(RELAY_PROGRAM), textOf(script)])),
    remove: (): CommandOutcome => outcomeOf(runClaude([WORD_MCP, textOf('remove'), textOf('-s'), textOf('user'), NAME])),
};

let commands: McpCommands = systemMcpCommands;

export function swapMcpCommands(next: McpCommands): () => void {
    const before = commands;
    commands = next;
    return () => { commands = before; };
}

function writeRelay(path: FsPath, text: Text): Flag {
    const current = existsSync(path) && readFileSync(path, 'utf8') === text && (statSync(path).mode & PERMISSION_BITS) === RELAY_MODE;
    if (current) return NO;
    writeAtomically(path, text, RELAY_MODE);
    return YES;
}

const socketOf = (stateDir: FsPath): FsPath => must(parseFsPath(apiSocketPath(stateDir)));

export function refreshRelay(stateDir: FsPath): Flag {
    const socket = socketOf(stateDir);
    let changed: Flag = NO;
    for (const harness of AGENT_HARNESSES) {
        const path = relayScriptPath(stateDir, harness);
        if (existsSync(path) && writeRelay(path, renderRelayScript(socket, harness)) === YES) changed = YES;
    }
    const legacy = must(parseFsPath(join(stateDir, LEGACY_RELAY_NAME)));
    if (existsSync(legacy) && writeRelay(legacy, renderRelayScript(socket, 'claude')) === YES) changed = YES;
    return changed;
}

const jsonTargetOf = (harness: JsonHarness): JsonTarget =>
    harness === 'antigravity' ? { path: antigravityMcpPath(), container: textOf('mcpServers') } : { path: opencodeMcpPath(), container: textOf('mcp') };

function writeJsonText(path: FsPath, body: Text): void {
    const target = existsSync(path) ? must(parseFsPath(realpathSync(path))) : path;
    const temporary = `${target}.${process.pid}.tmp`;
    mkdirSync(dirname(target), { recursive: true, mode: DIR_MODE });
    const mode = existsSync(target) ? statSync(target).mode & PERMISSION_BITS : RELAY_MODE;
    rmSync(temporary, { force: true });
    writeFileSync(temporary, body, { mode });
    chmodSync(temporary, mode);
    renameSync(temporary, target);
}

const readRawText = (path: FsPath): Text | null => (existsSync(path) ? must(parseText(readFileSync(path, 'utf8'))) : null);

function planJsonInstall(target: JsonTarget, harness: JsonHarness, script: FsPath): McpRefused | Text | null {
    const raw = readRawText(target.path);
    try {
        const parsed: unknown = raw === null ? {} : JSON.parse(raw);
        if (!isFields(parsed)) return refuse('malformed', must(parseText(`${target.path}: invalid JSON object`)));
        const existing = parsed[target.container];
        if (existing !== undefined && !isFields(existing)) return refuse('malformed', must(parseText(`${target.path}: ${target.container} must be a JSON object`)));
        const container: Record<string, unknown> = existing === undefined ? {} : { ...existing };
        const desired = harness === 'antigravity' ? { command: RELAY_PROGRAM, args: [script], env: {}, disabled: false } : { type: 'local', command: [RELAY_PROGRAM, script], enabled: true };
        if (isDeepStrictEqual(container[RELAY_SERVER_NAME], desired)) return null;
        container[RELAY_SERVER_NAME] = desired;
        return must(parseText(`${JSON.stringify({ ...parsed, [target.container]: container }, null, 2)}\n`));
    } catch {
        return refuse('malformed', must(parseText(`${target.path}: invalid JSON object`)));
    }
}

function planJsonUninstall(target: JsonTarget): McpRefused | Text | null {
    const raw = readRawText(target.path);
    if (raw === null) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!isFields(parsed)) return refuse('malformed', must(parseText(`${target.path}: invalid JSON object`)));
        const existing = parsed[target.container];
        if (existing === undefined) return null;
        if (!isFields(existing)) return refuse('malformed', must(parseText(`${target.path}: ${target.container} must be a JSON object`)));
        if (!Object.hasOwn(existing, RELAY_SERVER_NAME)) return null;
        const next = Object.fromEntries(Object.entries(existing).filter(([key]) => key !== RELAY_SERVER_NAME));
        return must(parseText(`${JSON.stringify({ ...parsed, [target.container]: next }, null, 2)}\n`));
    } catch {
        return refuse('malformed', must(parseText(`${target.path}: invalid JSON object`)));
    }
}

function installJsonMcp(stateDir: FsPath, harness: JsonHarness): McpResult {
    const script = relayScriptPath(stateDir, harness);
    const target = jsonTargetOf(harness);
    try {
        const planned = planJsonInstall(target, harness, script);
        if (planned !== null && typeof planned !== 'string') return planned;
        const scriptChanged = writeRelay(script, renderRelayScript(socketOf(stateDir), harness));
        if (planned !== null) writeJsonText(target.path, planned);
        return { kind: 'done', changed: scriptChanged === YES || planned !== null ? YES : NO };
    } catch (error) {
        return refuse('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function uninstallJsonMcp(stateDir: FsPath, harness: JsonHarness): McpResult {
    const script = relayScriptPath(stateDir, harness);
    const target = jsonTargetOf(harness);
    try {
        const planned = planJsonUninstall(target);
        if (planned !== null && typeof planned !== 'string') return planned;
        const scriptFound = existsSync(script) ? YES : NO;
        rmSync(script, { force: true });
        if (planned !== null) writeJsonText(target.path, planned);
        return { kind: 'done', changed: scriptFound === YES || planned !== null ? YES : NO };
    } catch (error) {
        return refuse('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function installClaudeMcp(stateDir: FsPath): McpResult {
    const path = relayScriptPath(stateDir, 'claude');
    try {
        const written = writeRelay(path, renderRelayScript(socketOf(stateDir), 'claude'));
        const known = commands.registered();
        if (known.kind === 'failed') return refuse('claude-failed', known.detail);
        if (known.registered === YES && known.command === relayCommandOf(path)) return { kind: 'done', changed: written };
        if (known.registered === YES) {
            const dropped = commands.remove();
            if (dropped.kind === 'failed') return refuse('claude-failed', dropped.detail);
        }
        const added = commands.add(path);
        return added.kind === 'failed' ? refuse('claude-failed', added.detail) : { kind: 'done', changed: YES };
    } catch (error) {
        return refuse('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

function uninstallClaudeMcp(stateDir: FsPath): McpResult {
    const path = relayScriptPath(stateDir, 'claude');
    let found: Flag = NO;
    try {
        found = existsSync(path) ? YES : NO;
        rmSync(path, { force: true });
    } catch (error) {
        return refuse('unwritable', must(parseText(error instanceof Error ? error.message : String(error))));
    }
    const known = commands.registered();
    if (known.kind === 'failed') return refuse('claude-failed', known.detail);
    if (known.registered === NO) return { kind: 'done', changed: found };
    const removed = commands.remove();
    return removed.kind === 'failed' ? refuse('claude-failed', removed.detail) : { kind: 'done', changed: YES };
}

export const installMcp = (stateDir: FsPath, harness: AgentHarness = 'claude'): McpResult =>
    harness === 'claude' ? installClaudeMcp(stateDir) : installJsonMcp(stateDir, harness);

export const uninstallMcp = (stateDir: FsPath, harness: AgentHarness = 'claude'): McpResult =>
    harness === 'claude' ? uninstallClaudeMcp(stateDir) : uninstallJsonMcp(stateDir, harness);
