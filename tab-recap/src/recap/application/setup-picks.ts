import { countOf, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { catalogFor } from '#src/i18n/index.ts';
import { TEXTS } from './setup-fields.ts';
import { choicesOf, isOption, partsOf, recapModelChoices } from './setting-options.ts';
import type { Choices, OptionCatalog } from './setting-options.ts';
import { fieldOf, modelTarget } from './setup-state.ts';
import type { Draft, FieldId, Setup } from './setup-state.ts';

export type PickEntry = { readonly kind: 'value'; readonly value: Text } | { readonly kind: 'hand'; readonly value: Text } | { readonly kind: 'other' };

export interface PickList {
    readonly choices: Choices;
    readonly entries: readonly PickEntry[];
}

const ENGLISH: OptionCatalog = catalogFor('en');
const ALONE: ReadonlySet<Text> = new Set([textOf('all'), textOf('focused')]);

export function currentOf(state: Setup, field: FieldId): Text {
    const target = modelTarget(state.draft, state.available);
    if (field === 'model') {
        return target === null ? textOf('') : state.draft.models[target];
    }
    return TEXTS[field]?.read(state.draft) ?? textOf('');
}

function choicesFor(state: Setup, field: FieldId, catalog: OptionCatalog): Choices | null {
    if (field === 'model') {
        const target = modelTarget(state.draft, state.available);
        return target === null ? null : recapModelChoices(target, state.lists, catalog);
    }
    const choices = choicesOf(state.draft, field, state.lists, catalog);
    return choices === null || choices.kind === 'number' || choices.kind === 'text' ? null : choices;
}

export function pickListOf(state: Setup, field: FieldId = fieldOf(state), catalog: OptionCatalog = ENGLISH): PickList | null {
    const choices = choicesFor(state, field, catalog);
    if (choices === null) {
        return null;
    }
    const current = currentOf(state, field);
    const custom: readonly PickEntry[] = choices.kind === 'choice' && isOption(choices, current) === 'refused' ? [{ kind: 'hand', value: current }] : [];
    const listed = choices.options.map((value): PickEntry => ({ kind: 'value', value }));
    const other: readonly PickEntry[] = choices.free === null ? [] : [{ kind: 'other' }];
    return { choices, entries: [...custom, ...listed, ...other] };
}

export function keepPick(state: Setup, field: FieldId, value: Text): Draft {
    const target = modelTarget(state.draft, state.available);
    if (field === 'model') {
        return target === null ? state.draft : { ...state.draft, models: { ...state.draft.models, [target]: value } };
    }
    return TEXTS[field]?.keep(state.draft, value) ?? state.draft;
}

export function startAt(list: PickList, current: Text): Count {
    const at = list.entries.findIndex((entry) => entry.kind !== 'other' && entry.value === current);
    return countOf(Math.max(0, at));
}

export const pickedOf = (list: PickList, current: Text): readonly Text[] => (list.choices.kind === 'multi' ? partsOf(current).filter((part) => list.choices.options.includes(part)) : []);

export function toggled(picked: readonly Text[], value: Text): readonly Text[] {
    if (ALONE.has(value)) {
        return picked.includes(value) ? [] : [value];
    }
    const kinds = picked.filter((each) => !ALONE.has(each));
    return kinds.includes(value) ? kinds.filter((each) => each !== value) : [...kinds, value];
}
