import type { WordRoute } from '../types.ts';

export const WORK_TERMINAL = {
    compact: { kind: 'api', group: 'work', feature: 'compactions' },
    handoff: { kind: 'api', group: 'work', feature: 'handoffs' },
    backend: { kind: 'api', group: 'work', feature: 'settings' },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const WORK_DESKTOP = {
    settings: { kind: 'api', group: 'work', feature: 'settings' },
} as const satisfies Readonly<Record<string, WordRoute>>;
