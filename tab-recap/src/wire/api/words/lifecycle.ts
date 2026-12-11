import type { WordRoute } from '../types.ts';

export const LIFECYCLE_TERMINAL = {
    start: { kind: 'legacy', group: 'lifecycle', feature: null },
    startup: { kind: 'legacy', group: 'lifecycle', feature: null },
    ensure: { kind: 'legacy', group: 'lifecycle', feature: null },
    stop: { kind: 'legacy', group: 'lifecycle', feature: null },
    toggle: { kind: 'legacy', group: 'lifecycle', feature: null },
    status: { kind: 'legacy', group: 'lifecycle', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const LIFECYCLE_DESKTOP = {
    ensure: { kind: 'legacy', group: 'lifecycle', feature: null },
    start: { kind: 'legacy', group: 'lifecycle', feature: null },
    stop: { kind: 'legacy', group: 'lifecycle', feature: null },
    status: { kind: 'legacy', group: 'lifecycle', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;
