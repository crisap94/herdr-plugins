import type { BackendId, Text, Unknown } from '@stateforge-labs/session-ledger';

export interface ModelPick {
    readonly slug: Text;
    readonly name: Text;
}

export type ModelLists = Readonly<Partial<Record<BackendId, readonly ModelPick[]>>>;

export type ModelListing = { readonly kind: 'listed'; readonly models: readonly Text[] } | Unknown;

export interface ModelLister {
    list(): Promise<ModelListing>;
}

export type ModelCache = { readonly kind: 'cached'; readonly models: readonly Text[] } | { readonly kind: 'absent' };

export interface ModelListFile {
    read(): ModelCache;
    keep(models: readonly Text[]): void;
}
