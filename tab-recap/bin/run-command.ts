import { homedir } from 'node:os';
import { join } from 'node:path';
import { herdrConfigPathOf } from '#src/adapters/herdr/host-check.ts';
import { environmentName, hasModel, must, parseText, textOf, type EnvironmentName, type Text } from '@stateforge-labs/session-ledger';
import { BACKEND_IDS, type BackendChoice, type Config, settingGetOf, parseSettingsFile } from '#src/daemon/config.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { USAGE_EXIT } from '#src/recap/domain/handoff-outcome.ts';
import { autocompactCommand } from './autocompact.ts';
import { compactCommand } from './compact.ts';
import { COMMAND_TABLE, listedWords, slottedCommand } from './command-table.ts';
import { handoffCommand, productionWiring, type HandoffArguments } from './handoff.ts';
import { parseArguments } from './arguments.ts';
import { evalCommand } from './eval.ts';
import { setValues } from './set-backend.ts';
import { modelSuffix, statusCommand } from './commands/status.ts';
import { rollbackCommand } from './commands/rollback.ts';
import { importSessionsWired } from './commands/import-wiring.ts';
import { configure, FAILED, launch, m, OK, pidfileOf, requests, show, stop, tabOrNull, toggle } from './cli-actions.ts';
import { currentPane, type CliContext, type CliDeps, type CliEnv, type CliIo, type ExitCode } from './cli-ports.ts';

const USAGE = USAGE_EXIT;
const HELP_FLAGS = new Set(['--help', '-h']);
const EVAL = 'eval';
const AUTOCOMPACT = 'autocompact';
const IMPORT_SESSIONS = 'import-sessions';
const RAW = new Set<string | undefined>([EVAL, AUTOCOMPACT, IMPORT_SESSIONS, ...Object.keys(COMMAND_TABLE)]);

const disabled = (context: CliContext): boolean => pidfileOf(context).disabled === 'disabled';

type Action = (arg: string | undefined) => ExitCode | Promise<ExitCode>;

function choiceOf(arg: string | undefined, model: string | undefined): BackendChoice | null {
    const found = arg === 'auto' ? 'auto' : BACKEND_IDS.find((id) => id === arg);
    return found === undefined || (model !== undefined && (found === 'auto' || !hasModel(found))) ? null : found;
}

function backend(context: CliContext, arg: string | undefined, modelArg: string | undefined): ExitCode {
    const choice = choiceOf(arg, modelArg);
    if (choice === null) {
        context.io.err(`tab-recap: 2 — ${m(context).cli.usageBackend(must(parseText(`auto|${BACKEND_IDS.join('|')}`)))}`);
        return USAGE;
    }
    const values = new Map<EnvironmentName, Text>([[environmentName(textOf('TAB_RECAP_BACKEND')), textOf(choice)]]);
    if (modelArg !== undefined && choice !== 'auto') {
        values.set(environmentName(textOf(`TAB_RECAP_MODEL_${choice.toUpperCase()}`)), textOf(modelArg));
    }
    setValues(fsPathOf(join(context.config.configDirectory(), 'config.env')), values, parseSettingsFile);
    const config = context.config.loadSettings();
    context.io.out(`tab-recap: ${m(context).cli.backendNow(must(parseText(`${choice}${choice === 'auto' ? '' : modelSuffix(config.models[choice])}`)))}`);
    return OK;
}

function refresh(context: CliContext): ExitCode {
    const tab = tabOrNull(context);
    if (typeof tab === 'number') {
        return tab;
    }
    const queue = requests(context);
    if (queue === null) {
        return FAILED;
    }
    queue.request(must(parseTabId(tab)));
    context.io.out(`tab-recap: ${m(context).cli.requested(must(parseText(tab)))}`);
    return OK;
}

function compact(context: CliContext, note: string | undefined): Promise<ExitCode> | ExitCode {
    const tab = tabOrNull(context);
    return typeof tab === 'number' ? tab : compactCommand(tab, currentPane(context.env), note);
}

function actionsOf(context: CliContext, modelArg: string | undefined, note: string | undefined, handoff: HandoffArguments | null): Readonly<Record<string, Action>> {
    const start: Action = () => { pidfileOf(context).disabled = 'enabled'; return launch(context); };
    return {
        show: () => show(context),
        compact: () => compact(context, note),
        handoff: () => (handoff === null ? USAGE : handoffCommand(handoff, productionWiring(context.deps.processes))),
        configure: () => configure(context),
        start,
        startup: () => (disabled(context) ? OK : launch(context)),
        ensure: () => (disabled(context) ? OK : launch(context, 'quiet')),
        stop: () => stop(context),
        toggle: (arg) => (disabled(context) || pidfileOf(context).alive() === null ? start(arg) : stop(context)),
        status: () => statusCommand(pidfileOf(context), m(context).cli, herdrConfigPathOf(context.env, textOf(context.env['HOME'] ?? homedir())), context.config, context.deps.processes),
        column: () => toggle(context, false),
        columns: () => toggle(context, true),
        refresh: () => refresh(context),
        backend: (arg) => backend(context, arg, modelArg),
        rollback: () => rollbackCommand(m(context).rollback, context.deps.processes),
    };
}

type Parsed = ReturnType<typeof parseArguments>;

function parsedOf(argv: readonly string[]): Parsed | { readonly positionals: readonly string[]; readonly note: undefined; readonly handoff: null } {
    return RAW.has(argv[0]) ? { positionals: [argv[0] ?? ''], note: undefined, handoff: null } : parseArguments([...argv]);
}

function lookup(context: CliContext, argv: readonly string[], name: string | undefined, commands: Readonly<Record<string, Action>>): Action | undefined {
    const own: Readonly<Record<string, Action>> = { [EVAL]: () => evalCommand(argv.slice(1)), [AUTOCOMPACT]: () => autocompactCommand(argv.slice(1)), [IMPORT_SESSIONS]: () => importSessionsWired(context, argv.slice(1)) };
    return name === undefined ? undefined : own[name] ?? commands[name] ?? slottedCommand(name, argv.slice(1));
}

async function attempt(command: Action, arg: string | undefined, io: CliIo): Promise<ExitCode> {
    try {
        return await command(arg);
    } catch (error) {
        io.err(`tab-recap: 1 — ${error instanceof Error ? error.message : String(error)}`);
        return FAILED;
    }
}

export async function runCommand(argv: readonly string[], env: CliEnv, io: CliIo, deps: CliDeps, config: Config): Promise<ExitCode> {
    const parsed = parsedOf(argv);
    const [name, arg, modelArg] = 'positionals' in parsed ? parsed.positionals : [];
    const context: CliContext = { env, io, deps, config };
    const commands = actionsOf(context, modelArg, 'positionals' in parsed ? parsed.note : undefined, 'positionals' in parsed ? parsed.handoff : null);
    const usage = async (): Promise<string> => m(context).cli.usage(must(parseText([...Object.keys(commands), EVAL, AUTOCOMPACT, IMPORT_SESSIONS, ...(await listedWords(settingGetOf(config)))].join('|'))));
    const command = lookup(context, argv, name, commands);
    if (!RAW.has(name) && argv.some((word) => HELP_FLAGS.has(word))) {
        io.out(await usage());
        return OK;
    }
    if ('problem' in parsed || command === undefined) {
        io.err(`tab-recap: 2 — ${'problem' in parsed ? `${parsed.problem}\n` : ''}${await usage()}`);
        return USAGE;
    }
    return attempt(command, arg, io);
}
