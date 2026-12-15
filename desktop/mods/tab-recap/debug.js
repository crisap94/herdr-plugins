import { appHome, checking, readTextFile, writeTextFile } from "herdr";

const MAX_CHARS = 250000;
const FLAG = "tab-recap-debug.on";
const nonce = () => Math.random().toString(36).slice(2, 10);

export class DebugSession {
  constructor() {
    this.context = nonce();
    this.copies = 0;
    this.sequence = 0;
    this.path = null;
    this.flag = null;
    this.text = "";
    this.written = null;
    this.pending = null;
  }

  open(role, details) {
    if (checking()) return null;
    if (!this.flag) {
      const dir = appHome();
      this.flag = readTextFile(`${dir}/${FLAG}`).then((flag) => {
        if (flag !== null) this.path = `${dir}/tab-recap-debug-${this.context}.log`;
        return this.path !== null;
      }, () => false);
    }
    const who = `${role}-${++this.copies}`;
    const copy = new DebugCopy(this, who);
    copy.ready = this.flag.then((enabled) => {
      copy.enabled = enabled;
      if (enabled) copy.log("init", details?.());
    });
    return copy;
  }

  append(who, event, data) {
    this.text += `${JSON.stringify({ t: new Date().toISOString(), n: ++this.sequence, ctx: this.context, who, event, ...data })}\n`;
    if (this.text.length > MAX_CHARS) {
      const cut = this.text.indexOf("\n", this.text.length - MAX_CHARS / 2);
      if (cut >= 0) this.text = this.text.slice(cut + 1);
    }
    if (!this.pending) {
      this.pending = this.flush();
    }
    return this.pending;
  }

  async flush() {
    try {
      while (this.text !== this.written) {
        const next = this.text;
        try {
          await writeTextFile(this.path, next, this.written);
        } catch {
          try {
            const expected = await readTextFile(this.path);
            await writeTextFile(this.path, next, expected);
          } catch {
            return;
          }
        }
        this.written = next;
      }
    } finally {
      this.pending = null;
    }
  }
}

class DebugCopy {
  constructor(session, who) {
    this.session = session;
    this.who = who;
    this.enabled = false;
    this.last = new Map();
  }

  log(event, data) {
    if (this.enabled) return this.session.append(this.who, event, data);
  }

  changed(event, data) {
    if (!this.enabled) return;
    const signature = JSON.stringify(data);
    if (this.last.get(event) === signature) return;
    this.last.set(event, signature);
    this.log(event, data);
  }

  async close() {
    await this.ready;
    const done = this.log("close");
    this.enabled = false;
    await done;
  }
}

const runtime = new DebugSession();
export const debugFor = (role, details) => runtime.open(role, details);
