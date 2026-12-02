import { exec, setShared, shared } from "herdr";
import { AUTO_LANG, COMMANDS, DEFAULT_LANG, SHARED } from "./constants.js";
import { resolve, systemLang } from "./env.js";
import { isLanguage, resolveLanguage } from "./language.js";
import { setLang } from "./lang.js";

function parse(result) {
  if (!result?.stdout) return null;
  try {
    const body = JSON.parse(result.stdout);
    return body && Array.isArray(body.settings) ? body : null;
  } catch {
    return null;
  }
}

const desk = async (args) => {
  const env = await resolve();
  return exec(env.bin, args).then((r) => r, () => null);
};

export const readSettings = async () => parse(await desk([COMMANDS.settings]));

export const saveSettings = async (pairs) => parse(await desk([COMMANDS.settings, COMMANDS.set, ...pairs.map(([id, value]) => `${id}=${value}`)]));

export const languageOf = (body, system) => resolveLanguage(isLanguage(body?.locale?.effective) ? body.locale.effective : body?.locale?.setting ?? AUTO_LANG, system || DEFAULT_LANG);

export async function loadLanguage() {
  if (shared(SHARED.langRead)) return false;
  setShared(SHARED.langRead, true);
  const [body, system] = await Promise.all([readSettings(), systemLang()]);
  const kept = shared(SHARED.lang);
  if (!body && isLanguage(kept)) return false;
  const next = languageOf(body, system);
  if (next === kept) return false;
  setLang(next);
  return true;
}
