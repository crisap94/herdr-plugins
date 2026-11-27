import { createServer, connect, type Server, type Socket } from 'node:net';
import { rmSync } from 'node:fs';

export interface Held {
    arrived(): Promise<void>;
    release(): void;
}

export interface HerdrGate {
    readonly path: string;
    hold(method: string): Held;
    close(): Promise<void>;
}

interface Hold {
    readonly method: string;
    captured: (() => void) | null;
    released: boolean;
    reach: () => void;
}

function linesOf(sink: (line: string) => void): (chunk: Buffer) => void {
    let rest = '';
    return (chunk) => {
        rest += chunk.toString();
        for (let end = rest.indexOf('\n'); end >= 0; end = rest.indexOf('\n')) {
            sink(rest.slice(0, end));
            rest = rest.slice(end + 1);
        }
    };
}

function parsed(line: string): { readonly id?: unknown; readonly method?: unknown } {
    try {
        const found: unknown = JSON.parse(line);
        return typeof found === 'object' && found !== null ? found : {};
    } catch {
        return {};
    }
}

export async function herdrGate(path: string, upstream: () => string): Promise<HerdrGate> {
    const holds: Hold[] = [];
    const sockets = new Set<Socket>();

    const serve = (client: Socket): void => {
        const toHerdr = connect(upstream());
        const methods = new Map<string, string>();
        const state = { waiting: 0, upstreamDone: false };
        const finish = (): void => {
            if (state.upstreamDone && state.waiting === 0) {
                client.end();
            }
        };
        sockets.add(client);
        sockets.add(toHerdr);
        client.on('data', linesOf((line) => {
            const { id, method } = parsed(line);
            if (typeof id === 'string' && typeof method === 'string') {
                methods.set(id, method);
            }
            toHerdr.write(`${line}\n`);
        }));
        toHerdr.on('data', linesOf((line) => {
            const { id } = parsed(line);
            const method = typeof id === 'string' ? methods.get(id) : undefined;
            const hold = holds.find((candidate) => candidate.method === method && candidate.captured === null && !candidate.released);
            const forward = (): void => { client.write(`${line}\n`); };
            if (hold === undefined) {
                forward();
                return;
            }
            state.waiting += 1;
            hold.captured = (): void => {
                forward();
                state.waiting -= 1;
                finish();
            };
            hold.reach();
        }));
        toHerdr.on('close', () => {
            state.upstreamDone = true;
            sockets.delete(toHerdr);
            finish();
        });
        client.on('close', () => {
            toHerdr.destroy();
            sockets.delete(client);
        });
        client.on('error', () => { client.destroy(); });
        toHerdr.on('error', () => { toHerdr.destroy(); });
    };

    const server: Server = createServer(serve);
    await new Promise<void>((resolve) => { server.listen(path, resolve); });

    return {
        path,
        hold: (method) => {
            const hold: Hold = { method, captured: null, released: false, reach: () => undefined };
            const arrived = new Promise<void>((resolve) => { hold.reach = resolve; });
            holds.push(hold);
            return {
                arrived: () => arrived,
                release: () => {
                    hold.released = true;
                    hold.captured?.();
                    hold.captured = null;
                },
            };
        },
        close: async () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
            rmSync(path, { force: true });
        },
    };
}
