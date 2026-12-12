import { api } from "./api.js";
import { DETAIL_MAX, ELLIPSIS, ERR, GUIDE, HTTP, MESSAGE_LIMIT, NOT_FOUND, REASON, ROUTE } from "./constants.js";
import { safe } from "./commands.js";
import { errorCode, statusReason } from "./reasons.js";
import { TEXT } from "./text.js";

function bodyOf(res, kind) {
  try {
    const body = JSON.parse(res.text);
    if (typeof body?.text !== "string") return null;
    return { ok: true, text: body.text, limit: Number.isInteger(body.limit) ? body.limit : MESSAGE_LIMIT, model: kind === GUIDE.kind.compact ? false : undefined };
  } catch {
    return null;
  }
}

function detailOf(res) {
  try {
    const chars = Array.from(String(JSON.parse(res.text)?.detail ?? "").replace(/\s+/g, " ").trim());
    const text = chars.join("");
    if (TEXT.handoffCodes[text]) return TEXT.handoffCodes[text];
    return chars.length > DETAIL_MAX ? `${chars.slice(0, DETAIL_MAX).join("").trimEnd()}${ELLIPSIS}` : text;
  } catch {
    return "";
  }
}

function refusal(res) {
  const detail = res?.status === HTTP.conflict && errorCode(res.text) === ERR.refused ? detailOf(res) : "";
  return detail ? { ok: false, reason: REASON.refused, detail } : null;
}

const CONFLICT = { [ERR.unsupported]: REASON.unsupported, [ERR.notALane]: REASON.notALane };

function settle(res, kind) {
  if (res?.ok) return bodyOf(res, kind) ?? { ok: false, reason: REASON.failed };
  if (res?.status === HTTP.notFound) return { ok: false, reason: NOT_FOUND[errorCode(res.text)] ?? REASON.failed };
  if (res?.status === HTTP.unavailable && errorCode(res.text) === ERR.sourceUnavailable) return { ok: false, reason: REASON.sourceUnavailable };
  if (res?.status === HTTP.conflict && CONFLICT[errorCode(res.text)]) return { ok: false, reason: CONFLICT[errorCode(res.text)] };
  return refusal(res) ?? { ok: false, reason: statusReason(res) };
}

async function fetchMessage(tab, route, body, kind) {
  if (!safe(tab)) return { ok: false, reason: REASON.rejected };
  return settle(await api.post(route, body), kind);
}

export const compactMessage = (tab, pane, note) => fetchMessage(tab, ROUTE.compactionPreview, { tab, pane, note: note ?? "" }, GUIDE.kind.compact);

export const handoffMessage = (tab, from, to) => fetchMessage(tab, ROUTE.handoffPreview, { tab, from, ...(to ? { to } : {}) }, GUIDE.kind.handoff);
