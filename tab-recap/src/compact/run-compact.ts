import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { countOf } from '@stateforge-labs/session-ledger';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { fallbackReason } from '#src/wire/api/index.ts';
import type { ApiAnswer } from '#src/wire/api/index.ts';
import { connect, locationsOf, systemConnectIo } from '../../bin/api/connect.ts';
import type { Connection } from '../../bin/api/connect.ts';
import { daemonVersionOf, NOT_RUNNING, olderLine, RESTARTING } from '../../bin/api/fallback.ts';
import { parsePaneId } from '#src/recap/domain/ids.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { styleFor } from '#src/adapters/os/terminal-style.ts';
import { messagesFor } from '#src/i18n/index.ts';
import { EMPTY_NOTE, stepNote } from '#src/recap/application/compact-keys.ts';
import type { NoteEffect, NoteState } from '#src/recap/application/compact-keys.ts';
import { compactFooterText, compactViewText } from '#src/recap/render/compact.ts';
import { coloured } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import { BEL, FRAME_END, FRAME_HOME, LINE_END, RESET_SGR, SCREEN_OFF, SCREEN_ON, TITLE_OSC } from '#src/adapters/os/tui.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import type { PaneIo } from '#src/pane/pane-io.ts';
import type { Config } from '#src/daemon/config.ts';

const GUTTER = 2;
const TITLE = 'tab-recap:compact';
const NO_VERSION = '0.0.0';

export type Connecting = () => Promise<Connection | null>;

type Sent = { readonly kind: 'sent' } | { readonly kind: 'said'; readonly line: Text };
type Unsent = Exclude<ApiAnswer<never>, { readonly kind: 'ok' }>;

interface Asked {
    readonly tab: Text;
    readonly pane: Text;
}

const SEND_TIMEOUT_MS = 5000;
const REPEAT_WITHOUT_PANE: ReadonlySet<string> = new Set(['unknown-pane', 'not-a-lane', 'unsupported']);
const CLOSING_KEYS: ReadonlySet<string> = new Set(['\u001b', '\u0003']);

const SENT: Sent = { kind: 'sent' };
const said = (line: Text): Sent => ({ kind: 'said', line });

const olderOf = (connection: Connection): Sent => said(textOf(olderLine(daemonVersionOf(connection), codeVersion() ?? NO_VERSION)));

function outcomeOf(answer: Unsent, connection: Connection): Sent {
    if (answer.kind === 'down') {
        return said(textOf(NOT_RUNNING));
    }
    if (answer.status === 503) {
        return said(textOf(RESTARTING));
    }
    return fallbackReason({ status: answer.status, error: answer.body.error }, connection.health, 'compactions', codeVersion() ?? NO_VERSION) === null ? SENT : olderOf(connection);
}

async function postNote(connecting: Connecting, ask: Asked, note: Text): Promise<Sent> {
    const connection = await connecting();
    if (connection === null) {
        return said(textOf(NOT_RUNNING));
    }
    if (fallbackReason(null, connection.health, 'compactions', codeVersion() ?? NO_VERSION) !== null) {
        return olderOf(connection);
    }
    const kept = { idempotencyKey: randomUUID(), timeoutMs: SEND_TIMEOUT_MS };
    const withPane = { ...kept, body: { tab: ask.tab, pane: ask.pane, note } };
    const without = { ...kept, idempotencyKey: randomUUID(), body: { tab: ask.tab, note } };
    let answered = await connection.client.call('compactions.create', {}, ask.pane === '' ? without : withPane);
    if (answered.kind === 'refused' && ask.pane !== '' && REPEAT_WITHOUT_PANE.has(answered.body.error)) {
        answered = await connection.client.call('compactions.create', {}, without);
    }
    return answered.kind === 'ok' ? SENT : outcomeOf(answered, connection);
}

function listen(io: PaneIo, onKey: (chunk: Text) => void): void {
    io.out.write(`${SCREEN_ON}${TITLE_OSC}${TITLE}${BEL}`);
    io.process.on('exit', () => { io.out.write(SCREEN_OFF); });
    io.process.on('SIGTERM', () => { io.exit(0); });
    io.process.on('SIGINT', () => { io.exit(0); });
    if (io.input.isTTY) {
        io.input.setRawMode(true);
        io.input.setEncoding('utf8');
        io.input.on('data', (chunk) => { onKey(textOf(String(chunk))); });
    }
}

export function runCompact(io: PaneIo, config: Config, connecting: Connecting = () => connect(systemConnectIo(locationsOf(io.env, homedir())))): void {
    const style = styleFor(io.out);
    const RESET = style === coloured ? RESET_SGR : '';
    const tab = io.env['TAB_RECAP_TAB'] ?? '';
    const pane = io.env['TAB_RECAP_PANE'] ?? '';
    const messages = messagesFor(config.loadSettings().locale);
    let state: NoteState = EMPTY_NOTE;
    let agent = 'agent';
    let sending = false;
    let spoken: Text | null = null;

    function draw(): void {
        const width = Math.max(10, (io.out.columns || 40) - GUTTER);
        const lines = [...compactViewText(state, messages, textOf(agent), countOf(width), style), '', compactFooterText(messages, countOf(width), style), ...(spoken === null ? [] : ['', spoken])];
        io.out.write(`${FRAME_HOME}${lines.map((line) => ` ${line}${RESET}${LINE_END}`).join('\r\n')}${FRAME_END}`);
    }

    async function deliver(note: Text | null): Promise<void> {
        const ask: Asked = { tab: textOf(tab), pane: textOf(pane) };
        const sent = await postNote(connecting, ask, note ?? textOf(''));
        if (sent.kind === 'sent') {
            io.exit(0);
            return;
        }
        spoken = sent.line;
        draw();
    }

    function perform(effect: NoteEffect): void {
        if (effect.kind === 'send') {
            sending = true;
            void deliver(effect.note);
        } else {
            io.exit(0);
        }
    }

    listen(io, (chunk) => {
        if (spoken !== null) {
            io.exit(1);
            return;
        }
        if (sending && !CLOSING_KEYS.has(chunk)) {
            return;
        }
        const stepped = stepNote(state, textOf(chunk));
        state = stepped.state;
        if (stepped.effect !== null) {
            perform(stepped.effect);
        }
        draw();
    });
    draw();

    async function name(): Promise<void> {
        const id = parsePaneId(pane);
        const found = id.kind === 'ok' ? await new HerdrFleetPorts(textOf(config.stateDirectory())).agents().status(id.value) : null;
        agent = found === null || isUnknown(found) ? agent : found.agent;
        draw();
    }

    if (pane !== '') {
        void name();
    }
}
