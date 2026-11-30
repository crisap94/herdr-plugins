import { HerdrTransportError, ProtocolPolicy, connectPlugin } from '@stateforge-labs/herdr-sdk';
import type { EventSubscription, Subscription } from '@stateforge-labs/herdr-sdk';
import { connectAdmin } from '@stateforge-labs/herdr-sdk/admin';
import type { PluginClient } from '@stateforge-labs/herdr-sdk';
import type { AdminClient } from '@stateforge-labs/herdr-sdk/admin';
import type { SocketPath } from '#src/adapters/herdr-core/sdk-core.ts';

const CALL_TIMEOUT_MS = 10_000;

interface Connection {
    close(): void;
}

interface Slot<C extends Connection> {
    current: Promise<C> | null;
}

const DEFAULT_SOCKET = '';

class Slots<C extends Connection> {
    private readonly held = new Map<string, Slot<C>>();

    at(socket: SocketPath | undefined): Slot<C> {
        const key = socket ?? DEFAULT_SOCKET;
        const found = this.held.get(key);
        if (found !== undefined) {
            return found;
        }
        const made: Slot<C> = { current: null };
        this.held.set(key, made);
        return made;
    }

    all(): readonly Slot<C>[] {
        return [...this.held.values()];
    }
}

const plugins = new Slots<PluginClient>();
const admins = new Slots<AdminClient>();

const BASE = { timeoutMs: CALL_TIMEOUT_MS, protocolPolicy: ProtocolPolicy.Minimum };

const openPlugin = (socket?: SocketPath): Promise<PluginClient> => connectPlugin(socket === undefined ? BASE : { ...BASE, socketPath: socket });
const openAdmin = (socket?: SocketPath): Promise<AdminClient> => connectAdmin(socket === undefined ? BASE : { ...BASE, socketPath: socket });

async function use<C extends Connection, T>(slot: Slot<C>, open: () => Promise<C>, run: (client: C) => Promise<T>): Promise<T> {
    const pending = slot.current ?? (slot.current = open());
    let client: C;
    try {
        client = await pending;
    } catch (error) {
        if (slot.current === pending) {
            slot.current = null;
        }
        throw error;
    }
    try {
        return await run(client);
    } catch (error) {
        if (error instanceof HerdrTransportError && slot.current === pending) {
            slot.current = null;
        }
        throw error;
    }
}

export function subscribeOnOwnClient(specs: readonly Subscription[], socket?: SocketPath): Promise<EventSubscription> {
    return openPlugin(socket).then((client) => client.events.subscribe(specs));
}

export function usePlugin<T>(run: (client: PluginClient) => Promise<T>, socket?: SocketPath): Promise<T> {
    return use(plugins.at(socket), () => openPlugin(socket), run);
}

export function useAdmin<T>(run: (client: AdminClient) => Promise<T>, socket?: SocketPath): Promise<T> {
    return use(admins.at(socket), () => openAdmin(socket), run);
}

function drop<C extends Connection>(slot: Slot<C>): void {
    const held = slot.current;
    slot.current = null;
    held?.then((client) => { client.close(); return null; }, () => null);
}

export interface HerdrClients {
    readonly socket: SocketPath | undefined;
    plugin<T>(run: (client: PluginClient) => Promise<T>): Promise<T>;
    admin<T>(run: (client: AdminClient) => Promise<T>): Promise<T>;
}

export const herdrAt = (socket: SocketPath | undefined): HerdrClients => ({
    socket,
    plugin: (run) => usePlugin(run, socket),
    admin: (run) => useAdmin(run, socket),
});

export function resetHerdrClients(): void {
    plugins.all().forEach(drop);
    admins.all().forEach(drop);
}
