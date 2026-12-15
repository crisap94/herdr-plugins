import { agents, focused, panes, spaces } from "herdr";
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
    this.store = new Store({ docLimit: RECENT_SCOPES, debug: this.debug, visible: () => this.visible(), mergeDoc: (tab, entry, previous) => this.save(tab, entry, previous) });
    this.tabs = new Map();
    this.tab = null;
    this.rendered = null;
    this.closed = false;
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
    const saved = columnSnapshot(tab, entry, previous);
    this.debug?.log(saved.recap === previous?.recap ? "cache.keep" : "cache.replace", {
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
    const previous = this.tabs.get(tab);
    const pinned = previous && (this.store.docOf(previous, null)?.ready || rows.some((row) => row.tab === previous));
    const scope = (pinned ? previous : columnTarget(target, rows)?.tab) ?? null;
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
        if (this.store.running && this.visible() && this.wanted === scope && this.store.tracked !== scope) await this.store.track(scope, c);
      });
    } else if (resumed && scope && this.store.running) {
      cx.spawn(async (c) => { if (this.store.running && this.visible()) await this.store.reload(c); });
    }
    const snapshot = this.store.docOf(scope, null);
    return columnOf(target, rows, { scope, snapshot, indexState: this.store.indexState, daemon: this.store.daemon });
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
      at: model.meta?.at ?? null, writing: model.meta?.writing ?? false, stale: model.stale,
      sections: model.groups.map((group) => group.sections.map((section) => [section.key, section.lines.length])),
    });
    return model;
  }
}
