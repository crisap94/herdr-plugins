import type { WordRoute } from '../types.ts';

export const LIFECYCLE_TERMINAL = {
    start: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    startup: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    ensure: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    stop: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    toggle: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    status: { kind: 'api', group: 'lifecycle', feature: 'daemon' },
} as const satisfies Readonly<Record<string, WordRoute>>;

export const LIFECYCLE_DESKTOP = {
    ensure: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    start: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    stop: { kind: 'api', group: 'lifecycle', feature: 'hosts' },
    status: { kind: 'api', group: 'lifecycle', feature: 'daemon' },
} as const satisfies Readonly<Record<string, WordRoute>>;
