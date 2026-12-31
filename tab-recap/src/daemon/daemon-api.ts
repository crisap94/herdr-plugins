import type { ApiLink } from '#src/adapters/desktop/frontend.ts';
import { apiContextOf } from '#src/adapters/desktop/frontend.ts';
import { startDesktopApi, systemApiPresence } from '#src/adapters/api/start.ts';
import { HindsightClient, type HindsightConfig } from '#src/adapters/memory/hindsight.ts';
import { LocalMemoryPort } from '#src/adapters/memory/publisher.ts';
import type { AgentRoute } from '#src/ports/agent-tools.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { apiSocketPath } from '#src/wire/paths.ts';
import { LOCAL_PERSONAL_BANK, must, parseText, type Text } from '@stateforge-labs/session-ledger';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { settingGetOf, stateDirectory, type Config } from './config.ts';
import { parseLine, parseRoot } from './slots.ts';
import type { Logger } from './daemon-deps.ts';
import type { Wired } from './wired.ts';

export interface DaemonApiHandle {
    readonly close: () => void;
}

export interface DaemonApiOptions {
    readonly root: FsPath;
    readonly config: Config;
}

async function agentRouteFor(wired: Wired, root: FsPath, config: Config, log: Logger): Promise<AgentRoute | null> {
    if (settingGetOf(config)('TAB_RECAP_AGENT_TOOLS') !== 'on') {
        return null;
    }
    const { agentRouteOf, refreshAgentRelay } = await import('#src/adapters/agent/wiring.ts');
    refreshAgentRelay({ root: parseRoot(root), log: (line): void => { log(line); } });
    const client = new HindsightClient((): HindsightConfig => {
        const s = config.loadSettings();
        return { url: s.hindsightUrl, keyEnv: s.hindsightKeyEnv };
    });
    const memory = new LocalMemoryPort(client, () => config.loadSettings(), () => [
        ...new Set<Text>([LOCAL_PERSONAL_BANK, ...wired.store.memoryOutbox.knownBanks()]),
    ]);
    return wired.proposals === null ? null : agentRouteOf({ board: () => wired.router.current, store: wired.store, clock: wired.clock }, wired.proposals, memory);
}

export async function startDaemonApi(wired: Wired, link: ApiLink, log: Logger, owner: Presence, options?: DaemonApiOptions): Promise<DaemonApiHandle> {
    const unbind = link.useCommands(wired.commands);
    const agentTools = options === undefined ? null : await agentRouteFor(wired, options.root, options.config, (line): void => { log(parseLine(line)); });
    const api = startDesktopApi(apiContextOf(link, () => wired.clock.now(), wired.commands, agentTools, () => wired.store.memoryOutbox.counts()), log, owner === 'present' ? systemApiPresence() : 'absent', { socketPath: must(parseText(apiSocketPath(options?.root ?? stateDirectory()))) });
    return { close: (): void => { api?.close(); unbind(); wired.daemonBus.close(); } };
}
