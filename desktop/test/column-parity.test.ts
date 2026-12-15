import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { columnRecap } from '../mods/tab-recap/column-model.js';
import { linkify } from '../mods/tab-recap/column-links.js';
import doc from './fixtures/column-tab.json' with { type: 'json' };

const sharedView = createRequire(new URL('../../packages/recap-view/package.json', import.meta.url));
const ledger = sharedView('@stateforge-labs/session-ledger') as {
    renderRecap: (sections: typeof doc.tasks[number]['sections'], locale: 'en' | 'es') => string;
    sectionOf: (heading: string) => string | null;
};
const tui = sharedView('@stateforge-labs/recap-view/unstable/links.ts') as { linkify: typeof linkify };
const format = sharedView('@stateforge-labs/recap-view/unstable/wrap.ts') as {
    plain: Readonly<Record<string, (text: string) => string>>;
    plainMarkdown: (markdown: string, width: number, style: Readonly<Record<string, (text: string) => string>>, link: (text: string) => string) => string[];
};

interface RecapLine {
    readonly text: string;
    readonly bullet: boolean;
}

interface Section {
    readonly key: string;
    readonly lines: RecapLine[];
}

const selectedIds = new Map([
    ['Wiring the updated client…', 'f-wiring'],
    ['Approve the rollout window…', 'f-approval'],
    ['Mapped the existing fields…', 'f-map'],
    ['Keep the flag off by default…', 'f-flag'],
    ['Test expired cards…', 'f-test'],
]);

function tuiSections(lines: readonly string[]): Section[] {
    const sections: Section[] = [];
    for (const row of lines) {
        const heading = ledger.sectionOf(row);
        if (heading && row === row.toUpperCase()) {
            sections.push({ key: heading, lines: [] });
        } else if (row.trim() && row !== '—') {
            const bullet = row.startsWith('• ');
            const text = bullet ? row.slice(2) : row;
            sections.at(-1)?.lines.push({ text: selectedIds.get(text) ?? text, bullet });
        }
    }
    return sections;
}

function draw(locale: 'en' | 'es'): string[] {
    const task = doc.tasks[0];
    assert.ok(task);
    return format.plainMarkdown(ledger.renderRecap(task.sections, locale), 500, format.plain, (text) => text);
}

test('the same neutral tab document produces identical TUI and desktop section items', () => {
    const resolved = columnRecap(doc)?.groups[0]?.sections;
    assert.ok(resolved);
    const desktop = resolved.map(({ key, lines }) => ({ key, lines: lines.map(({ fact, text, bullet }) => ({ text: fact ?? text, bullet })) }));
    for (const id of selectedIds.values()) {
        const line: RecapLine | undefined = resolved.flatMap((section) => section.lines).find((item) => item.fact === id);
        const fact = doc.tasks.flatMap((task) => task.facts).find((entry) => entry.id === id);
        assert.ok(line && fact);
        assert.equal(line.text, fact.text);
    }
    assert.deepEqual(tuiSections(draw('en')), desktop);
    assert.deepEqual(tuiSections(draw('es')), desktop);
    assert.equal(desktop.find((section) => section.key === 'done')?.lines.length, 5);
    assert.ok(!desktop.some((section) => section.lines.some(({ text }) => text === 'Working ledger entry.')));
});

test('repository references and their labels match the TUI link resolver', () => {
    const first = { base: 'https://example.org/team/shop', branch: 'feat/checkout', forge: 'gitlab' } as const;
    const branch = { ...first, branch: 'feat/review' };
    const other = { ...first, base: 'https://example.org/team/other' };
    const line = 'Review !42, #7 and abc1234 on feat/checkout. Read `guide.md:8`, `feat/review` or https://example.org/notes.';
    for (const contexts of [[first], [first, branch], [first, other], []]) {
        assert.deepEqual(linkify(line, contexts), tui.linkify(line, contexts));
    }
});
