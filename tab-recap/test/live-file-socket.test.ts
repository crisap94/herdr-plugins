import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, must, parseDirectory, type Directory } from '@stateforge-labs/session-ledger';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { hostsMatch, readLiveHosts, retargetLiveHost, writeHostSocket } from '#src/adapters/os/hosts-file.ts';
import type { HostState } from '#src/adapters/os/hosts-file.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { LiveFile } from '#src/daemon/state.ts';
import type { Booting } from '#src/daemon/state.ts';

const OLD = '/run/user/1000/herdr-old.sock';
const NEW = '/run/user/1000/herdr-new.sock';
const SELF = must(parsePid(4_194_811));
const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) { rmSync(root, { recursive: true, force: true }); }
});

function world(): { readonly root: Directory; readonly live: LiveFile; readonly at: Booting } {
    const folder = mkdtempSync(join(tmpdir(), 'live-file-socket-'));
    roots.push(folder);
    const root = must(parseDirectory(folder));
    const at: Booting = {
        root, pidfile: new Pidfile(fsPathOf(folder)), storeHost: 'terminal', blocked: { value: 'open' }, self: SELF, clock: { now: () => instant(1_700_000_000_000) },
        pidfileAt: (path) => new Pidfile(path), sockets: () => ({ terminal: fsPathOf(OLD), desktop: null }), claudeHome: null,
    };
    return { root, at, live: new LiveFile(at, { terminal: fsPathOf(OLD), desktop: null }) };
}

const hostsAt = (state: HostState, socket: string | null): Parameters<LiveFile['write']>[0] => ({
    states: (): ReadonlyMap<RecapHostName, HostState> => new Map([['terminal', state]]),
    socketOf: () => (socket === null ? undefined : must(parseSocketPath(fsPathOf(socket)))),
});

describe('the live hosts file follows the socket a host was retargeted to', () => {
    test('a retarget followed by a later state write keeps hosts.live.json on the new socket, so hostsMatch stays same', () => {
        const { root, live } = world();
        writeHostSocket(root, 'terminal', fsPathOf(OLD));
        live.write(hostsAt('connected', null));
        assert.equal(hostsMatch(root, 'terminal', SELF), 'same');
        writeHostSocket(root, 'terminal', fsPathOf(NEW));
        retargetLiveHost(root, 'terminal', fsPathOf(NEW), SELF);
        assert.equal(hostsMatch(root, 'terminal', SELF), 'same');
        live.write(hostsAt('blind', NEW));
        assert.equal(readLiveHosts(root)['terminal']?.socket, NEW);
        assert.equal(readLiveHosts(root)['terminal']?.state, 'blind');
        assert.equal(hostsMatch(root, 'terminal', SELF), 'same');
    });

    test('a host that has no followed socket keeps the socket the daemon booted with', () => {
        const { root, live } = world();
        writeHostSocket(root, 'terminal', fsPathOf(OLD));
        live.write(hostsAt('connected', null));
        assert.equal(readLiveHosts(root)['terminal']?.socket, OLD);
    });

    test('a state write that follows no socket falls back to the boot socket, and hostsMatch reads changed after a retarget', () => {
        const { root, live } = world();
        writeHostSocket(root, 'terminal', fsPathOf(OLD));
        live.write(hostsAt('connected', null));
        writeHostSocket(root, 'terminal', fsPathOf(NEW));
        retargetLiveHost(root, 'terminal', fsPathOf(NEW), SELF);
        live.write(hostsAt('blind', null));
        assert.equal(hostsMatch(root, 'terminal', SELF), 'changed');
    });
});
