import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { add } from '../support/engine-world.ts';
import { recapDaemonWorld, SESSION, TAB, type RecapDaemonWorld } from '../support/recap-daemon-world.ts';

const FIRST = JSON.stringify({ ops: [add('goal', 'Add a cart to the shop', 'Add a cart to the shop'), add('needs', 'Which payment provider', 'Add a cart to the shop')] });

interface Written {
    readonly target: string;
    readonly tokens: Readonly<Record<string, string | null>>;
}

const laneWrites = (world: RecapDaemonWorld): readonly Written[] => world.world.herdr.requests().flatMap((request) => {
    const params = request.params as { readonly pane_id?: string; readonly tokens?: Record<string, string | null>; readonly source?: string };
    return request.method === 'pane.report_metadata' && params.source === 'tab-recap' && params.tokens !== undefined && 'tab-recap-api' in params.tokens
        ? [{ target: params.pane_id ?? '', tokens: params.tokens }]
        : [];
});

describe('the lane tokens of a lane whose recap lives in its session scope', () => {
    let world: RecapDaemonWorld;

    before(async () => {
        world = await recapDaemonWorld({ TAB_RECAP_SESSION_SCOPES: 'on', TAB_RECAP_HERDR_EVENTS: 'on', TAB_RECAP_RUN_PACING: 'turn', TAB_RECAP_COMPACT_NOTE: 'skip' });
        world.model.answer(1, FIRST);
        world.model.answer('default', JSON.stringify({ ops: [] }));
        for (const method of ['pane.report_metadata', 'workspace.report_metadata']) {
            world.world.herdr.reply(method as never, { type: 'ok' } as never);
        }
        world.world.herdr.reply('workspace.list' as never, { type: 'workspace_list', workspaces: [{ workspace_id: 'w1' }] } as never);
        world.typing();
        world.announce(['w1:p1']);
        world.grow(1);
        await world.start();
    });

    after(async () => {
        await world.close();
    });

    test('after a turn the lane carries the scope\'s last recap and its one open need', { timeout: 30_000 }, async () => {
        world.turn();
        await world.until(() => (world.rows('SELECT id FROM run').length === 1 ? true : undefined), 'the first run');
        assert.deepEqual(world.rows(`SELECT id FROM fact WHERE tab_id = '${TAB}'`), [], 'the view holds no fact of its own');
        assert.equal(world.rows(`SELECT id FROM fact WHERE tab_id = 'ss:claude:${SESSION}'`).length, 2);
        const changed = await world.until(() => laneWrites(world).find((each) => each.tokens['tab-recap-needs'] === '1' && each.tokens['tab-recap-recap'] !== null), 'the lane tokens from the scope');
        assert.equal(changed.target, 'w1:p1');
        assert.match(String(changed.tokens['tab-recap-recap']), /^\d+$/u);
    });
});
