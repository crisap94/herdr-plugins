import { InputState } from "gpui-base";
import { NEED_PHASE, REASON } from "../constants.js";
import { replyToLane } from "../commands.js";
import { answerNeed, needOpen } from "../answer.js";
import { TEXT } from "../text.js";
import { toast } from "./notify.js";

export class NeedDone {
  constructor(window) {
    this.window = window;
    this.cur = null;
    this.rep = null;
  }

  makeInput() {
    const state = InputState.new({ placeholder: TEXT.reply, value: this.input?.value() ?? "" });
    state.on("focus", (_e, cx) => { this.focused = true; this.window.typing = true; cx.notify(); });
    state.on("blur", (_e, cx) => { this.focused = false; this.window.typing = false; cx.notify(); });
    state.on("change", (_e, cx) => { if (this.rep?.error) { this.rep.error = null; cx.notify(); } });
    state.on("submit", (_e, cx) => { if (this.rep?.target) this.reply(this.rep.target.id, this.rep.target.terminal, cx); });
    this.input = state;
  }

  reset() {
    this.cur = null;
    this.rep = null;
    this.input?.set_value("");
    this.release();
  }

  release() {
    if (!this.focused) return;
    this.focused = false;
    this.window.typing = false;
  }

  target(id, terminal) {
    if (this.rep?.target?.id !== id || this.rep.target.terminal !== terminal) this.rep = { target: { id, terminal }, pending: false, error: null };
  }

  replying(id) {
    return this.rep?.target?.id === id && this.rep.pending;
  }

  replyError(id) {
    return this.rep?.target?.id === id ? this.rep.error : null;
  }

  async reply(id, terminal, cx) {
    const sent = this.rep;
    if (!sent || sent.pending || sent.target.id !== id) return;
    sent.pending = true;
    sent.error = null;
    cx.notify();
    const acx = this.window.acx;
    const res = await replyToLane(this.window.sel, terminal, id, this.input.value());
    sent.pending = false;
    if (res.ok) {
      toast(TEXT.replySent);
      this.input.set_value("");
      this.rep = null;
      await this.window.store.reload(acx);
    } else sent.error = res.reason;
    acx.notify();
  }

  phase(id) {
    return this.cur?.id === id ? this.cur.phase : NEED_PHASE.idle;
  }

  error(id) {
    return this.cur?.id === id ? this.cur.error : null;
  }

  ask(id, cx) {
    if (this.cur?.phase === NEED_PHASE.pending) return;
    this.cur = { id, phase: NEED_PHASE.confirm, error: null };
    if (this.rep?.target?.id === id) this.release();
    cx.notify();
  }

  cancel(cx) {
    if (this.cur?.phase === NEED_PHASE.pending) return;
    this.cur = null;
    cx.notify();
  }

  async confirm(id, text, cx) {
    const cur = this.cur;
    if (cur?.id !== id || cur.phase !== NEED_PHASE.confirm) return;
    cur.phase = NEED_PHASE.pending;
    cx.notify();
    const acx = this.window.acx;
    const res = await answerNeed(this.window.sel, id);
    if (!res.ok && res.reason === REASON.down) await this.recheck(cur, id);
    else if (!res.ok && this.cur === cur) this.cur = { id, phase: NEED_PHASE.idle, error: res.reason };
    if (res.ok) {
      toast(TEXT.markedDone, text);
      try {
        await this.window.store.reload(acx);
      } finally {
        if (this.cur === cur) this.cur = null;
      }
    }
    acx.notify();
  }

  async recheck(cur, id) {
    const store = this.window.store;
    const sel = this.window.sel;
    await store.reload(this.window.acx);
    if (this.cur !== cur) return;
    const landed = store.docs.get(sel)?.doc && !needOpen(store.docs.get(sel).doc, id);
    this.cur = landed ? null : { id, phase: NEED_PHASE.idle, error: REASON.down };
  }

  bind(api) {
    return {
      api, phase: (id) => this.phase(id), error: (id) => this.error(id),
      input: this.input, target: (id, terminal) => this.target(id, terminal), replying: (id) => this.replying(id), replyError: (id) => this.replyError(id),
      reply: (id, terminal, cx) => this.reply(id, terminal, cx),
      ask: (id, cx) => this.ask(id, cx), cancel: (cx) => this.cancel(cx), confirm: (id, text, cx) => this.confirm(id, text, cx),
    };
  }
}
