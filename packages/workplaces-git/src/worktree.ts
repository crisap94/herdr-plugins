import { ok, parseDirectory, parseText } from '@stateforge-labs/session-ledger';
import type { Directory, ParseFailure, Result, Unknown } from '@stateforge-labs/session-ledger';

export interface WorktreeWatch {
    readonly root: Directory;
    readonly gitDir: Directory;
    readonly commonDir: Directory;
}

export type WorktreeLookup = { readonly kind: 'worktree'; readonly worktree: WorktreeWatch } | { readonly kind: 'no-repo' } | Unknown;

export function parseWorktreeWatch(input: unknown): Result<WorktreeWatch, ParseFailure> {
    const raw = parseText(input);
    if (raw.kind === 'err') {
        return raw;
    }
    const [top, gitDir, commonDir] = raw.value.split('\n').map((line) => line.trim());
    const root = parseDirectory(top);
    if (root.kind === 'err') {
        return root;
    }
    const git = parseDirectory(gitDir);
    if (git.kind === 'err') {
        return git;
    }
    const common = parseDirectory(commonDir);
    if (common.kind === 'err') {
        return common;
    }
    return ok({ root: root.value, gitDir: git.value, commonDir: common.value });
}
