import { knownOr, type GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { must } from '@stateforge-labs/session-ledger';
import { parseCount } from '@stateforge-labs/session-ledger';
import { blankRecap, type Count, type Recap } from '@stateforge-labs/session-ledger';
import type { Messages } from '#src/i18n/index.ts';
import type { SessionHistory, SessionShare } from '#src/ports/session-history.ts';
import { SHARED_PREFIX, panesOf, withShared } from '#src/recap/application/shared-view.ts';
import type { TabViewRecord, TabViewStore } from '#src/ports/tab-views.ts';
import { BLANK_READS, type GuiReads } from '#src/recap/application/gui-tab-reads.ts';
import { guiTabOf } from '#src/recap/application/gui-tab-build.ts';
import { mergeRemote, remoteIndexRow, type RemoteSide } from '#src/recap/application/gui-remote-merge.ts';
import type { RemoteRecaps } from '#src/recap/application/remote-recaps.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import { fitGuiTab } from '#src/recap/domain/gui-fit.ts';
import { GUI_TAB_LIMIT, encodeGuiTab, guiFileName, parseGuiIndex, type GuiIndex, type GuiTab } from '#src/recap/domain/gui-tab.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parseNonEmptyText, textOf, type NonEmptyText } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import { writeAtomically } from '../os/atomic-file.ts';
import type { DaemonBus } from '../api/bus.ts';

const INDEX = 'index.json';
const limit = must(parseCount(GUI_TAB_LIMIT));

export interface GuiPublisherDeps {
    readonly dir: Directory;
    readonly records: GuardedRecapRecords;
    readonly views: TabViewStore;
    readonly now: () => Instant;
    readonly reads?: (tab: ScopeId, view: TabViewRecord | null) => GuiReads;
    readonly log: (line: NonEmptyText) => void;
    readonly bus?: DaemonBus;
    readonly shared?: SessionHistory;
    readonly messages?: Messages;
    readonly share?: () => SessionShare;
    readonly remote?: Pick<RemoteRecaps, 'sidesOf'>;
}

interface Composition {
    readonly local: GuiTab;
    readonly sides: readonly RemoteSide[];
    readonly merged: GuiTab;
}

interface Dropped {
    readonly document: GuiTab;
    readonly dropped: Count;
}

const sizeOf = (document: GuiTab): Count => must(parseCount(Buffer.byteLength(JSON.stringify(document))));

function droppedToFit(document: GuiTab, dropped: Count = must(parseCount(0))): Dropped {
    const last = document.tasks.at(-1);
    if (last === undefined || !last.id.startsWith(SHARED_PREFIX) || sizeOf(document) <= limit) {
        return { document, dropped };
    }
    const tasks = document.tasks.slice(0, -1);
    return droppedToFit({ ...document, tasks, groups: document.groups.filter((group) => group.task !== last.id) }, must(parseCount(dropped + 1)));
}

function rowsOn(dir: Directory): GuiIndex {
    try {
        const parsed = parseGuiIndex(JSON.parse(readFileSync(join(dir, INDEX), 'utf8')));
        return parsed.kind === 'ok' ? parsed.value : [];
    } catch {
        return [];
    }
}

export class GuiPublisher {
    private readonly deps: GuiPublisherDeps;

    constructor(deps: GuiPublisherDeps) {
        this.deps = deps;
    }

    document(tab: ScopeId): GuiTab | null {
        return this.composition(tab)?.merged ?? null;
    }

    private composition(tab: ScopeId): Composition | null {
        const recap = knownOr(this.deps.records.readRecap(tab), null);
        const view = this.deps.views.readTab(tab);
        const sides = this.deps.remote?.sidesOf(tab) ?? [];
        if (recap === null && view === null && sides.length === 0) { return null; }
        const reads = this.deps.reads === undefined ? BLANK_READS : this.deps.reads(tab, view);
        const now = this.deps.now();
        const local = guiTabOf(this.composed(tab, view, recap ?? blankRecap(tab)), view, now, reads);
        return { local, sides, merged: mergeRemote(local, sides, now) };
    }

    private composed(tab: ScopeId, view: TabViewRecord | null, own: Recap): Recap {
        const { shared, messages, share } = this.deps;
        if (shared === undefined || messages === undefined || share === undefined || share() === 'off') { return own; }
        return withShared(own, shared.sharedFor(tab, panesOf(own, view)), messages, 'on');
    }

    publish(tab: ScopeId): void {
        try {
            this.write(tab);
        } catch (error) {
            this.deps.log(must(parseNonEmptyText(`gui: tab ${tab} not published: ${error instanceof Error ? error.message : String(error)}`)));
        }
    }

    private write(tab: ScopeId): void {
        const composition = this.composition(tab);
        if (composition === null) { return; }
        const { document, dropped } = droppedToFit(composition.merged);
        if (dropped > 0) {
            this.deps.log(must(parseNonEmptyText(`gui: tab ${tab} dropped ${dropped} shared tasks to fit`)));
        }
        const fitted = fitGuiTab(document, limit);
        if (fitted.cuts.length > 0) {
            this.deps.log(must(parseNonEmptyText(`gui: tab ${tab} was cut to fit: ${fitted.cuts.map((each) => `${each.part} ${each.kept}/${each.total}`).join(', ')}`)));
        }
        const encoded = encodeGuiTab(fitted);
        if (encoded.kind === 'err') {
            this.deps.log(must(parseNonEmptyText(`gui: tab ${tab} is ${encoded.error.bytes} bytes, over the limit: not published`)));
            return;
        }
        writeAtomically(fsPathOf(join(this.deps.dir, guiFileName(tab))), textOf(encoded.value));
        this.deps.bus?.publish('tab', tab);
        const others = rowsOn(this.deps.dir).filter((row) => row.tab !== tab);
        writeAtomically(fsPathOf(join(this.deps.dir, INDEX)), textOf(JSON.stringify({ version: 1, tabs: [remoteIndexRow(document, composition.local, composition.sides), ...others] })));
        this.deps.bus?.publish('index', null);
    }
}
