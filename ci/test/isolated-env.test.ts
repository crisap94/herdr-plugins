import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const repository = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const SCRIPT = join(repository, 'docs', 'research', 'studies', '2026-11-07-gui-spikes', 'scripts', 'isolated-env.sh');
const home = mkdtempSync(join(tmpdir(), 'isolated-env-'));
after(() => rmSync(home, { recursive: true, force: true }));

test('the spike environment points the tab-recap daemon and the herdr socket at the scratch session', () => {
    const run = spawnSync('bash', ['-c', `. "${SCRIPT}"; printf '%s\\n%s\\n%s' "$TAB_RECAP_STATE" "$HERDR_SOCKET_PATH" "$XDG_RUNTIME_DIR"`], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', HOME: home },
    });
    assert.equal(run.status, 0, run.stderr);
    const [state, socket, runtime] = run.stdout.split('\n') as [string, string, string];
    assert.equal(state, join(home, '.cache', 'hcs', 's', 'tab-recap'));
    assert.equal(socket, join(runtime, 'herdr.sock'));
    assert.ok(socket.startsWith(home));
});
