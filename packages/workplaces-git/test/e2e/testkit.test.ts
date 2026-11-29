import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import { test } from 'node:test';
import { log } from 'isomorphic-git';
import { AUTHOR, commitFiles, makeRepo } from '@stateforge-labs/workplaces-git/testkit';

test('commitFiles adds a commit by the fixture author on top of the first one', async () => {
    const repo = await makeRepo('workplaces-testkit-', { 'a.txt': 'one\n' });
    try {
        await commitFiles(repo.root, { 'b.txt': 'two\n' }, 'second');
        const [top, first] = await log({ fs: { promises: fsp }, dir: repo.root });
        assert.equal(top?.commit.message.trim(), 'second');
        assert.equal(first?.commit.message.trim(), 'first');
        assert.equal(top.commit.author.name, AUTHOR.name);
    } finally {
        repo.clean();
    }
});
