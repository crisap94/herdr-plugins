import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { DaemonEvents } from '#src/ports/daemon-events.ts';

type SaveSettings = DaemonApiPort['saveSettings'];
type ChangeHost = DaemonApiPort['changeHost'];
type Restart = DaemonApiPort['restart'];

export function announcing(commands: DaemonApiPort, bus: Pick<DaemonEvents, 'publish'>): DaemonApiPort {
    const saveSettings: SaveSettings = async (values) => {
        const answer = await commands.saveSettings(values);
        if (answer.kind === 'ok' && answer.value.saved.length > 0) { bus.publish('settings', null); }
        return answer;
    };
    const changeHost: ChangeHost = async (host, change) => {
        const answer = await commands.changeHost(host, change);
        if (answer.kind === 'ok') { bus.publish('hosts', null); }
        if (answer.kind === 'refused' && answer.reason === 'daemon-stopping') { bus.publish('daemon', null); }
        return answer;
    };
    const restart: Restart = async () => {
        const answer = await commands.restart();
        if (answer.kind !== 'unknown') { bus.publish('daemon', null); }
        return answer;
    };
    return { ...commands, saveSettings, changeHost, restart };
}
