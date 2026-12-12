import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const READER = /readRecap\(|\.ledger\.|ledger\.openOf|\.stories\.read\(/;

const SCOPED: Readonly<Record<string, string>> = {
    'src/adapters/db/scoped-reads.ts': 'the scoping layer itself',
    'src/adapters/desktop/publisher.ts': 'GuiPublisher.document reads the scoped records serveDesktopWith hands it',
    'src/daemon/view/frames.ts': 'frameSource composes through scopedStore',
    'src/recap/application/expanded-view.ts': 'ExpandedModel is built over scopedStore and resolves composed ids',
    'src/daemon/refresh-status.ts': 'refreshVia is handed scoped records by wire()',
    'src/recap/application/setup-changes.ts': 'requestRewrites reads the store it is handed; the daemon hands a scoped one, the setup reader store reads raw (S1 Behaviour 16)',
    'src/recap/application/handoff-flow.ts': 'wireHandoffs gets scopedStore',
    'src/recap/application/handoff-source.ts': 'the live resolver reads the scoped records and ledger handed to it',
    'src/daemon/autocompact.ts': 'wireAutocompact gets scopedStore',
    'src/daemon/commands/save-settings.ts': 'the rewrites after a language change read scopedStore(wired.store)',
    'src/recap/application/lane-facts.ts': 'laneTokens reads scoped records and ledger',
};

const RAW: Readonly<Record<string, string>> = {
    'src/adapters/db/import/import-files.ts': 'import',
    'src/adapters/db/import/import-rows.ts': 'import',
    'src/adapters/agent/caller-source.ts': 'the agent reads the rows of the scope its caller resolved to',
    'src/adapters/db/ledger-additions.ts': 'the store adapter',
    'src/adapters/db/recap-read.ts': 'the store adapter',
    'src/adapters/db/recap-records.ts': 'the store adapter',
    'src/adapters/db/stories.ts': 'the store adapter',
    'src/adapters/desktop/publishing-records.ts': 'a pass-through that publishes after writes',
    'src/daemon/owned-store.ts': 'a pass-through that claims tabs',
    'src/ports/guarded-reads.ts': 'the guard every store read goes through',
    'src/daemon/curate.ts': 'the curator sees raw scope records',
    'src/recap/application/curate.ts': 'the curator sees raw scope records',
    'src/recap/application/compaction-briefing.ts': 'compaction briefs read the task they are given',
    'src/recap/application/compact-preview.ts': 'the preview reads the task it is given',
    'src/recap/application/replay.ts': 'replay runs the engine on raw rows',
    'src/adapters/agent/ledger.ts': 'the agent tools read the scope the caller resolves to, as the restore does',
    'src/recap/application/agent-tools.ts': 'the agent tools reach the ledger through AgentLedger, for the scope the caller resolves to',
    'src/recap/application/ask-restart.ts': 'the asks ledger, not a recap ledger',
    'src/recap/application/closed-lane-source.ts': 'a closed lane reads the rows its tab kept',
    'src/adapters/hooks/feed-facts.ts': 'the change feed reads the tasks of the caller\'s own session scope',
    'src/recap/application/handoff-print.ts': 'the print reader store reads raw in S1 (Behaviour 16)',
};

function filesUnder(dir: string): readonly string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            return filesUnder(path);
        }
        return entry.name.endsWith('.ts') ? [path] : [];
    });
}

test('every recap reader is scoped or listed raw', () => {
    const readers = ['src', 'bin'].flatMap((dir) => filesUnder(join(ROOT, dir))).filter((path) => READER.test(readFileSync(path, 'utf8'))).map((path) => relative(ROOT, path)).toSorted();
    const unlisted = readers.filter((path) => (path in SCOPED) === (path in RAW));
    assert.deepEqual(unlisted, [], 'each reader is in exactly one table');
    const gone = [...Object.keys(SCOPED), ...Object.keys(RAW)].filter((path) => !readers.includes(path));
    assert.deepEqual(gone, [], 'every listed file still reads a recap');
});

test('the composition files write nothing', () => {
    const files = ['src/recap/application/scope-view.ts', 'src/adapters/db/scoped-reads.ts', 'src/engine/scope-book.ts', 'src/adapters/job/scope-display.ts'];
    for (const file of files) {
        const text = readFileSync(join(ROOT, file), 'utf8');
        assert.ok(!/INSERT|UPDATE|DELETE|writeTransaction|connect\(|Database\(/.test(text), file);
    }
});
