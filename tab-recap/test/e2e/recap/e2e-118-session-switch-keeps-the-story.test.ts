import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabId } from '#test/support/ids.ts';
import { countIn, shownFacts } from '#test/unify/adoption-world.ts';
import { DESKTOP_LANE, SCOPE_X, SCOPE_Y, SESSION_X, SESSION_Y, TERMINAL_LANE, askOf, scopeWorld, scopesOn } from '#test/unify/scope-world.ts';

const kindsOf = (world: ReturnType<typeof scopeWorld>, scope: string): readonly string[] =>
    world.store.db.prepare('SELECT DISTINCT kind FROM session_origin WHERE scope_id = ?').all(scope).map((row) => String(row['kind']));

test('a /clear keeps the tab\'s story', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e118-clear' }));
    try {
        const before = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('story', 2));
        await world.turn(TERMINAL_LANE, [before]);
        const story = shownFacts(world.store, TERMINAL_LANE.tab);
        assert.ok(story.length >= 2, story.join(', '));
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [world.lane(TERMINAL_LANE, SESSION_Y)]);
        assert.deepEqual(kindsOf(world, SCOPE_Y), ['carry']);
        const copied = world.store.db.prepare('SELECT f.text AS text FROM adopted_fact a JOIN fact f ON f.id = a.to_fact WHERE a.scope_id = ?').all(SCOPE_Y).map((row) => String(row['text']));
        assert.deepEqual(copied.toSorted(), [...story].toSorted(), 'the new session scope holds copies of the open set');
        const after = shownFacts(world.store, TERMINAL_LANE.tab);
        assert.deepEqual([...after].toSorted(), [...story].toSorted(), 'the view\'s brief shows each once');
    } finally {
        world.done();
    }
});

test('no carry into a scope that already exists', async () => {
    const world = scopeWorld(scopesOn({ name: 'e2e118-exists' }));
    try {
        const desktop = world.lane(DESKTOP_LANE, SESSION_Y);
        world.say(SESSION_Y, askOf('elsewhere', 1));
        await world.turn(DESKTOP_LANE, [desktop]);
        const terminal = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('mine', 1));
        await world.turn(TERMINAL_LANE, [terminal]);
        const held = countIn(world.store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${SCOPE_Y}'`);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [world.lane(TERMINAL_LANE, SESSION_Y)]);
        assert.deepEqual(kindsOf(world, SCOPE_Y), [], 'no carry');
        assert.equal(countIn(world.store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${SCOPE_Y}'`), held);
        assert.deepEqual([...shownFacts(world.store, TERMINAL_LANE.tab)].toSorted(), [...shownFacts(world.store, DESKTOP_LANE.tab)].toSorted(), 'the view shows the existing scope\'s set');
        assert.ok(countIn(world.store, `SELECT count(*) AS n FROM fact WHERE tab_id = '${SCOPE_X}'`) > 0);
    } finally {
        world.done();
    }
});
