import { failureCauseOf, parseThrown, textOf, unknown } from '@stateforge-labs/session-ledger';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { markStopping } from '#src/adapters/os/stop-request.ts';
import type { DaemonApiPort, DaemonView } from '#src/ports/daemon-commands.ts';
import type { SlotName } from '#src/wire/api/index.ts';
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

const viewOf = (deps: CommandDeps): DaemonView => ({
    pid: deps.daemon.deps.self, plugin: textOf(codeVersion() ?? 'unknown'), startedAt: deps.daemon.deps.startedAt, beatAt: deps.now(), state: 'stopping', slots: slotsOf(deps),
});

type Restarted = ReturnType<DaemonApiPort['restart']>;

export const makeRestart: CommandMaker<'restart'> = (deps) => (): Restarted => {
    const { deps: daemon } = deps.daemon;
    try {
        markStopping(daemon.config.stateDirectory(), daemon.self);
        process.kill(daemon.self, 'SIGTERM');
    } catch (error) {
        return Promise.resolve(unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) }));
    }
    return Promise.resolve({ kind: 'ok', value: viewOf(deps) });
};
