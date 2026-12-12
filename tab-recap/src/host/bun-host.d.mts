import type { Platform } from './policy.d.mts';

export interface Host {
    readonly bunVersion: string;
    readonly execPath: string;
    readonly platform: Platform;
    readonly path: string;
}
export function platformOf(raw: string): Platform;
export function socketPathMax(platform?: Platform): number;
export function bunHost(running?: { readonly versions?: Readonly<Record<string, string | undefined>>; readonly version: string; readonly execPath: string; readonly platform: string; readonly env: Readonly<Record<string, string | undefined>> }): Host;
