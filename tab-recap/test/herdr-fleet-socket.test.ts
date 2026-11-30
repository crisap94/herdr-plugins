import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL } from '@stateforge-labs/herdr-sdk';
import { resetHerdrClients } from '#src/adapters/herdr/client.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { parseSocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import { paneId } from '#test/support/ids.ts';
import { socketsOf } from '#src/daemon/host-sockets.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { must, textOf } from '@stateforge-labs/session-ledger';

const snapshot = { panes: [{ pane_id: 'w1:p1', tab_id: 'w1:t1', tokens: { note: 'given' } }], agents: [], layouts: [], focused_tab_id: 'w1:t1' };

const replies: Record<string, unknown> = {
    ping: { protocol: PROTOCOL, version: 'test' },
    'session.snapshot': { snapshot },
    'pane.get': { pane: snapshot.panes[0] },
};

test('a fleet given a socket talks to that socket and not to the one in the environment', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recap-fleet-'));
    const path = join(dir, 'herdr.sock');
    const methods: string[] = [];
    const server = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
            for (const line of chunk.split('\n').filter((entry) => entry !== '')) {
                const request: { id: string; method: string } = JSON.parse(line);
                methods.push(request.method);
                socket.write(`${JSON.stringify({ id: request.id, result: replies[request.method] ?? {} })}\n`);
            }
        });
    });
    await new Promise<void>((resolve) => { server.listen(path, resolve); });
    const before = process.env['HERDR_SOCKET_PATH'];
    process.env['HERDR_SOCKET_PATH'] = join(dir, 'absent.sock');
    resetHerdrClients();
    try {
        const fleet = new HerdrFleetPorts(textOf(dir), must(parseSocketPath(path)));
        const seen = await fleet.snapshot();
        assert.deepEqual(seen.kind === 'snapshot' ? [seen.kind, seen.focusedTab] : [seen.kind], ['snapshot', 'w1:t1']);
        const tokens = await fleet.read(paneId('w1:p1'));
        assert.deepEqual(tokens.kind === 'tokens' ? [...tokens.tokens].map(([name, value]) => [String(name), String(value)]) : [], [['note', 'given']]);
        assert.ok(methods.includes('session.snapshot') && methods.includes('pane.get'));
    } finally {
        resetHerdrClients();
        if (before === undefined) { delete process.env['HERDR_SOCKET_PATH']; } else { process.env['HERDR_SOCKET_PATH'] = before; }
        server.close();
        rmSync(dir, { recursive: true });
    }
});

test('the recorded terminal socket wins over the environment, and the environment fills what is not recorded', () => {
    const env = { HERDR_SOCKET_PATH: '/run/env-herdr.sock', HC_SOCKET: '/run/env-hc.sock' };
    assert.deepEqual(socketsOf({ terminal: { socket: fsPathOf('/run/recorded-herdr.sock') } }, env), { terminal: '/run/recorded-herdr.sock', desktop: '/run/env-hc.sock' });
    assert.deepEqual(socketsOf({}, env), { terminal: '/run/env-herdr.sock', desktop: '/run/env-hc.sock' });
    assert.equal(env.HERDR_SOCKET_PATH, '/run/env-herdr.sock');
});
