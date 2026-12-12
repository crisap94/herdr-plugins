import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { must } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { fallbackReason } from '#src/wire/api/index.ts';
import { connect, locationsOf, systemConnectIo } from '../../bin/api/connect.ts';
import type { Connection } from '../../bin/api/connect.ts';
import { parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';
import { openCliStore } from '#src/daemon/cli-store.ts';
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

type Sent = 'sent' | 'fallback';

interface Asked {
    readonly tab: Text;
    readonly pane: Text;
}

function queueRow(config: Config, ask: Asked, note: Text | null): void {
    const store = openCliStore(config);
    if (store.kind === 'ready') {
        store.requests.requestCompact({ tab: must(parseTabId(ask.tab)), pane: ask.pane === '' ? null : must(parsePaneId(ask.pane)), note });
        store.close();
    }
}

async function postNote(connecting: Connecting, ask: Asked, note: Text | null): Promise<Sent> {
    const connection = await connecting();
    const version = codeVersion() ?? NO_VERSION;
    if (connection === null || fallbackReason(null, connection.health, 'compactions', version) !== null) {
        return 'fallback';
    }
    const body = { tab: ask.tab, ...(ask.pane === '' ? {} : { pane: ask.pane }), note: note ?? '' };
    const answer = await connection.client.call('compactions.create', {}, { body, idempotencyKey: randomUUID() });
    if (answer.kind === 'ok') {
        return 'sent';
    }
    if (answer.kind === 'down') {
        return answer.why === 'dropped' ? 'sent' : 'fallback';
    }
    return fallbackReason({ status: answer.status, error: answer.body.error }, connection.health, 'compactions', version) === null ? 'sent' : 'fallback';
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

    function draw(): void {
        const width = Math.max(10, (io.out.columns || 40) - GUTTER);
        const lines = [...compactViewText(state, messages, textOf(agent), countOf(width), style), '', compactFooterText(messages, countOf(width), style)];
        io.out.write(`${FRAME_HOME}${lines.map((line) => ` ${line}${RESET}${LINE_END}`).join('\r\n')}${FRAME_END}`);
    }

    async function deliver(note: Text | null): Promise<void> {
        const ask: Asked = { tab: textOf(tab), pane: textOf(pane) };
        if (await postNote(connecting, ask, note) === 'fallback') {
            queueRow(config, ask, note);
        }
        io.exit(0);
    }

    function perform(effect: NoteEffect): void {
        if (effect.kind === 'send') {
            sending = true;
            void deliver(effect.note);
        } else {
            io.exit(0);
        }
    }

    io.out.write(`${SCREEN_ON}${TITLE_OSC}${TITLE}${BEL}`);
    io.process.on('exit', () => { io.out.write(SCREEN_OFF); });
    io.process.on('SIGTERM', () => { io.exit(0); });
    io.process.on('SIGINT', () => { io.exit(0); });
    if (io.input.isTTY) {
        io.input.setRawMode(true);
        io.input.setEncoding('utf8');
        io.input.on('data', (chunk) => {
            if (sending) {
                return;
            }
            const stepped = stepNote(state, textOf(String(chunk)));
            state = stepped.state;
            if (stepped.effect !== null) {
                perform(stepped.effect);
            }
            draw();
        });
    }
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
