import type { WordRoute } from '../types.ts';

export const TABS_TERMINAL = {
    show: { kind: 'legacy', group: 'tabs', feature: null },
    column: { kind: 'legacy', group: 'tabs', feature: null },
    columns: { kind: 'legacy', group: 'tabs', feature: null },
    refresh: { kind: 'legacy', group: 'tabs', feature: null },
    configure: { kind: 'legacy', group: 'tabs', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const TABS_DESKTOP = {
    refresh: { kind: 'legacy', group: 'tabs', feature: null },
    doc: { kind: 'legacy', group: 'tabs', feature: null },
} as const satisfies Readonly<Record<string, WordRoute>>;
