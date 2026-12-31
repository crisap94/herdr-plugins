import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { AntigravityHook, antigravityHooksConfigPaths, mergeAntigravityHooksFile, type AntigravityNamedHookSpec } from '@stateforge-labs/harness-hooks';
import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { HOOK_EVENTS } from '#src/wire/hooks/contract.ts';
import { userHome, type HarnessSettings } from './settings.ts';

export const ANTIGRAVITY_HOOK_NAME = 'tab-recap';

const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/u;

const shellWord = (shim: FsPath): Text => must(parseText(SHELL_SAFE.test(shim) ? shim : `'${shim.replaceAll("'", "'\\''")}'`));

export const antigravitySettingsPath = (home: FsPath = userHome()): FsPath =>
    must(parseFsPath(antigravityHooksConfigPaths(home).global));

export function antigravityHookSpec(shim: FsPath): AntigravityNamedHookSpec {
    const word = shellWord(shim);
    return {
        enabled: true,
        [AntigravityHook.SessionStart]: [{ type: 'command', command: `${word} ${AntigravityHook.SessionStart}` }],
        [AntigravityHook.PreInvocation]: [{ type: 'command', command: `${word} ${AntigravityHook.PreInvocation}` }],
        [AntigravityHook.Stop]: [{ type: 'command', command: `${word} ${AntigravityHook.Stop}` }],
    };
}

export function antigravitySettings(path: FsPath = antigravitySettingsPath()): HarnessSettings {
    const events = HOOK_EVENTS.antigravity;
    return {
        harness: 'antigravity',
        path,
        events,
        preCompactScript: 'library',
        transport: 'antigravity-hooks',
        add: (document) => document,
        remove: (document) => document,
    };
}

export type AntigravityMergeOutcome = 'wrote' | 'unchanged' | 'differs';

export function installAntigravitySpec(path: FsPath, shim: FsPath): AntigravityMergeOutcome {
    return mergeAntigravityHooksFile(path, ANTIGRAVITY_HOOK_NAME, antigravityHookSpec(shim));
}

export interface AntigravityRemoval {
    readonly target: FsPath;
    readonly body: Text;
    readonly original: Text;
}

export type AntigravityRemovalOutcome = AntigravityRemoval | 'none' | 'malformed';

const INDENT = /^(?<indent>[ \t]+)\S/mu;

export function planAntigravityRemoval(path: FsPath, shim: FsPath): AntigravityRemovalOutcome {
    if (!existsSync(path)) {
        return 'none';
    }
    const raw = readFileSync(path, 'utf8');
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return 'malformed';
    }
    if (!isFields(parsed)) {
        return 'malformed';
    }
    if (!Object.hasOwn(parsed, ANTIGRAVITY_HOOK_NAME)) {
        return 'none';
    }
    if (JSON.stringify(parsed[ANTIGRAVITY_HOOK_NAME]) !== JSON.stringify(antigravityHookSpec(shim))) {
        return 'none';
    }
    const kept = Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== ANTIGRAVITY_HOOK_NAME));
    const indent = INDENT.exec(raw)?.groups?.['indent'] ?? '  ';
    const newline = raw.endsWith('\n') ? '\n' : '';
    const body = must(parseText(`${JSON.stringify(kept, null, indent)}${newline}`));
    return { target: must(parseFsPath(realpathSync(path))), body, original: must(parseText(raw)) };
}
