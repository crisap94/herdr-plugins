import { tabRoute } from "./api.js";
import { ERR, HTTP, REASON, ROUTE } from "./constants.js";
import { errorCode, statusReason } from "./reasons.js";

const CONFLICT = { [ERR.typingBusy]: REASON.busy, [ERR.blocked]: REASON.blocked, [ERR.notNeed]: REASON.notNeed, [ERR.unsupported]: REASON.unsupported, [ERR.notALane]: REASON.notALane };
const MISSING = { [ERR.unknownNeed]: REASON.unknownNeed, [ERR.unknownPane]: REASON.unknownPane };
const REJECTED = { [ERR.noteTooLong]: REASON.noteTooLong, [ERR.replyTooLong]: REASON.replyTooLong, [ERR.emptyReply]: REASON.emptyReply };

export const compactBody = (tab, terminal, note) => ({ tab, pane: terminal, note: note ?? "" });

export const replyRoute = (tab, need) => `${tabRoute(tab)}${ROUTE.needs}${encodeURIComponent(need)}/${ROUTE.reply}`;

export function typingReason(res) {
  if (res?.ok) return null;
  const code = errorCode(res?.text);
  if (res?.status === HTTP.conflict) return CONFLICT[code] ?? REASON.closed;
  if (res?.status === HTTP.notFound) return MISSING[code] ?? REASON.unknownTab;
  if (res?.status === HTTP.badRequest) return REJECTED[code] ?? REASON.rejected;
  return statusReason(res);
}
