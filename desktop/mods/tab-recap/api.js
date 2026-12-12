import { readTextFile } from "herdr";
import { API, API_TIMEOUT, ERR, HTTP, LONG_POLL, PATHS, ROUTE } from "./constants.js";
import { resolve } from "./env.js";
import { errorCode } from "./reasons.js";

const OLDER_STATUS = [HTTP.notFound, HTTP.unauthorized];

const isPort = (v) => Number.isInteger(v) && v > 0 && v < API.portMax;

function parseDiscovery(text) {
  try {
    const found = JSON.parse(text);
    if (found?.version !== API.version || !isPort(found.port) || typeof found.token !== "string" || !API.token.test(found.token)) return null;
    if (!Number.isInteger(found.pid) || !Number.isInteger(found.startedAt)) return null;
    return { port: found.port, token: found.token, pid: found.pid, startedAt: found.startedAt };
  } catch {
    return null;
  }
}

function request(cred, planned) {
  const fresh = planned.path.startsWith(API.prefix);
  const auth = fresh ? { [API.tokenHeader]: cred.token } : { Authorization: `${API.bearer} ${cred.token}` };
  const headers = planned.keyed ? { ...auth, [API.keyHeader]: planned.key } : auth;
  if (planned.body === undefined) return { method: planned.method, headers };
  return { method: planned.method, headers: { ...headers, "Content-Type": HTTP.json }, body: JSON.stringify(planned.body) };
}

function parseHealth(text) {
  try {
    const body = JSON.parse(text);
    const fresh = body?.isOk === true && Array.isArray(body.features);
    return (fresh || body?.ok === true) && body.version === API.version ? body : null;
  } catch {
    return null;
  }
}

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const queryOf = (path) => new URLSearchParams(path.includes("?") ? path.slice(path.indexOf("?") + 1) : "");

const settingOld = (s) => ({ id: s.id, env: s.env, kind: s.kind, value: s.value, options: s.options, locked: s.isLocked === true, labels: s.labels ?? {}, other: s.isOtherAllowed === true });

const settingsOld = (b) => ({ locale: { setting: b.results.find((s) => s.id === "locale")?.value ?? "auto", effective: b.effectiveLocale }, settings: b.results.map(settingOld), saved: b.saved, rejected: b.rejected });

const eventsOld = (b) => ({ events: b.results, seq: b.seq, epoch: b.epoch, reset: b.isReset });

const target = (method, path, body, keyed = false) => ({ method, path: `${API.prefix}${path}`, body, keyed });

const rule = (method, re, feature, to, shape = null) => ({ method, re, feature, to, shape });

const F = API.feature;
const TAB = "\\/v1\\/tabs\\/([^/]+)";
const at = (tail) => new RegExp(`^${TAB}${tail}$`);

const RULES = [
  rule(HTTP.get, /^\/v1\/index$/, F.tabs, () => target(HTTP.get, "tabs/"), (b) => ({ tabs: b.results })),
  rule(HTTP.get, at(""), F.tabs, (m) => target(HTTP.get, `tabs/${m[1]}/`)),
  rule(HTTP.post, at("\\/refresh"), F.tabs, (m) => target(HTTP.post, `tabs/${m[1]}/_/refresh/`, {})),
  rule(HTTP.put, at("\\/open"), F.lease, (m) => target(HTTP.post, `tabs/${m[1]}/lease/`, {})),
  rule(HTTP.del, at("\\/open"), F.lease, (m) => target(HTTP.del, `tabs/${m[1]}/lease/`)),
  rule(HTTP.post, at("\\/needs\\/([^/]+)\\/answer"), F.needs, (m) => target(HTTP.post, `tabs/${m[1]}/needs/${m[2]}/_/answer/`, {})),
  rule(HTTP.post, at("\\/needs\\/([^/]+)\\/reply"), F.needs, (m, q) => target(HTTP.post, `tabs/${m[1]}/needs/${m[2]}/_/reply/`, { pane: q.get("pane") ?? "", text: q.get("text") ?? "" }, true)),
  rule(HTTP.post, at("\\/compact"), F.compactions, (m, q) => target(HTTP.post, "compactions/", { tab: decodeURIComponent(m[1]), pane: q.get("pane") ?? "", note: q.get("note") ?? "" }, true)),
  rule(HTTP.get, at("\\/compact-message"), F.compactions, (m, q) => target(HTTP.post, "compactions/_/preview/", { tab: decodeURIComponent(m[1]), pane: q.get("pane") ?? "", note: q.get("note") ?? "" }),
    (b) => ({ kind: "guidance", text: b.text, limit: b.limit, noteLimit: b.noteLimit, model: false })),
  rule(HTTP.get, at("\\/handoff-message"), F.handoffs, (m, q) => target(HTTP.post, "handoffs/_/preview/", { tab: decodeURIComponent(m[1]), from: q.get("from") ?? "", ...(q.has("to") ? { to: q.get("to") } : {}) }),
    (b) => ({ kind: "handoff", text: b.text })),
  rule(HTTP.get, /^\/v1\/settings$/, F.settings, () => target(HTTP.get, "settings/"), settingsOld),
  rule(HTTP.put, /^\/v1\/settings$/, F.settings, (m, q, body) => target(HTTP.patch, "settings/", body?.set ?? {}), settingsOld),
  rule(HTTP.get, /^\/v1\/events$/, F.events, (m, q) => target(HTTP.get, `events/?${q}`), eventsOld),
];

function plan(features, method, path, body, key) {
  const same = { method, path, body, keyed: false, retry: method !== HTTP.post, shape: null };
  if (features === null || path.startsWith(API.prefix)) return same;
  const bare = path.split("?")[0];
  for (const each of RULES) {
    const found = each.method === method && features.includes(each.feature) ? each.re.exec(bare) : null;
    if (found) return { ...each.to(found, queryOf(path), body), key, retry: same.retry, shape: each.shape };
  }
  return same;
}

function reshaped(planned, res) {
  const body = planned.shape && res.ok ? json(res.text) : null;
  if (!body) return res;
  try {
    return { ...res, text: JSON.stringify(planned.shape(body)) };
  } catch {
    return res;
  }
}

const unavailable = (planned, res) => planned.path.startsWith(API.prefix) && res.status === HTTP.unavailable && errorCode(res.text) === ERR.unavailable;

const keyOf = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const limit = (ms) => (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(ms) } : {});
const callLimit = (path) => (path.startsWith(ROUTE.events) ? LONG_POLL.wait * 1000 + API_TIMEOUT.pollMargin : API_TIMEOUT.call);

const featuresOf = (body) => (Array.isArray(body?.features) ? body.features : null);

const matches = (body, cred) => Boolean(body && cred) && body.pid === cred.pid && body.startedAt === cred.startedAt;

export const tabRoute = (tab) => `${ROUTE.tabs}${encodeURIComponent(tab)}`;

export class Api {
  constructor() {
    this.cred = null;
    this.features = null;
    this.older = null;
  }

  forget() {
    this.cred = null;
    this.features = null;
  }

  async discover() {
    let text = null;
    try {
      text = await readTextFile(`${(await resolve()).dir}/${PATHS.api}`);
    } catch {
      text = null;
    }
    return text ? parseDiscovery(text) : null;
  }

  async ask(cred, route) {
    try {
      const res = await fetch(`${API.origin}:${cred.port}${route}`, limit(API_TIMEOUT.health));
      return { body: res.ok ? parseHealth(await res.text()) : null, status: res.status };
    } catch {
      return { body: null, status: 0 };
    }
  }

  async health(cred) {
    const named = `${cred.pid}:${cred.startedAt}`;
    const fresh = this.older === named ? { body: null, status: 0 } : await this.ask(cred, ROUTE.healthNew);
    if (fresh.body) return fresh.body;
    const { body } = await this.ask(cred, ROUTE.health);
    if (body && matches(body, cred) && OLDER_STATUS.includes(fresh.status)) this.older = named;
    return body;
  }

  async check() {
    const cred = await this.discover();
    const body = cred ? await this.health(cred) : null;
    const same = matches(body, cred);
    this.cred = same ? cred : null;
    this.features = same ? featuresOf(body) : null;
    return same ? { cred, body } : null;
  }

  has(feature) {
    return this.features?.includes(feature) === true;
  }

  async probe() {
    return (await this.check())?.body ?? null;
  }

  async trusted() {
    const cred = this.cred;
    if (!cred) return (await this.check())?.cred ?? null;
    const body = await this.health(cred);
    if (matches(body, cred)) {
      this.features = featuresOf(body);
      return cred;
    }
    if (this.cred === cred) this.cred = null;
    return null;
  }

  async once(cred, planned, ms) {
    try {
      const res = await fetch(`${API.origin}:${cred.port}${planned.path}`, { ...request(cred, planned), ...limit(ms) });
      if (res.status === HTTP.unauthorized) return { res: null, again: true };
      const got = { status: res.status, ok: res.ok, text: await res.text() };
      if (unavailable(planned, got)) return { res: null, again: false, kept: true };
      return { res: reshaped(planned, got), again: false };
    } catch {
      return { res: null, again: planned.retry };
    }
  }

  async single(path, method = HTTP.get, body, key = keyOf()) {
    const cred = await this.trusted();
    if (!cred) return { res: null, again: true };
    const out = await this.once(cred, plan(this.features, method, path, body, key), callLimit(path));
    if (!out.res && !out.kept && this.cred === cred) this.cred = null;
    return out;
  }

  async send(method, path, body) {
    const key = keyOf();
    for (let attempt = 0; attempt < API.attempts; attempt += 1) {
      const out = await this.single(path, method, body, key);
      if (out.res) return out.res;
      if (!out.again) return null;
    }
    return null;
  }

  get(path) {
    return this.send(HTTP.get, path);
  }

  post(path, body = {}) {
    return this.send(HTTP.post, path, body);
  }

  put(path, body) {
    return this.send(HTTP.put, path, body);
  }

  del(path) {
    return this.send(HTTP.del, path);
  }
}

export const api = new Api();
