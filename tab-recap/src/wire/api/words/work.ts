import type { WordRoute } from '../types.ts';

export const WORK_TERMINAL = {
    compact: { kind: 'legacy', group: 'work', feature: null },
    handoff: { kind: 'legacy', group: 'work', feature: null },
    backend: { kind: 'legacy', group: 'work', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const WORK_DESKTOP = {
    settings: { kind: 'legacy', group: 'work', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;
