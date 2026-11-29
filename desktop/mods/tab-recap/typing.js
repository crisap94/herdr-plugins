import { ERR, HTTP, REASON, ROUTE } from "./constants.js";
import { errorCode, statusReason } from "./reasons.js";

const CONFLICT = { [ERR.typingBusy]: REASON.busy, [ERR.blocked]: REASON.blocked, [ERR.notNeed]: REASON.notNeed };
const MISSING = { [ERR.unknownNeed]: REASON.unknownNeed, [ERR.unknownPane]: REASON.unknownPane };
const REJECTED = { [ERR.noteTooLong]: REASON.noteTooLong, [ERR.replyTooLong]: REASON.replyTooLong, [ERR.emptyReply]: REASON.emptyReply };

const queryOf = (fields) => Object.entries(fields).filter(([, value]) => value !== "").map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
const tabPath = (tab) => `${ROUTE.tabs}${encodeURIComponent(tab)}`;

export const compactRoute = (tab, terminal, note) => `${tabPath(tab)}${ROUTE.compactRun}?${queryOf({ pane: terminal, note })}`;

export const replyRoute = (tab, terminal, need, text) => `${tabPath(tab)}${ROUTE.needs}${encodeURIComponent(need)}${ROUTE.reply}?${queryOf({ pane: terminal })}&text=${encodeURIComponent(text ?? "")}`;

export function typingReason(res) {
  if (res?.ok) return null;
  const code = errorCode(res?.text);
  if (res?.status === HTTP.conflict) return CONFLICT[code] ?? REASON.closed;
  if (res?.status === HTTP.notFound) return MISSING[code] ?? REASON.unknownTab;
  if (res?.status === HTTP.badRequest) return REJECTED[code] ?? REASON.rejected;
  return statusReason(res);
}
