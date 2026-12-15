import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blankRecap, instant, must, sectionOf, textOf } from '../../packages/session-ledger/src/index.ts';
import { linkify as tuiLinks } from '../../packages/recap-view/src/links.ts';
import { parseBranchName, parseWebBase } from '../../packages/recap-view/src/index.ts';
import { plain } from '../../packages/recap-view/src/wrap.ts';
import { present } from '../../tab-recap/src/view-model/present.ts';
import { messagesFor } from '../../tab-recap/src/i18n/index.ts';
import { parsePaneId, parseTabId } from '../../tab-recap/src/recap/domain/ids.ts';
import { parseTabViewRecord } from '../../tab-recap/src/ports/tab-views.ts';
import { columnRecap } from '../../desktop/mods/tab-recap/column-model.js';
import { linkify } from '../../desktop/mods/tab-recap/column-links.js';
import doc from '../../desktop/test/fixtures/column-tab.json' with { type: 'json' };

declare global {
    const Bun: { stringWidth(text: string): number };
}

interface RecapLine {
    readonly text: string;
    readonly bullet: boolean;
}

interface Section {
    readonly key: string;
    readonly lines: RecapLine[];
}

function tuiSections(lines: readonly string[]): Section[] {
    const sections: Section[] = [];
    for (const row of lines.slice(lines.findIndex((line) => line.startsWith('TAB RECAP') || line.startsWith('RESUMEN DE PESTAÑA')) + 1)) {
        const heading = sectionOf(textOf(row));
        if (heading && row === row.toUpperCase()) {
            sections.push({ key: heading, lines: [] });
        } else if (row.trim() && row !== '—') {
            const bullet = row.startsWith('• ');
            sections.at(-1)?.lines.push({ text: bullet ? row.slice(2) : row, bullet });
        }
    }
    return sections;
}

function draw(locale: 'en' | 'es'): string[] {
    const view = must(parseTabViewRecord({
        tab: doc.tab, column: null, at: doc.at,
        lanes: doc.lanes.map((lane) => ({ ...lane, context: null, web: null })),
    }));
    const recap = {
        ...blankRecap(must(parseTabId(doc.tab))), at: instant(doc.recapAt), backend: textOf(doc.backend),
        tasks: doc.tasks.map((task) => ({
            id: textOf(task.id), name: textOf(task.name), markdown: textOf(''), sessions: doc.lanes.map((lane) => must(parsePaneId(lane.pane))),
            sections: {
                goal: textOf(task.sections.goal), now: task.sections.now.map(textOf), needs: task.sections.needs.map(textOf),
                done: task.sections.done.map(textOf), decisions: task.sections.decisions.map(textOf), next: task.sections.next.map(textOf),
                links: task.sections.links.map(textOf), rules: task.sections.rules.map(textOf),
            },
        })),
    };
    return present({ tab: view, recap, messages: messagesFor(locale), notes: new Map(), warnings: [], now: doc.at, style: plain }, 500, () => null);
}

test('the same neutral tab document produces identical TUI and desktop section items', () => {
    const desktop = columnRecap(doc)?.groups[0]?.sections.map(({ key, lines }) => ({ key, lines }));
    assert.ok(desktop);
    assert.deepEqual(tuiSections(draw('en')), desktop);
    assert.deepEqual(tuiSections(draw('es')), desktop);
    assert.equal(desktop.find((section) => section.key === 'done')?.lines.length, 5);
    assert.ok(!desktop.some((section) => section.lines.some(({ text }) => text === 'Working ledger entry.')));
});

test('repository references and their labels match the TUI link resolver', () => {
    const first = { base: parseWebBase('https://example.org/team/shop'), branch: parseBranchName('feat/checkout'), forge: 'gitlab' } as const;
    const branch = { ...first, branch: parseBranchName('feat/review') };
    const other = { ...first, base: parseWebBase('https://example.org/team/other') };
    const line = 'Review !42, #7 and abc1234 on feat/checkout. Read `guide.md:8`, `feat/review` or https://example.org/notes.';
    for (const contexts of [[first], [first, branch], [first, other], []]) {
        assert.deepEqual(linkify(line, contexts), tuiLinks(line, contexts));
    }
});
