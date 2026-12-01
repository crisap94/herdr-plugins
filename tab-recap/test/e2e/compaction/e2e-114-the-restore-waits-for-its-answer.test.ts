import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRIEF, compactionWorld, type CompactionWorld } from '../support/compaction-world.ts';

const CODEX = 'w1:p1';
const AHEAD_MS = 20_000;
const HELD_MS = 1500;
const ROLLOUT = 'rollout-2026-11-26T10-00-00-0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b.jsonl';

function codexRollout(home: string): string {
    const day = new Date();
    const folder = join(home, '.codex', 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
    mkdirSync(folder, { recursive: true });
    const path = join(folder, ROLLOUT);
    writeFileSync(path, [
        { type: 'session_meta', payload: { cwd: '/work', id: '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b' } },
        { timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a cart to the shop' }] } },
    ].map((row) => `${JSON.stringify(row)}\n`).join(''));
    return path;
}

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

describe('compact on a codex lane while the daemon clock runs ahead of the wall clock', () => {
    let made: CompactionWorld;
    let rollout: string;

    before(async () => {
        made = await compactionWorld({ TAB_RECAP_COMPACT_BY: 'custom', HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({ tab_id: 'w1:t1', pane_id: 'w1:p9' }) });
        made.world.model.answer('default', BRIEF);
        made.world.typing();
        rollout = codexRollout(made.world.world.home);
        made.lanes([{ pane: CODEX, agent: 'codex', status: 'idle', cwd: '/work' }]);
        await made.world.start();
    });

    after(async () => {
        await made.close();
    });

    test('the turn that ran the /compact does not count as the answer to the restore message', { timeout: 30_000 }, async () => {
        const ran = await made.world.world.command('compact');
        assert.equal(ran.code, 0, ran.stderr);
        await made.awaitTyped(2, CODEX);
        await made.world.world.advance(AHEAD_MS);
        made.settle(CODEX);
        appendFileSync(rollout, `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'compacted', payload: { message: '', replacement_history: [] } })}\n`);
        await made.awaitTyped(3, CODEX);
        await made.awaitStage('restoring', CODEX);
        await nap(HELD_MS);
        assert.deepEqual(made.compactions().map((row) => row['stage']), ['restoring']);
    });

    test('the turn that answers the restore message ends the compaction', { timeout: 30_000 }, async () => {
        made.settle(CODEX);
        const done = await made.awaitStage('compacted', CODEX);
        assert.deepEqual([done['agent'], done['brief']], ['codex', 'written']);
    });
});
