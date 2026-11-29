import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from '@stateforge-labs/session-ledger';
import { parseWorktreeWatch } from '@stateforge-labs/workplaces-git';

test('parseWorktreeWatch: the three lines of rev-parse; a missing line is refused', () => {
    const found = must(parseWorktreeWatch('/w/repo\n/w/repo/.git\n/w/repo/.git\n'));
    assert.deepEqual([found.root, found.gitDir, found.commonDir], ['/w/repo', '/w/repo/.git', '/w/repo/.git']);
    assert.equal(parseWorktreeWatch('/w/repo\n/w/repo/.git\n').kind, 'err');
    assert.equal(parseWorktreeWatch(null).kind, 'err');
});
