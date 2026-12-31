import type { WordRoute } from '../types.ts';

export const LOCAL_TERMINAL = {
    rollback: { kind: 'local', group: 'local', feature: null },
    eval: { kind: 'local', group: 'local', feature: null },
    autocompact: { kind: 'local', group: 'local', feature: null },
    hooks: { kind: 'local', group: 'local', feature: null },
    pane: { kind: 'local', group: 'local', feature: null },
    mcp: { kind: 'local', group: 'local', feature: null },
    'import-sessions': { kind: 'local', group: 'local', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;
