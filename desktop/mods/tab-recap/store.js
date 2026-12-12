import { readTextFile, watchFolder } from "herdr";
import { DOC_VERSIONS, HTTP, MODE, NEWER, PATHS, ROUTE, TOPIC } from "./constants.js";
import { api, tabRoute } from "./api.js";
import { ensureDaemon, resolve, safe } from "./commands.js";
import { Feed } from "./feed.js";
import { parseIndex } from "./index.js";

const MISSING = { state: "missing", doc: null };
const UNREADABLE = { state: "unreadable", doc: null };

function docEntry(text) {
  try {
    const doc = JSON.parse(text);
    if (DOC_VERSIONS.includes(doc?.version)) return { state: "ok", doc };
    return { state: doc?.version > Math.max(...DOC_VERSIONS) ? NEWER : "unreadable", doc: null };
  } catch {
    return UNREADABLE;
  }
}

export class Store {
  constructor({ docLimit = null, mergeDoc = null, debug = null, visible = () => true, reportFetch = false } = {}) {
    this.rows = [];
    this.indexState = "loading";
    this.docs = new Map();
    this.daemon = null;
    this.dir = null;
    this.watching = false;
    this.tracked = null;
    this.docLimit = docLimit;
    this.recent = new Set();
    this.mergeDoc = mergeDoc;
    this.fetching = reportFetch ? new Map() : null;
    this.debug = debug;
    this.visible = visible;
    this.onChange = null;
    this.mode = MODE.files;
    this.filesOn = false;
    this.running = false;
    this.seenApi = false;
    this.stamp = 0;
    this.stamped = new Map();
    this.indexStamped = 0;
    this.feed = new Feed({
      isApi: () => this.mode === MODE.api,
      visible: this.visible,
      up: (c) => this.enterApi(c),
      down: (c) => this.enterFiles(c),
      reset: (c) => this.reload(c),
      events: (list, c) => this.apply(list, c),
    });
  }

  async start(cx, onChange, poll, ensure = true) {
    this.onChange = onChange;
    this.running = true;
    this.dir = (await resolve()).dir;
    if (!this.running) return;
    const up = await this.feed.attach();
    if (!this.running) return;
    if (up) await this.enterApi(cx);
    else await this.enterFiles(cx);
    if (!this.running) return;
    if (poll) cx.timer.every(poll, (c) => this.tick(c));
    this.feed.start(cx);
    if (ensure) this.ensure(cx);
  }

  async ensure(cx) {
    const ensured = await ensureDaemon();
    if (!this.running) return;
    if (this.mode !== MODE.api) {
      this.daemon = ensured ? "running" : "down";
      this.changed(cx);
    }
  }

  async passive(cx, poll) {
    this.running = true;
    this.dir = (await resolve()).dir;
    if (!this.running) return;
    await this.reload(cx);
    if (!this.running) return;
    cx.timer.every(poll, (c) => this.tick(c));
  }

  stop() {
    this.running = false;
    this.filesOn = false;
    this.feed.stop();
  }

  tick(cx) {
    if (!this.running || this.mode !== MODE.files || !this.visible()) return;
    this.watch(cx);
    this.reload(cx);
  }

  async enterApi(cx) {
    this.mode = MODE.api;
    this.seenApi = true;
    this.daemon = "running";
    this.filesOn = false;
    await this.followHost();
    await this.reload(cx);
  }

  async enterFiles(cx) {
    this.mode = MODE.files;
    if (this.seenApi) this.daemon = "down";
    this.filesOn = this.running;
    await this.reload(cx);
    this.watch(cx);
  }

  watch(cx) {
    if (this.watching || !this.dir || !this.filesOn) return;
    this.watching = true;
    cx.spawn(async (c) => {
      try {
        while (this.filesOn) {
          await watchFolder(this.dir);
          if (this.filesOn && this.visible()) await this.reload(c);
        }
      } catch {
        this.watching = false;
      }
      this.watching = false;
    });
  }

  async apply(events, cx) {
    if (!this.visible()) return;
    if (events.some((e) => e.topic === TOPIC.hosts)) await this.followHost();
    if (events.some((e) => e.topic === TOPIC.index)) await this.loadIndex();
    if (this.tracked && events.some((e) => e.topic === TOPIC.tab && e.tab === this.tracked)) await this.refreshDoc(this.tracked, cx);
    this.changed(cx);
  }

  async followHost() {
    const res = await api.get(ROUTE.desktopHost);
    if (!res?.ok) return;
    try {
      this.daemon = JSON.parse(res.text).isOn === false ? "down" : "running";
    } catch {
      this.daemon = "down";
    }
  }

  async reload(cx) {
    if (!this.visible()) return;
    await this.loadIndex();
    if (this.tracked) await this.refreshDoc(this.tracked, cx);
    this.changed(cx);
  }

  async loadIndex() {
    this.stamp += 1;
    const mine = this.stamp;
    const got = (this.mode === MODE.api && (await this.indexFromApi())) || (await this.indexFromFiles());
    if (!this.running || mine <= this.indexStamped) {
      this.debug?.log("fetch.index.dropped", { stamp: mine, accepted: this.indexStamped, state: got.state });
      return;
    }
    this.indexStamped = mine;
    if (got.rows) this.rows = got.rows;
    this.indexState = got.state;
  }

  async indexFromApi() {
    const res = await api.get(ROUTE.tabs);
    if (!res?.ok) return null;
    try {
      return { rows: parseIndex(JSON.stringify({ tabs: JSON.parse(res.text).results })), state: "ready" };
    } catch {
      return null;
    }
  }

  async indexFromFiles() {
    try {
      const text = await readTextFile(`${this.dir}/${PATHS.index}`);
      return { rows: text ? parseIndex(text) : [], state: text ? "ready" : "missing" };
    } catch {
      return { rows: null, state: "unreadable" };
    }
  }

  changed(cx) {
    if (this.running && this.onChange?.(cx) !== false) cx.notify();
  }

  retain(tab) {
    if (!tab || this.docLimit === null) return;
    this.recent.delete(tab);
    this.recent.add(tab);
    if (this.recent.size <= this.docLimit) return;
    const evicted = this.recent.values().next().value;
    this.recent.delete(evicted);
    this.docs.delete(evicted);
    this.stamped.delete(evicted);
  }

  async track(tab, cx) {
    this.retain(tab);
    this.tracked = tab;
    if (tab) await this.refreshDoc(tab, cx);
    this.changed(cx);
  }

  refreshDoc(tab, cx) {
    if (!this.running || !this.visible()) return;
    if (!this.fetching) return this.fetchDoc(tab);
    const current = this.fetching.get(tab);
    if (current) return current;
    const pending = this.fetchDoc(tab).finally(() => this.fetching.delete(tab));
    this.fetching.set(tab, pending);
    this.changed(cx);
    return pending;
  }

  async fetchDoc(tab) {
    this.stamp += 1;
    const mine = this.stamp;
    const mode = this.mode;
    this.debug?.log("fetch.doc.start", { tab, mode, stamp: mine });
    const entry = await this.loadDoc(tab);
    const floor = this.stamped.get(tab) ?? 0;
    const evicted = this.docLimit !== null && !this.recent.has(tab);
    const dropped = !this.running || evicted || mine <= floor;
    this.debug?.log(dropped ? "fetch.doc.dropped" : "fetch.doc", { tab, mode, state: entry.state, stamp: mine, accepted: floor, evicted });
    if (dropped) return;
    this.stamped.set(tab, mine);
    const previous = this.docs.get(tab) ?? null;
    this.docs.set(tab, this.mergeDoc ? this.mergeDoc(tab, entry, previous) : entry);
  }

  async loadDoc(tab) {
    if (!safe(tab) || !this.dir) return MISSING;
    if (this.mode === MODE.api) {
      const got = await this.docFromApi(tab);
      if (got) return got;
      this.debug?.log("fetch.api.error", { tab });
    }
    return this.docFromFiles(tab);
  }

  async docFromApi(tab) {
    const res = await api.get(tabRoute(tab));
    if (!res) return null;
    if (res.status === HTTP.notFound) return MISSING;
    return res.ok ? docEntry(res.text) : null;
  }

  async docFromFiles(tab) {
    try {
      const text = await readTextFile(`${this.dir}/${encodeURIComponent(tab)}${PATHS.extension}`);
      return text ? docEntry(text) : MISSING;
    } catch {
      return UNREADABLE;
    }
  }

  docOf(tab, fallback = MISSING) {
    return this.docs.get(tab) ?? fallback;
  }
}
