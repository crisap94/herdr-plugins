import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brand, textOf, type LegacyWriter as Writer, type Written } from '@stateforge-labs/session-ledger';
import { DisplayedWriter } from '#src/adapters/job/scope-display.ts';
import { promptText } from '#src/adapters/job/prompts/recap-prompt.ts';
import { tabId } from '#test/support/ids.ts';
import { DESKTOP_LANE, SESSION_X, SESSION_Y, TERMINAL_LANE, askOf, scopeWorld, scopesOn, type ScopeParts } from './scope-world.ts';

const TURNS = 400;
const SESSION_Z = 'c3005eba-1111-2222-3333-444455556666';

interface Tally {
    readonly calls: number;
    readonly meanBytes: number;
}

const sizes: number[] = [];

const userTexts = (prompt: string): readonly string[] => [...prompt.matchAll(/<turn role="user"[^>]*>([^<]+)<\/turn>/g)].flatMap((found) => (found[1] === undefined ? [] : [found[1]]));

const replayWriter: Writer = {
    backend: textOf('fake'),
    contract: 'strict',
    write: (request): Promise<Written> => {
        const prompt = promptText(request);
        if (prompt.startsWith('<correction_input')) {
            return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops: [] })), costUsd: brand<number, 'Usd'>(0) });
        }
        sizes.push(Buffer.byteLength(prompt));
        const ops = userTexts(prompt).map((said) => ({ op: 'add', section: 'now', text: `Worked on ${said}`, anchor: said }));
        return Promise.resolve({ kind: 'written', text: textOf(JSON.stringify({ ops })), costUsd: brand<number, 'Usd'>(0) });
    },
};

const plain = (name: string): ScopeParts => ({ name, writer: () => replayWriter });

const scoped = (name: string): ScopeParts => ({ ...scopesOn({ name }), writer: (_inner, store) => new DisplayedWriter(replayWriter, store.scopes) });

const tallyOf = (): Tally => {
    const asked = sizes.splice(0);
    return { calls: asked.length, meanBytes: Math.round(asked.reduce((sum, size) => sum + size, 0) / TURNS) };
};

async function twoViews(parts: ScopeParts): Promise<Tally> {
    const world = scopeWorld(parts);
    try {
        const terminal = world.lane(TERMINAL_LANE);
        const desktop = world.lane(DESKTOP_LANE);
        world.recaps.sync(tabId(TERMINAL_LANE.tab), [terminal]);
        world.recaps.sync(tabId(DESKTOP_LANE.tab), [desktop]);
        for (let n = 1; n <= TURNS; n += 1) {
            world.say(SESSION_X, askOf(`pair ${n}`, 1));
            await world.turn(n % 2 === 1 ? TERMINAL_LANE : DESKTOP_LANE, [n % 2 === 1 ? terminal : desktop]);
        }
        return tallyOf();
    } finally {
        world.done();
    }
}

const speaks = (turn: number, at: number): boolean => (turn + at) % 3 !== 0;

async function sideBySide(parts: ScopeParts): Promise<Tally & { readonly spoken: number }> {
    const world = scopeWorld(parts);
    try {
        const sessions = [SESSION_X, SESSION_Y, SESSION_Z];
        const lanes = sessions.map((session, at) => world.lane({ ...TERMINAL_LANE, pane: `w1:p${at + 1}` }, session));
        let spoken = 0;
        for (let n = 1; n <= TURNS; n += 1) {
            sessions.forEach((session, at) => {
                if (speaks(n, at)) {
                    world.say(session, askOf(`side ${at} ${n}`, 1));
                    spoken += 1;
                }
            });
            await world.turn(TERMINAL_LANE, lanes);
        }
        return { ...tallyOf(), spoken };
    } finally {
        world.done();
    }
}

test('calls and input bytes per turn', { timeout: 600_000 }, async () => {
    const pairOff = await twoViews(plain('replay-pair-off'));
    const pairOn = await twoViews(scoped('replay-pair-on'));
    assert.equal(pairOn.calls, pairOff.calls, 'one session in two views: the same calls as today');
    assert.equal(pairOn.calls, TURNS);
    const sideOff = await sideBySide(plain('replay-side-off'));
    const sideOn = await sideBySide(scoped('replay-side-on'));
    assert.equal(sideOff.calls, TURNS, 'one call per tab turn today');
    assert.equal(sideOn.calls, sideOn.spoken, 'one call per session with new bytes');
    process.stdout.write(`scope-replay over ${TURNS} turns: two views off ${pairOff.calls} calls, ${pairOff.meanBytes} B/turn; on ${pairOn.calls} calls, ${pairOn.meanBytes} B/turn. side by side off ${sideOff.calls} calls, ${sideOff.meanBytes} B/turn; on ${sideOn.calls} calls, ${sideOn.meanBytes} B/turn\n`);
});
