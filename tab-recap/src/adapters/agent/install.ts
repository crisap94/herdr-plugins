import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomically } from '#src/adapters/os/atomic-file.ts';
import { must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { hooksSocketPath } from '#src/wire/paths.ts';
import { renderRelayScript, RELAY_SERVER_NAME } from './relay-script.ts';

export type McpRefusal = 'unwritable' | 'claude-failed';

export interface McpDone {
    readonly kind: 'done';
    readonly changed: Flag;
}

export interface McpRefused {
    readonly kind: 'refused';
    readonly why: McpRefusal;
    readonly detail: Text;
}

export type McpResult = McpDone | McpRefused;

export interface CommandOk {
    readonly kind: 'ok';
}

export interface CommandFailed {
    readonly kind: 'failed';
    readonly detail: Text;
}

export type CommandOutcome = CommandOk | CommandFailed;

export interface RegisteredKnown {
    readonly kind: 'known';
    readonly registered: Flag;
    readonly command: Text;
}

export type RegisteredAnswer = RegisteredKnown | CommandFailed;

export interface McpCommands {
    readonly registered: () => RegisteredAnswer;
    readonly add: (script: FsPath) => CommandOutcome;
    readonly remove: () => CommandOutcome;
}

interface ClaudeRun {
    readonly ran: Flag;
    readonly succeeded: Flag;
    readonly detail: Text;
}

const RELAY_MODE = 0o600;
const PERMISSION_BITS = 0o777;
const CLAUDE = 'claude';
const EXIT_OK = 0;
const NAME = textOf(RELAY_SERVER_NAME);
const WORD_MCP = textOf('mcp');
const RELAY_PROGRAM = 'bun';
const COMMAND_LINE = /^\s*Command:\s*(.*?)\s*$/mu;
const ARGS_LINE = /^\s*Args:\s*(.*?)\s*$/mu;

export const relayScriptPath = (stateDir: FsPath): FsPath => must(parseFsPath(join(stateDir, 'agent-mcp.mjs')));

const unwritable = (detail: Text): McpRefused => ({ kind: 'refused', why: 'unwritable', detail });

const claudeFailed = (detail: Text): McpRefused => ({ kind: 'refused', why: 'claude-failed', detail });

const failed = (detail: Text): CommandFailed => ({ kind: 'failed', detail });

function runClaude(args: readonly Text[]): ClaudeRun {
    const run = spawnSync(CLAUDE, [...args], { encoding: 'utf8' });
    if (run.error !== undefined) return { ran: NO, succeeded: NO, detail: must(parseText(`${CLAUDE} did not run: ${run.error.message}`)) };
    const output = `${run.stderr}${run.stdout}`.trim();
    return { ran: YES, succeeded: run.status === EXIT_OK ? YES : NO, detail: must(parseText(output === '' ? `${CLAUDE} ${args.join(' ')} failed` : output)) };
}

function outcomeOf(run: ClaudeRun): CommandOutcome {
    return run.succeeded === YES ? { kind: 'ok' } : failed(run.detail);
}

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

export function refreshRelay(stateDir: FsPath): Flag {
    const path = relayScriptPath(stateDir);
    return existsSync(path) ? writeRelay(path, renderRelayScript(must(parseFsPath(hooksSocketPath(stateDir))))) : NO;
}

export function installMcp(stateDir: FsPath): McpResult {
    const path = relayScriptPath(stateDir);
    try {
        const written = writeRelay(path, renderRelayScript(must(parseFsPath(hooksSocketPath(stateDir)))));
        const known = commands.registered();
        if (known.kind === 'failed') return claudeFailed(known.detail);
        if (known.registered === YES && known.command === relayCommandOf(path)) return { kind: 'done', changed: written };
        if (known.registered === YES) {
            const dropped = commands.remove();
            if (dropped.kind === 'failed') return claudeFailed(dropped.detail);
        }
        const added = commands.add(path);
        return added.kind === 'failed' ? claudeFailed(added.detail) : { kind: 'done', changed: YES };
    } catch (error) {
        return unwritable(must(parseText(error instanceof Error ? error.message : String(error))));
    }
}

export function uninstallMcp(stateDir: FsPath): McpResult {
    const path = relayScriptPath(stateDir);
    let found: Flag = NO;
    try {
        found = existsSync(path) ? YES : NO;
        rmSync(path, { force: true });
    } catch (error) {
        return unwritable(must(parseText(error instanceof Error ? error.message : String(error))));
    }
    const known = commands.registered();
    if (known.kind === 'failed') return claudeFailed(known.detail);
    if (known.registered === NO) return { kind: 'done', changed: found };
    const removed = commands.remove();
    return removed.kind === 'failed' ? claudeFailed(removed.detail) : { kind: 'done', changed: YES };
}
