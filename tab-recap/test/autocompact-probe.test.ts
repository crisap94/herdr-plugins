import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../bin/autocompact-probe.ts';
import { captured } from '#test/support/captured.ts';

test('the probe without --dir prints the usage and exits 2', async () => {
    const ran = await captured(() => main(['--arm', 'jev', '--rep', '1']));
    assert.equal(ran.status, 2);
    assert.match(ran.stderr, /^usage: autocompact-probe\.ts --dir <exp002 dir>/m);
});
