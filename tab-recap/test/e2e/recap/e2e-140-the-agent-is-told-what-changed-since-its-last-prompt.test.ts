import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from '#test/e2e/support/engine-world.ts';
import { compactionWorld, SESSION, type CompactionWorld } from '#test/e2e/support/compaction-world.ts';

const FIRST = JSON.stringify({ ops: [add('goal', 'Add a cart to the shop', 'Add a cart to the shop'), add('needs', 'Confirm the totals schema', 'Confirm the totals schema')] });
const SECOND = JSON.stringify({ ops: [add('needs', 'Pick the rounding rule', 'Pick the rounding rule')] });

const contextOf = (body: string): string | null => {
    if (body === '') {
        return null;
    }
    const parsed: { hookSpecificOutput?: { additionalContext?: string } } = JSON.parse(body);
    return parsed.hookSpecificOutput?.additionalContext ?? null;
};

describe('the daemon tells the agent of a followed lane what changed since its last prompt', () => {
    let made: CompactionWorld;

    const prompt = async (session: string = SESSION): Promise<string | null> => {
        const replied = await made.hook('/hook/claude', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt: 'go on', cwd: '/work' });
        assert.equal(replied.status, 200);
        return contextOf(replied.body);
    };

    before(async () => {
        made = await compactionWorld({ TAB_RECAP_SESSION_SCOPES: 'on', TAB_RECAP_HOOKS_FEED: 'on' });
        made.world.model.answer(1, FIRST);
        made.world.model.answer(2, SECOND);
        made.world.model.answer('default', JSON.stringify({ ops: [] }));
        made.world.typing();
        made.world.announce(['w1:p1']);
        made.world.grow(1);
        await made.world.start();
        made.world.turn();
        await made.world.until(() => (made.world.rows('SELECT id FROM run').length === 1 ? true : undefined), 'the first run');
    });

    after(async () => {
        await made.close();
    });

    test('a resumed session gets its facts back on its first prompt, once', { timeout: 30_000 }, async () => {
        const started = await made.hook('/hook/claude', { session_id: SESSION, hook_event_name: 'SessionStart', source: 'resume', cwd: '/work' });
        assert.equal(contextOf(started.body), null, 'the SessionStart stays silent');
        const restored = await prompt();
        assert.ok(restored !== null && restored.includes('Confirm the totals schema') && restored.includes('Add a cart to the shop'), String(restored));
        assert.equal(await prompt(), null, 'the restore comes once, and nothing changed');
    });

    test('a fact the writer adds after that is named on the next prompt, with a short id, and then not again', { timeout: 30_000 }, async () => {
        made.world.grow(1);
        made.world.turn();
        await made.world.until(() => (made.world.rows('SELECT id FROM run').length === 2 ? true : undefined), 'the second run');
        const fed = await prompt();
        assert.ok(fed !== null);
        assert.match(fed, /- new need #[0-9a-z]{6,}: Pick the rounding rule/u);
        assert.ok(!fed.includes('Confirm the totals schema'));
        assert.equal(await prompt(), null);
    });

    test('a session the daemon does not follow gets nothing', async () => {
        assert.equal(await prompt('00000000-0000-4000-8000-0000000000ff'), null);
    });
});
