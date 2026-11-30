import { ROOT } from './desktop-env.ts';
import { notReadyLine, openCliStore } from '#src/daemon/cli-store.ts';
import { messagesOf } from '#src/daemon/config.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import { USAGE_EXIT } from '#src/recap/domain/handoff-outcome.ts';
import { desktopDocumentCommand } from './desktop-document.ts';
import { hostLines, lockedDaemon, rollbackLine } from './commands/status.ts';
import { settingsCommand } from './desktop-settings.ts';
import { enableDesktopDaemon, ensureDesktopDaemon, stopDesktopDaemon } from './desktop-daemon.ts';
import { parseText } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import type { CliIo, ExitCode } from './cli-ports.ts';

const OK = 0;
const FAILED = 1;

const m = messagesOf;

function refresh(tab: string | undefined, io: CliIo): ExitCode {
    if (tab === undefined) {
        io.err(`tab-recap: 2 — ${m().cli.tabUnknown}`);
        return USAGE_EXIT;
    }
    const store = openCliStore();
    if (store.kind !== 'ready') {
        io.err(`tab-recap: 1 — ${notReadyLine(store, m())}`);
        return FAILED;
    }
    store.requests.request(must(parseTabId(tab)));
    io.out(`tab-recap: ${m().cli.requested(must(parseText(tab)))}`);
    return OK;
}

function document(tab: string | undefined, io: CliIo): ExitCode {
    if (tab === undefined) {
        io.err(`tab-recap: 2 — ${m().cli.tabUnknown}`);
        return USAGE_EXIT;
    }
    return desktopDocumentCommand(must(parseTabId(tab)));
}

function status(io: CliIo): ExitCode {
    const t = m().cli;
    io.out(`tab-recap: ${[...hostLines(ROOT, t), lockedDaemon(ROOT, t), `${t.statusState} ${ROOT}`, rollbackLine(ROOT, t)].join('\n')}`);
    return OK;
}

type Action = (arg: string | undefined) => ExitCode | Promise<ExitCode>;

function lookup(argv: readonly string[], commands: Readonly<Record<string, Action>>): Action | undefined {
    const [name] = argv;
    if (name === 'settings') {
        return () => settingsCommand(argv.slice(1));
    }
    return name === undefined ? undefined : commands[name];
}

const commandsOf = (io: CliIo): Readonly<Record<string, Action>> => ({
    ensure: ensureDesktopDaemon,
    start: enableDesktopDaemon,
    stop: stopDesktopDaemon,
    status: () => status(io),
    refresh: (tab) => refresh(tab, io),
    doc: (tab) => document(tab, io),
});

export async function runDesktopCommand(argv: readonly string[], io: CliIo): Promise<ExitCode> {
    const commands = commandsOf(io);
    const arg = argv[1];
    const command = lookup(argv, commands);
    if (command === undefined) {
        io.err(`tab-recap: 2 — ${[...Object.keys(commands), 'settings'].join('|')}`);
        return USAGE_EXIT;
    }
    try {
        return await command(arg);
    } catch (error) {
        io.err(`tab-recap: 1 — ${error instanceof Error ? error.message : String(error)}`);
        return FAILED;
    }
}

