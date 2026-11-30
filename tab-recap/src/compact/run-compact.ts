import { must } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { textOf } from '@stateforge-labs/session-ledger';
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


export function runCompact(io: PaneIo, config: Config): void {
    const style = styleFor(io.out);
    const RESET = style === coloured ? RESET_SGR : '';
    const tab = io.env['TAB_RECAP_TAB'] ?? '';
    const pane = io.env['TAB_RECAP_PANE'] ?? '';
    const messages = messagesFor(config.loadSettings().locale);
    let state: NoteState = EMPTY_NOTE;
    let agent = 'agent';

    function draw(): void {
        const width = Math.max(10, (io.out.columns || 40) - GUTTER);
        const lines = [...compactViewText(state, messages, textOf(agent), countOf(width), style), '', compactFooterText(messages, countOf(width), style)];
        io.out.write(`${FRAME_HOME}${lines.map((line) => ` ${line}${RESET}${LINE_END}`).join('\r\n')}${FRAME_END}`);
    }

    function perform(effect: NoteEffect): never {
        if (effect.kind === 'send') {
            const store = openCliStore(config);
            if (store.kind === 'ready') {
                store.requests.requestCompact({ tab: must(parseTabId(tab)), pane: pane === '' ? null : must(parsePaneId(pane)), note: effect.note });
                store.close();
            }
        }
        return io.exit(0);
    }

    io.out.write(`${SCREEN_ON}${TITLE_OSC}${TITLE}${BEL}`);
    io.process.on('exit', () => { io.out.write(SCREEN_OFF); });
    io.process.on('SIGTERM', () => { io.exit(0); });
    io.process.on('SIGINT', () => { io.exit(0); });
    if (io.input.isTTY) {
        io.input.setRawMode(true);
        io.input.setEncoding('utf8');
        io.input.on('data', (chunk) => {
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
