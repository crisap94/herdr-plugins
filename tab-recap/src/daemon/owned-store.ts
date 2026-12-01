import { must, type Text, type Unknown } from '@stateforge-labs/session-ledger';
import type { Advance, FailedRun, LastRun, RecordedRun, Recap } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { AllHidden } from '#src/adapters/desktop/all-hidden.ts';
import type { DesktopServing } from '#src/adapters/desktop/frontend.ts';
import { PublishingRecords } from '#src/adapters/desktop/publishing-records.ts';
import { PublishingViews } from '#src/adapters/desktop/publishing-views.ts';
import type { GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import type { HostedId, RecapHostName, TabOwners } from '#src/ports/recap-host.ts';
import type { LiveLanes, LiveLanesRead, TabViewRecord, TabViewStore } from '#src/ports/tab-views.ts';
import { parseTabId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { publishedViews } from '#src/engine/scope-book.ts';

export type OwnerFor = (tab: ScopeId) => RecapHostName;

export interface TabsOnBoards {
    hostOfTab(tab: ScopeId): RecapHostName | null;
    followedByShape(id: HostedId): RecapHostName | null;
}

type Claim = <T>(tab: ScopeId, work: () => T) => T;

class OwnedRecords implements GuardedRecapRecords {
    private readonly inner: GuardedRecapRecords;
    private readonly claim: Claim;

    constructor(inner: GuardedRecapRecords, claim: Claim) {
        this.inner = inner;
        this.claim = claim;
    }

    readRecap(tab: ScopeId): Recap | null | Unknown {
        return this.inner.readRecap(tab);
    }

    lastRunOf(tab: ScopeId): LastRun | null | Unknown {
        return this.inner.lastRunOf(tab);
    }

    beginRun(tab: ScopeId, backend: Text | null, at: Instant): void {
        this.claim(must(parseTabId(tab)), () => { this.inner.beginRun(tab, backend, at); });
    }

    recordRun(run: RecordedRun): void {
        this.claim(run.scope, () => { this.inner.recordRun(run); });
    }

    failRun(run: FailedRun): void {
        this.claim(run.scope, () => { this.inner.failRun(run); });
    }

    advance(move: Advance): void {
        this.claim(move.scope, () => { this.inner.advance(move); });
    }
}

class OwnedViews implements TabViewStore, LiveLanes {
    private readonly inner: TabViewStore & LiveLanes;
    private readonly claim: Claim;

    constructor(inner: TabViewStore & LiveLanes, claim: Claim) {
        this.inner = inner;
        this.claim = claim;
    }

    readTab(tab: ScopeId): TabViewRecord | null {
        return this.inner.readTab(tab);
    }

    tabOf(pane: SessionKey): ScopeId | null {
        return this.inner.tabOf(pane);
    }

    liveLanes(): LiveLanesRead {
        return this.inner.liveLanes();
    }

    writeTab(view: TabViewRecord): void {
        this.claim(must(parseTabId(view.tab)), () => { this.inner.writeTab(view); });
    }
}

class HostLanes implements TabViewStore, LiveLanes {
    private readonly inner: TabViewStore & LiveLanes;
    private readonly owners: TabOwners;
    private readonly host: RecapHostName;

    constructor(inner: TabViewStore & LiveLanes, owners: TabOwners, host: RecapHostName) {
        this.inner = inner;
        this.owners = owners;
        this.host = host;
    }

    readTab(tab: ScopeId): TabViewRecord | null {
        return this.inner.readTab(tab);
    }

    tabOf(pane: SessionKey): ScopeId | null {
        return this.inner.tabOf(pane);
    }

    liveLanes(): LiveLanesRead {
        const read = this.inner.liveLanes();
        if (read.kind !== 'read') {
            return read;
        }
        const mine = this.owners.owned(this.host);
        return { kind: 'read', lanes: read.lanes.filter((lane) => mine.has(lane.tab)) };
    }

    writeTab(view: TabViewRecord): void {
        this.inner.writeTab(view);
    }
}

export function ownedLanes(views: TabViewStore & LiveLanes, owners: TabOwners, host: RecapHostName): TabViewStore & LiveLanes {
    return new HostLanes(views, owners, host);
}

export function ownerForOf(owners: TabOwners, router: TabsOnBoards, storeHost: RecapHostName): OwnerFor {
    return (tab) => owners.ownerOf(tab) ?? router.hostOfTab(tab) ?? router.followedByShape(tab) ?? storeHost;
}

export function ownedStore(opened: Store, ownerFor: OwnerFor): Store {
    const claim: Claim = (tab, work) => opened.tabHosts.claimWith(tab, ownerFor(tab), work);
    return { ...opened, records: new OwnedRecords(opened.records, claim), views: new OwnedViews(opened.views, claim) };
}

export class DesktopGate {
    private readonly owners: TabOwners;
    private serving: DesktopServing | null = null;

    constructor(owners: TabOwners) {
        this.owners = owners;
    }

    owns(tab: ScopeId): Presence {
        return this.owners.ownerOf(tab) === 'desktop' ? 'present' : 'absent';
    }

    serve(serving: DesktopServing): void {
        this.serving = serving;
    }

    publish(tab: ScopeId): void {
        if (this.owns(tab) === 'present') {
            this.serving?.publish(tab);
        }
    }

    close(): void {
        const open = this.serving;
        this.serving = null;
        open?.close();
    }
}

export interface SharedParts {
    readonly owned: Store;
    readonly opened: Store;
    readonly gate: DesktopGate;
    readonly terminal: Presence;
}

export function sharedStore(parts: SharedParts): Store {
    const laned = (tab: ScopeId): Presence => ((parts.owned.views.readTab(tab)?.lanes.length ?? 0) > 0 ? 'present' : 'absent');
    const publish = (tab: ScopeId): void => { publishedViews(parts.owned.scopes, tab, laned).forEach((view) => { parts.gate.publish(view); }); };
    parts.owned.scopes.onAttach((view) => { parts.gate.publish(view); });
    return {
        ...parts.owned,
        records: new PublishingRecords(parts.owned.records, publish),
        views: new PublishingViews(parts.owned.views, publish),
        visibility: parts.terminal === 'present' ? parts.opened.visibility : new AllHidden(),
        close: (): void => { parts.gate.close(); parts.opened.close(); },
    };
}

export function hostView(shared: Store, opened: Store, host: RecapHostName): Store {
    return { ...shared, visibility: host === 'terminal' ? opened.visibility : new AllHidden(), views: ownedLanes(shared.views, opened.tabHosts, host) };
}
