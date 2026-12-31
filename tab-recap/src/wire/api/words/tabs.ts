import type { WordRoute } from '../types.ts';

export const TABS_TERMINAL = {
    show: { kind: 'api', group: 'tabs', feature: 'tabs' },
    column: { kind: 'api', group: 'tabs', feature: 'columns' },
    columns: { kind: 'api', group: 'tabs', feature: 'columns' },
    refresh: { kind: 'api', group: 'tabs', feature: 'tabs' },
    configure: { kind: 'api', group: 'tabs', feature: 'settings' },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const TABS_DESKTOP = {
    refresh: { kind: 'api', group: 'tabs', feature: 'tabs' },
    doc: { kind: 'api', group: 'tabs', feature: 'tabs' },
} as const satisfies Readonly<Record<string, WordRoute>>;
