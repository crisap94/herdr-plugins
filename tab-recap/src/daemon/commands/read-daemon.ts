import { textOf } from '@stateforge-labs/session-ledger';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { stopAskOf } from '#src/adapters/os/stop-request.ts';
import type { DaemonApiPort, DaemonView } from '#src/ports/daemon-commands.ts';
import type { DaemonState, SlotName } from '#src/wire/api/index.ts';
import { SLOT_TABLE } from '../slot-table.ts';
import { parseSwitch } from '../slots.ts';
import { settingGetOf } from '../config.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';

function slotsOf(deps: CommandDeps): Readonly<Record<SlotName, 'on' | 'off'>> {
    const get = settingGetOf(deps.daemon.deps.config);
    const entries = SLOT_TABLE.map((entry): readonly [SlotName, 'on' | 'off'] => {
        const set = parseSwitch(get(entry.key));
        return [entry.name, set === 'unset' ? entry.defaultOn : set];
    });
    return { hooks: 'off', view: 'off', roll: 'off', timing: 'off', agent: 'off', ...Object.fromEntries(entries) };
}

export const daemonStateOf = (deps: CommandDeps): DaemonState => {
    const { config, self } = deps.daemon.deps;
    return stopAskOf(config.stateDirectory(), self) === 'asked' ? 'stopping' : 'serving';
};

const STARTED_WITH = textOf(codeVersion() ?? 'unknown');

export const daemonViewOf = (deps: CommandDeps): DaemonView => ({
    pid: deps.daemon.deps.self, plugin: STARTED_WITH, startedAt: deps.daemon.deps.startedAt, beatAt: deps.now(), state: daemonStateOf(deps), slots: slotsOf(deps),
});

export const makeDaemon: CommandMaker<'daemon'> = (deps) => (): ReturnType<DaemonApiPort['daemon']> => Promise.resolve({ kind: 'ok', value: daemonViewOf(deps) });
