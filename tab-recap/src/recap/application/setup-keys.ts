import { changes, dirty } from './setup-changes.ts';
import { CHOICES, TEXTS } from './setup-fields.ts';
import { currentOf, keepPick, pickedOf, pickListOf, startAt, toggled } from './setup-picks.ts';
import { environmentName } from '@stateforge-labs/session-ledger';
import { countOf, type Count } from '@stateforge-labs/session-ledger';
import type { HarnessKind } from '#src/recap/domain/ids.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { fieldOf, JOB_FIELDS, modelTarget, rowOf, ROWS } from './setup-state.ts';
import type { Editing, FieldId, LanguageChange, Setup, Stepped, TestState } from './setup-state.ts';

export { changes, dirty, locksOf } from './setup-changes.ts';
export { pickListOf, type PickEntry, type PickList } from './setup-picks.ts';
export * from './setup-state.ts';

const ESC = String.fromCodePoint(0x1b);
const UP = new Set(['k', `${ESC}[A`, `${ESC}OA`]);
const DOWN = new Set(['j', `${ESC}[B`, `${ESC}OB`]);
const LEFT = new Set(['h', `${ESC}[D`, `${ESC}OD`]);
const RIGHT = new Set(['l', `${ESC}[C`, `${ESC}OC`]);

function enter(state: Setup): Setup {
    const field = fieldOf(state);
    if (state.locks[field] !== undefined) {
        return { ...state, note: 'locked' };
    }
    const { draft } = state;
    const choice = CHOICES[field];
    if (choice !== undefined) {
        return { ...state, note: null, editing: { kind: 'choice', at: choice.at(draft) } };
    }
    const list = pickListOf(state, field);
    if (list !== null) {
        const current = currentOf(state, field);
        return { ...state, note: null, editing: { kind: 'pick', at: startAt(list, current), picked: pickedOf(list, current) } };
    }
    const target = modelTarget(draft, state.available);
    if (field === 'model') {
        return target === null ? { ...state, note: 'no-agent' } : { ...state, note: null, editing: { kind: 'text', buffer: draft.models[target] } };
    }
    return { ...state, note: null, editing: { kind: 'text', buffer: TEXTS[field]?.read(draft) ?? draft.recapLanguage } };
}

function confirmText(state: Setup, buffer: Text): Setup {
    const { draft } = state;
    const row = fieldOf(state);
    const done = { ...state, editing: null, note: null };
    const text = TEXTS[row];
    if (text !== undefined) {
        return { ...done, draft: text.keep(draft, buffer) };
    }
    const target = modelTarget(draft, state.available);
    return target === null ? done : { ...done, draft: { ...draft, models: { ...draft.models, [target]: textOf(buffer.trim()) } } };
}

function confirmChoice(state: Setup, at: Count): Setup {
    const done = { ...state, editing: null, note: null };
    const choice = CHOICES[fieldOf(state)];
    return choice === undefined ? done : { ...done, draft: choice.keep(state.draft, at) };
}

const choiceCount = (field: FieldId): Count => CHOICES[field]?.size ?? countOf(0);

function editChoice(state: Setup, at: Count, key: Text): Setup {
    if (key === '\r') {
        return confirmChoice(state, at);
    }
    const size = choiceCount(fieldOf(state));
    const by = (UP.has(key) ? -1 : 0) + (DOWN.has(key) ? 1 : 0);
    return by === 0 ? state : { ...state, editing: { kind: 'choice', at: countOf((at + by + size) % size) } };
}

function confirmPick(state: Setup, at: Count, picked: readonly Text[]): Setup {
    const field = fieldOf(state);
    const list = pickListOf(state, field);
    const entry = list?.entries[at];
    const done = { ...state, editing: null, note: null };
    if (list === null || entry === undefined) {
        return done;
    }
    if (list.choices.kind === 'multi') {
        return { ...done, draft: keepPick(state, field, textOf(picked.join(','))) };
    }
    if (entry.kind === 'other') {
        return { ...state, note: null, editing: { kind: 'text', buffer: currentOf(state, field) } };
    }
    return entry.kind === 'hand' ? done : { ...done, draft: keepPick(state, field, entry.value) };
}

function pickToggled(state: Setup, at: Count, picked: readonly Text[]): Setup {
    const list = pickListOf(state);
    const entry = list?.entries[at];
    return list?.choices.kind === 'multi' && entry?.kind === 'value' ? { ...state, editing: { kind: 'pick', at, picked: toggled(picked, entry.value) } } : state;
}

function pickMoved(state: Setup, at: Count, picked: readonly Text[], key: Text): Setup {
    const size = pickListOf(state)?.entries.length ?? 0;
    const by = (UP.has(key) ? -1 : 0) + (DOWN.has(key) ? 1 : 0);
    return by === 0 || size === 0 ? state : { ...state, editing: { kind: 'pick', at: countOf((at + by + size) % size), picked } };
}

function editPick(state: Setup, at: Count, picked: readonly Text[], key: Text): Setup {
    if (key === '\r') {
        return confirmPick(state, at, picked);
    }
    return key === ' ' ? pickToggled(state, at, picked) : pickMoved(state, at, picked, key);
}

function editText(state: Setup, buffer: Text, key: Text): Setup {
    const typed = (text: Text): Setup => ({ ...state, editing: { kind: 'text', buffer: text }, note: null });
    if (key === '\r') {
        return confirmText(state, buffer);
    }
    if (key === '\u007f' || key === '\b') {
        return typed(textOf(Array.from(buffer).slice(0, -1).join('')));
    }
    if (key === '\u0015') {
        return typed(textOf(''));
    }
    return !key.startsWith(ESC) && Array.from(key).every((char) => (char.codePointAt(0) ?? 0) >= 0x20 && char !== '\u007f') ? typed(textOf(buffer + key)) : state;
}

function editKey(state: Setup, editing: Editing, key: Text): Stepped {
    if (key === ESC || key === '\u0003') {
        return { state: { ...state, editing: null, note: null }, effects: [] };
    }
    const edits: Readonly<Record<Editing['kind'], () => Setup>> = {
        choice: () => (editing.kind === 'choice' ? editChoice(state, editing.at, key) : state),
        pick: () => (editing.kind === 'pick' ? editPick(state, editing.at, editing.picked, key) : state),
        text: () => (editing.kind === 'text' ? editText(state, editing.buffer, key) : state),
    };
    const next = edits[editing.kind]();
    return { state: next, effects: [] };
}

function leave(state: Setup): Stepped {
    if (dirty(state) === 'dirty' && state.asked === 'not-asked') {
        return { state: { ...state, asked: 'asked', note: 'unsaved' }, effects: [] };
    }
    return { state, effects: [{ kind: 'close' }] };
}

const LANGUAGE_KEYS = [environmentName(textOf('TAB_RECAP_RECAP_LANG')), environmentName(textOf('TAB_RECAP_LOCALE'))];

function save(state: Setup): Stepped {
    const values = changes(state);
    if (values.size === 0) {
        return { state: { ...state, note: 'nothing' }, effects: [] };
    }
    const language: LanguageChange = LANGUAGE_KEYS.some((key) => values.has(key)) ? 'changed' : 'kept';
    return { state, effects: [{ kind: 'save', values, language }] };
}

function startTest(state: Setup): Stepped {
    if (state.test.kind === 'running') {
        return { state, effects: [] };
    }
    return { state: { ...state, test: { kind: 'running' } }, effects: [{ kind: 'test', draft: state.draft, available: state.available ?? [] }] };
}

type Direction = -1 | 1;

function move(state: Setup, by: Direction): Setup {
    return { ...state, row: countOf(Math.min(ROWS.length - 1, Math.max(0, state.row + by))), note: null };
}

function across(state: Setup, by: Direction): Setup {
    const parts = JOB_FIELDS[rowOf(state)]?.length ?? 0;
    return parts === 0 ? state : { ...state, part: countOf(Math.min(parts - 1, Math.max(0, state.part + by))), note: null };
}

const QUIT = new Set(['q', ESC, '\u0003']);

const stay = (state: Setup): Stepped => ({ state, effects: [] });

const COMMANDS: Readonly<Record<string, (state: Setup) => Stepped>> = {
    s: save,
    t: startTest,
    '\r': (state) => stay(enter(state)),
    ...Object.fromEntries([...UP].map((key) => [key, (state: Setup): Stepped => stay(move(state, -1))])),
    ...Object.fromEntries([...DOWN].map((key) => [key, (state: Setup): Stepped => stay(move(state, 1))])),
    ...Object.fromEntries([...LEFT].map((key) => [key, (state: Setup): Stepped => stay(across(state, -1))])),
    ...Object.fromEntries([...RIGHT].map((key) => [key, (state: Setup): Stepped => stay(across(state, 1))])),
};

export function step(state: Setup, key: Text): Stepped {
    if (state.editing !== null) {
        return editKey({ ...state, asked: 'not-asked' }, state.editing, key);
    }
    if (QUIT.has(key)) {
        return leave(state);
    }
    return (COMMANDS[key] ?? stay)({ ...state, asked: 'not-asked', note: state.asked === 'asked' ? null : state.note });
}

export const withAvailable = (state: Setup, available: readonly HarnessKind[]): Setup => ({ ...state, available });

export const tested = (state: Setup, test: TestState): Setup => ({ ...state, test });

export function saved(state: Setup, failure: Text | null, language: LanguageChange): Setup {
    return failure === null
        ? { ...state, stored: state.draft, note: language === 'changed' ? 'rewriting' : 'saved', asked: 'not-asked' }
        : { ...state, note: { failed: failure } };
}
