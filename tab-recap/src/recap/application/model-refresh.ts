import { countOf, type Count, type Unknown } from '@stateforge-labs/session-ledger';
import type { ModelListFile, ModelLister } from '#src/ports/model-lists.ts';

export type Refreshed = { readonly kind: 'kept'; readonly count: Count } | { readonly kind: 'empty' } | Unknown;

export async function refreshModels(lister: ModelLister, file: ModelListFile): Promise<Refreshed> {
    const listed = await lister.list();
    if (listed.kind !== 'listed') {
        return listed;
    }
    if (listed.models.length === 0) {
        return { kind: 'empty' };
    }
    file.keep(listed.models);
    return { kind: 'kept', count: countOf(listed.models.length) };
}
