import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../support/engine-world.ts';
import { BRIEF, compactionWorld, SESSION, TAB, type CompactionWorld } from '../support/compaction-world.ts';

const FIRST = JSON.stringify({ ops: [add('goal', 'Add a cart to the shop', 'Add a cart to the shop'), add('needs', 'Confirm the totals schema', 'Confirm the totals schema')] });

describe('compact a lane whose recap lives in its session scope', () => {
    let made: CompactionWorld;

    before(async () => {
        made = await compactionWorld({ TAB_RECAP_COMPACT_BY: 'custom', TAB_RECAP_SESSION_SCOPES: 'on', HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({ tab_id: TAB, pane_id: 'w1:p1' }) });
        made.world.model.answer(1, FIRST);
        made.world.model.answer('default', BRIEF);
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

    test('the view holds no row of its own', () => {
        assert.deepEqual(made.world.rows(`SELECT id FROM fact WHERE tab_id = '${TAB}'`), []);
        assert.equal(made.world.rows(`SELECT id FROM fact WHERE tab_id = 'ss:claude:${SESSION}'`).length, 2);
    });

    test('the brief is written from the scope\'s open set and typed', { timeout: 30_000 }, async () => {
        made.world.grow(1);
        const ran = await made.world.world.command('compact', '--note', 'scoped');
        assert.equal(ran.code, 0, ran.stderr);
        assert.deepEqual(await made.awaitTyped(3), ['text /compact ', `text ${BRIEF}`, 'keys enter']);
        const brief = made.world.model.calls().find((prompt) => prompt.startsWith('<compaction_input')) ?? '';
        assert.match(brief, /<current_recap>\{"goal":"Add a cart to the shop".*"needs":\["Confirm the totals schema"\]/u, 'the brief job reads the scope\'s open set');
        assert.match(brief, /<session_history>[^]*<item section="needs"[^>]*>Confirm the totals schema<\/item>[^]*<\/session_history>/u, 'the brief job reads the scope\'s history for the pane');
        assert.equal(made.compactions()[0]?.['brief'], 'written');
    });
});

describe('a SessionStart after a compaction of a session the daemon follows in a scope', () => {
    let made: CompactionWorld;

    before(async () => {
        made = await compactionWorld({ TAB_RECAP_SESSION_SCOPES: 'on' });
        made.world.model.answer(1, FIRST);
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

    test('the daemon\'s own receiver restores the session scope\'s open set', { timeout: 30_000 }, async () => {
        const replied = await made.sessionStart();
        assert.equal(replied.status, 200);
        const context = (JSON.parse(replied.body) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
        assert.ok(['Add a cart to the shop', 'Confirm the totals schema'].every((text) => context.includes(text)), context);
    });
});
