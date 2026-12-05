import { countOf, textOf, type Text } from '@stateforge-labs/session-ledger';
import { settingIds } from '#src/daemon/desktop-settings-model.ts';
import { readSettings, saveSettings } from '#src/daemon/desktop-settings.ts';
import { USAGE_EXIT } from '#src/recap/domain/handoff-outcome.ts';

const OK = 0;
const FAILED = 1;
const SET = 'set';

function assignmentsOf(words: readonly string[]): ReadonlyMap<Text, Text> | null {
    const pairs = words.map((word): readonly [Text, Text] | null => {
        const at = word.indexOf('=');
        return at <= 0 ? null : [textOf(word.slice(0, at)), textOf(word.slice(at + 1))];
    });
    return pairs.length === 0 || pairs.some((pair) => pair === null) ? null : new Map(pairs.flatMap((pair) => (pair === null ? [] : [pair])));
}

export function settingsCommand(words: readonly string[]): number {
    if (words.length === 0) {
        console.log(readSettings());
        return OK;
    }
    const assignments = words[0] === SET ? assignmentsOf(words.slice(1)) : null;
    if (assignments === null) {
        console.error(`tab-recap: 2 — settings [set ${settingIds.map((id) => `${id}=…`).slice(0, 2).join(' ')} …]`);
        return USAGE_EXIT;
    }
    const saved = saveSettings(assignments);
    console.log(saved.report);
    return saved.rejected === countOf(0) ? OK : FAILED;
}
