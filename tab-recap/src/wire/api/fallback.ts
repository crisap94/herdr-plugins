import type { ErrorWord } from './errors.ts';
import type { Feature } from './features.ts';
import type { HealthJson, OldHealthJson } from './types.ts';

export type FallbackReason = 'not-found' | 'missing-feature' | 'older-plugin';
export interface Probe { readonly status: number; readonly error: ErrorWord | null }
export type HealthAnswer = HealthJson | OldHealthJson;

const featuresOf = (health: HealthAnswer): readonly Feature[] | null => ('features' in health ? health.features : null);

export function fallbackReason(probe: Probe | null, health: HealthAnswer | null, feature: Feature, clientPlugin: string): FallbackReason | null {
    if (health === null) {
        return null;
    }
    const features = featuresOf(health);
    if (features === null || !features.includes(feature)) {
        return 'missing-feature';
    }
    if ('plugin' in health && health.plugin.localeCompare(clientPlugin, undefined, { numeric: true }) < 0) {
        return 'older-plugin';
    }
    return probe !== null && probe.status === 404 && probe.error === 'not-found' ? 'not-found' : null;
}
