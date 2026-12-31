import type { LaunchPort, Mode, Running, SlotContext } from '../slots.ts';
import type { GlowCache, GlowSpawn } from '../view/glow-cache.ts';
import type { IntentCommands, IntentSink } from '../view/intents.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { CompactStart } from '#src/recap/application/compact-start.ts';
import type { Done } from '#src/ports/columns.ts';
import type { HiddenState } from '#src/recap/domain/board.ts';
import type { Text } from '@stateforge-labs/session-ledger';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';

export const defaultOn: Mode = 'on';

const hiddenIn = (state: HiddenState, tab: Text): Presence => ((state.all ? !state.shown.includes(tab) : state.hidden.includes(tab)) ? 'present' : 'absent');

const commandsOf = new WeakMap<Store, IntentCommands>();

export const bindViewCommands = (store: Store, commands: IntentCommands): void => { commandsOf.set(store, commands); };

export type ViewContext = Pick<SlotContext, 'root' | 'version' | 'store' | 'observe' | 'clock' | 'log' | 'viewers'> & Partial<Pick<SlotContext, 'glow' | 'launch'>>;

const systemGlow = (): GlowSpawn => async (args, input) => {
    const processes = await import('node:child_process');
    const text = await import('@stateforge-labs/session-ledger');
    try {
        const child = processes.spawn('glow', [...args], { timeout: 5000 });
        const closed = new Promise<number | null>((resolve) => {
            child.once('close', resolve);
            child.once('error', () => resolve(null));
        });
        child.stdin.end(input);
        let output = '';
        for await (const chunk of child.stdout) {
            output += String(chunk);
        }
        const code = await closed;
        const parsed = code === 0 ? text.parseText(output) : null;
        return parsed !== null && parsed.kind === 'ok' ? parsed.value : null;
    } catch {
        return null;
    }
};

const launcherFor = async (context: ViewContext): Promise<LaunchPort> => {
    const processes = await import('node:child_process');
    const host = await import('#src/host/install.mjs');
    const intents = await import('../view/intents.ts');
    const slots = await import('../slots.ts');
    const text = await import('@stateforge-labs/session-ledger');
    return (launch): void => {
        const line = host.ownLine(host.installOf(), 'command', [text.textOf(launch.kind)]);
        const child = processes.spawn(line.command, [...line.args], { detached: true, stdio: 'ignore', env: { ...process.env, ...intents.launchEnv(launch) } });
        child.on('error', (error: Error) => {
            context.log(slots.parseLine(`view launch: ${error.message}`));
        });
        child.unref();
    };
};

const glowFor = async (context: ViewContext): Promise<GlowCache> => {
    const glow = await import('../view/glow-cache.ts');
    return glow.glowCache(context.glow ?? systemGlow());
};

const compactFor = async (context: ViewContext): Promise<CompactStart> => {
    const herdr = await import('#src/adapters/herdr/fleet.ts');
    const text = await import('@stateforge-labs/session-ledger');
    const slots = await import('../slots.ts');
    return {
        askNote(tab: ScopeId, pane: SessionKey | null): Promise<Done> {
            return new herdr.HerdrFleetPorts(text.textOf(context.root)).agents().askNote(tab, pane);
        },
        queue(): Done {
            context.log(slots.parseLine('compact: skipped before daemon commands were ready'));
            return { kind: 'done' };
        },
    };
};

const intentsFor = async (context: ViewContext): Promise<IntentSink> => {
    const intents = await import('../view/intents.ts');
    const herdr = await import('#src/adapters/herdr/fleet.ts');
    const text = await import('@stateforge-labs/session-ledger');
    const config = await import('../config.ts');
    return intents.runIntent({
        commands: () => commandsOf.get(context.store) ?? null,
        isHidden: (tab: ScopeId): Presence => hiddenIn(context.store.visibility.readHidden(), text.textOf(tab)),
        observe: context.observe,
        show: (tab: ScopeId): Promise<Done> => new herdr.HerdrFleetPorts(text.textOf(context.root)).show(tab),
        compact: await compactFor(context),
        compactNote: () => config.loadSettings().compactNote,
        launch: context.launch ?? await launcherFor(context),
        log: context.log,
    });
};

export const slot = {
    start: async (context: ViewContext): Promise<Running> => {
        const server = await import('../view/server.ts');
        const frames = await import('../view/frames.ts');
        const texts = await import('../view/texts.ts');
        const config = await import('../config.ts');
        const slots = await import('../slots.ts');
        const paths = await import('#src/wire/paths.ts');
        const cache = await glowFor(context);
        const source = frames.frameSource({ store: context.store, glow: cache, clock: context.clock, version: () => context.version, config: config.loadSettings });
        const started = await server.startViewServer({
            socketPath: server.parseSocketPath(paths.viewSocketPath(context.root)),
            frames: source,
            intents: await intentsFor(context),
            texts: () => texts.viewTexts(config.loadSettings().locale),
            version: context.version ?? slots.parseVersion('unknown'),
            log: context.log,
        });
        if (started === null) {
            return { stop: (): void => undefined };
        }
        const detach = context.viewers.attach(started.watching);
        const unsubscribe = cache.onReady(() => {
            started.refresh();
        });
        return {
            poll: (): void => {
                started.refresh();
            },
            stop: async (): Promise<void> => {
                unsubscribe();
                detach();
                await started.stop('shutdown');
            },
        };
    },
};
