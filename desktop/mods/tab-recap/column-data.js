import { agents, focused, panes, spaces } from "herdr";
import { cachedColumn, rememberColumn } from "./column-cache.js";
import { columnFocus, columnOf, columnSnapshot, columnTarget } from "./column-model.js";
import { INTERVAL, ROLES } from "./constants.js";
import { copyPlace, copyShown } from "./copy-place.js";
import { debugFor } from "./debug.js";
import { Store } from "./store.js";

export const RECENT_SCOPES = 3;

export class ColumnData {
  constructor() {
    this.debug = debugFor(ROLES.column, () => ({ place: copyPlace(ROLES.column) }));
    this.wasHidden = false;
    this.store = new Store({ docLimit: RECENT_SCOPES, reportFetch: true, debug: this.debug, visible: () => this.visible(), mergeDoc: (tab, entry, previous) => this.save(tab, entry, previous) });
    this.tabs = new Map();
    this.tab = null;
    this.rendered = null;
    this.closed = false;
    this.cached = null;
  }

  start(cx) {
    cx.spawn(async (c) => {
      if (!this.closed) await this.store.start(c, (update) => this.changed(update), INTERVAL.poll);
    });
  }

  stop() {
    this.closed = true;
    this.store.stop();
    return this.debug?.close();
  }

  visible() {
    const shown = copyShown(ROLES.column);
    if (!shown) this.wasHidden = true;
    return shown;
  }

  save(tab, entry, previous) {
    const before = previous?.ready ? previous : this.cached?.recap.tab === tab ? this.cached : previous;
    const saved = columnSnapshot(tab, entry, before);
    const viewTab = [...this.tabs].findLast(([, scope]) => scope === tab)?.[0];
    if (saved.recap !== before?.recap) rememberColumn(viewTab, saved);
    this.debug?.log(saved.recap === before?.recap ? "cache.keep" : "cache.replace", {
      tab, state: entry.state, at: saved.revision, stale: saved.stale, writing: saved.writing,
    });
    return saved;
  }

  follow(cx) {
    const focus = focused();
    const previousTab = this.tab;
    const target = columnFocus(focus, panes(), spaces(), previousTab, agents());
    const tab = target.tab?.id ?? null;
    this.tab = tab;
    const rows = this.store.rows;
    const previous = this.tabs.get(tab) ?? null;
    const pinned = previous && (this.store.docOf(previous, null)?.ready || this.cached?.recap.tab === previous || rows.some((row) => row.tab === previous));
    const indexed = (pinned ? previous : columnTarget(target, rows)?.tab) ?? null;
    if (tab !== previousTab || indexed !== previous) this.cached = tab ? cachedColumn(tab, indexed) : null;
    const scope = indexed ?? this.cached?.recap.tab ?? null;
    if (scope && (previous !== scope || previousTab !== tab)) {
      this.tabs.delete(tab);
      this.tabs.set(tab, scope);
      if (this.tabs.size > RECENT_SCOPES) this.tabs.delete(this.tabs.keys().next().value);
    }
    if (this.debug?.enabled) this.debug.changed("focus.target", {
      reportedTab: focus?.tab ?? null, pane: focus?.pane ?? null, terminal: focus?.terminal ?? target.pane?.terminal ?? null, tab, scope,
    });
    const shown = this.visible();
    const resumed = shown && this.wasHidden;
    if (shown) this.wasHidden = false;
    this.wanted = scope;
    if (shown && this.store.running && this.store.indexState !== "loading" && this.store.tracked !== scope) {
      cx.spawn(async (c) => {
        await Promise.resolve();
        if (this.store.running && this.visible() && this.wanted === scope && this.store.tracked !== scope) await this.store.track(scope, c);
      });
    } else if (resumed && this.store.running) {
      cx.spawn(async (c) => {
        await Promise.resolve();
        if (this.store.running && this.visible() && this.wanted === scope) await this.store.reload(c);
      });
    }
    const current = this.store.docOf(scope, null);
    const snapshot = current?.ready ? current : this.cached?.recap.tab === scope ? this.cached : current;
    const pending = Boolean(scope && shown && (this.store.fetching.has(scope) || !current));
    return columnOf(target, rows, { scope, snapshot, pending, indexState: this.store.indexState, daemon: this.store.daemon });
  }

  changed(cx) {
    const model = this.follow(cx);
    return JSON.stringify(model) !== this.rendered;
  }

  render(cx) {
    const model = this.follow(cx);
    this.rendered = JSON.stringify(model);
    if (this.debug?.enabled) this.debug.changed("render", {
      place: copyPlace(ROLES.column), tab: model.tab?.id ?? null, scope: model.recapTab, empty: model.empty, notice: model.notice,
      revision: this.store.docOf(model.recapTab, null)?.revision ?? null,
      at: model.meta?.at ?? null, writing: model.meta?.writing ?? false, loading: model.loading, stale: model.stale,
      sections: model.groups.map((group) => group.sections.map((section) => [section.key, section.lines.length])),
    });
    return model;
  }
}
