import { readTextFile } from "herdr";
import { API, API_TIMEOUT, ERR, HTTP, LONG_POLL, PATHS, ROUTE } from "./constants.js";
import { resolve } from "./env.js";
import { errorCode } from "./reasons.js";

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
  const auth = { [API.tokenHeader]: cred.token };
  const headers = planned.keyed ? { ...auth, [API.keyHeader]: planned.key } : auth;
  if (planned.body === undefined) return { method: planned.method, headers };
  return { method: planned.method, headers: { ...headers, "Content-Type": HTTP.json }, body: JSON.stringify(planned.body) };
}

function parseHealth(text) {
  try {
    const body = JSON.parse(text);
    return body?.isOk === true && Array.isArray(body.features) && body.version === API.version ? body : null;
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

export const isUnavailable = (res) => res.status === HTTP.unavailable && errorCode(res.text) === ERR.unavailable;

const keyOf = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const limit = (ms) => (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(ms) } : {});
const callLimit = (path) => (path.startsWith(ROUTE.events) ? LONG_POLL.wait * 1000 + API_TIMEOUT.pollMargin : API_TIMEOUT.call);

const featuresOf = (body) => (Array.isArray(body?.features) ? body.features : null);

const matches = (body, cred) => Boolean(body && cred) && body.pid === cred.pid && body.startedAt === cred.startedAt;

export const tabRoute = (tab) => `${ROUTE.tabs}${encodeURIComponent(tab)}/`;

export class Api {
  constructor() {
    this.cred = null;
    this.features = null;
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
    return (await this.ask(cred, ROUTE.health)).body;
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
      return { res: got, again: false };
    } catch {
      return { res: null, again: planned.retry };
    }
  }

  async single(path, method = HTTP.get, body, key) {
    const cred = await this.trusted();
    if (!cred) return { res: null, again: true };
    const planned = { method, path, body, key, keyed: key !== undefined, retry: method !== HTTP.post };
    const out = await this.once(cred, planned, callLimit(path));
    if (!out.res && this.cred === cred) this.cred = null;
    return out;
  }

  async send(method, path, body, keyed = false) {
    const key = keyed ? keyOf() : undefined;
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

  post(path, body = {}, keyed = false) {
    return this.send(HTTP.post, path, body, keyed);
  }

  patch(path, body) {
    return this.send(HTTP.patch, path, body);
  }

  del(path) {
    return this.send(HTTP.del, path);
  }
}

export const api = new Api();
