import type { WordRoute } from '../types.ts';

export const LOCAL_TERMINAL = {
    rollback: { kind: 'legacy', group: 'local', feature: null },
    eval: { kind: 'legacy', group: 'local', feature: null },
    autocompact: { kind: 'legacy', group: 'local', feature: null },
    hooks: { kind: 'legacy', group: 'local', feature: null },
    pane: { kind: 'legacy', group: 'local', feature: null },
    mcp: { kind: 'legacy', group: 'local', feature: null },
    'import-sessions': { kind: 'legacy', group: 'local', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;
