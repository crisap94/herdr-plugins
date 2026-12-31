import { exec, setShared, shared } from "herdr";
import { api, isUnavailable } from "./api.js";
import { AUTO_LANG, COMMANDS, DEFAULT_LANG, ROUTE, SETTINGS_FAIL, SHARED } from "./constants.js";
import { resolve, systemLang } from "./env.js";
import { isLanguage, resolveLanguage } from "./language.js";
import { setLang } from "./lang.js";

const settingOf = (s) => ({ id: s.id, env: s.env, kind: s.kind, value: s.value, options: s.options, locked: s.isLocked === true, labels: s.labels ?? {}, other: s.isOtherAllowed === true });

const documentOf = (b) => ({ locale: { setting: b.results.find((s) => s.id === "locale")?.value ?? "auto", effective: b.effectiveLocale }, settings: b.results.map(settingOf), saved: b.saved, rejected: b.rejected });

function parse(text) {
  if (!text) return null;
  try {
    const body = JSON.parse(text);
    return body && Array.isArray(body.settings) ? body : null;
  } catch {
    return null;
  }
}

function parseApi(text) {
  try {
    const body = JSON.parse(text);
    return body && Array.isArray(body.results) ? documentOf(body) : null;
  } catch {
    return null;
  }
}

const desk = async (args) => {
  const env = await resolve();
  return exec(env.bin, args).then((r) => r, () => null);
};

async function viaApi(pairs) {
  const res = pairs ? await api.patch(ROUTE.settings, Object.fromEntries(pairs)) : await api.get(ROUTE.settings);
  if (!res || isUnavailable(res)) return { reached: false, body: null };
  return { reached: true, body: res.ok ? parseApi(res.text) : null };
}

async function through(pairs) {
  const fast = await viaApi(pairs);
  if (fast.body) return { body: fast.body, failure: null };
  const args = pairs ? [COMMANDS.settings, COMMANDS.set, ...pairs.map(([id, value]) => `${id}=${value}`)] : [COMMANDS.settings];
  const body = parse((await desk(args))?.stdout);
  if (body) return { body, failure: null };
  return { body: null, failure: fast.reached ? SETTINGS_FAIL.command : SETTINGS_FAIL.down };
}

export const readSettings = () => through(null);

export const saveSettings = (pairs) => through(pairs);

export const keepSettings = (body) => setShared(SHARED.settings, body);

export const keptSettings = () => {
  const body = shared(SHARED.settings);
  return body && Array.isArray(body.settings) ? body : null;
};

export const languageOf = (body, system) => resolveLanguage(isLanguage(body?.locale?.effective) ? body.locale.effective : body?.locale?.setting ?? AUTO_LANG, system || DEFAULT_LANG);

export async function loadLanguage() {
  const [{ body }, system] = await Promise.all([readSettings(), systemLang()]);
  if (body) keepSettings(body);
  const kept = shared(SHARED.lang);
  if (!body && isLanguage(kept)) return false;
  const next = languageOf(body, system);
  if (next === kept) return false;
  setLang(next);
  return true;
}
