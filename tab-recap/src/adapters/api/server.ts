import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Server } from 'node:http';
import { err, instant, must, ok, parseCount, parseNonEmptyText, parseText, type Count, type Instant, type NonEmptyText, type Result, type Text } from '@stateforge-labs/session-ledger';
import { socketPathMax } from '#src/host/bun-host.mjs';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { API_SOCKET_DIR, API_SOCKET_FILE } from '#src/wire/api/index.ts';
import { codeVersion } from '../os/plugin-version.ts';
import type { DesktopEngine } from '../desktop/engine.ts';
import type { ApiContext, ApiIdentity } from './call.ts';
import { API_TOKEN_BYTES } from './constants.ts';
import { removeDiscovery, SYSTEM_PID, writeDiscovery } from './discovery.ts';
import { listenSocket, listenTcp, newServer, shut } from './listeners.ts';
import { createRouter, groupsServed } from './router.ts';
import { servedFeatures } from './routes/index.ts';

export interface DesktopApiOptions {
    readonly socketPath?: Text | null;
    readonly socketMax?: Count;
    readonly plugin?: Text;
    readonly pid?: Pid;
}

const UNKNOWN_PLUGIN: Text = must(parseText('0.0.0'));

function withIdentity(context: ApiContext, identity: ApiIdentity): ApiContext {
    return { ...context, identity, get engine(): DesktopEngine | undefined { return context.engine; } };
}

export class DesktopApi {
    private readonly log: (line: NonEmptyText) => void;
    private readonly context: ApiContext;
    private readonly token: NonEmptyText = must(parseNonEmptyText(randomBytes(API_TOKEN_BYTES).toString('hex')));
    private readonly tcp: Server;
    private readonly unix: Server;
    private readonly socketPath: Text | null;
    private readonly socketMax: Count;
    private port: Count = must(parseCount(0));
    private started: Instant = instant(0);
    private closed: Flag = NO;
    private release: (() => Promise<void>) | null = null;

    constructor(context: ApiContext, log: (line: NonEmptyText) => void, options: DesktopApiOptions = {}) {
        const self = options.pid ?? SYSTEM_PID;
        this.log = log;
        this.socketPath = options.socketPath === undefined ? must(parseText(join(context.dir, API_SOCKET_DIR, API_SOCKET_FILE))) : options.socketPath;
        this.socketMax = options.socketMax ?? must(parseCount(socketPathMax()));
        const identity: ApiIdentity = { pid: self, plugin: options.plugin ?? codeVersion() ?? UNKNOWN_PLUGIN, features: servedFeatures(groupsServed(context, self)), startedAt: (): Instant => this.started };
        this.context = withIdentity(context, identity);
        const router = createRouter({ context: this.context, log, self, credentials: { token: this.token, port: (): Count => this.port }, startedAt: (): Instant => this.started });
        this.tcp = newServer(router, 'tcp');
        this.unix = newServer(router, 'socket');
    }

    async listen(): Promise<Result<Count, Text>> {
        const bound = await listenTcp(this.tcp);
        if (bound.kind === 'err') { return bound; }
        this.port = bound.value;
        this.started = instant(Date.now());
        const socket = await this.openSocket();
        if (this.closed === YES) {
            this.shutAll();
            return err(must(parseText('closed before it was listening')));
        }
        try {
            writeDiscovery(this.context.dir, { port: this.port, token: this.token, startedAt: this.started, ...(socket === null ? {} : { socket }) });
        } catch (failure) {
            this.closed = YES;
            this.shutAll();
            return err(must(parseText(failure instanceof Error ? failure.message : 'api.json not written')));
        }
        return ok(this.port);
    }

    close(): void {
        if (this.closed === YES) { return; }
        this.closed = YES;
        this.context.bus.close();
        removeDiscovery(this.context.dir, this.token);
        this.shutAll();
    }

    private async openSocket(): Promise<Text | null> {
        if (this.socketPath === null) { return null; }
        const started = await listenSocket(this.unix, this.socketPath, this.socketMax);
        if (started.kind === 'skipped') {
            this.log(must(parseNonEmptyText(`api: the socket is not served, tcp only: ${started.why}`)));
            return null;
        }
        this.release = started.release;
        return this.socketPath;
    }

    private shutAll(): void {
        shut(this.tcp);
        shut(this.unix);
        const release = this.release;
        this.release = null;
        if (release !== null) { void release(); }
    }
}
