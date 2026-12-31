import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS_ENABLED, REASON } from 'herdr-desktop-mods/tab-recap/contract';
import { compactBody, replyRoute, typingReason } from '../mods/tab-recap/typing.js';
import { MESSAGES } from 'herdr-desktop-mods/tab-recap/catalog';
import { keyAction } from 'herdr-desktop-mods/tab-recap/keys';
import type { KeyPress } from '../types/tab-recap-keys.d.ts';

const modifiers = { shift: false, control: false, alt: false, platform: false, function: false };
const press = (key: string): KeyPress => ({ key, keystroke: key, modifiers });
const answer = (status: number, error: string): { readonly ok: boolean; readonly status: number; readonly text: string } => ({ ok: status < 400, status, text: JSON.stringify({ error }) });

test('Compact and Reply are switched on', () => {
    assert.deepEqual(ACTIONS_ENABLED, { compact: true, reply: true });
});

test('Compact builds the request body with the tab, lane and note, keeping an empty note as a string', () => {
    assert.deepEqual(compactBody('w1:t1', 'w1:p1', 'keep hello.txt'), { tab: 'w1:t1', pane: 'w1:p1', note: 'keep hello.txt' });
    assert.deepEqual(compactBody('w1:t1', 'w1:p1', ''), { tab: 'w1:t1', pane: 'w1:p1', note: '' });
});

test('Reply posts to the /api/v1 need reply route with tab and need escaped', () => {
    assert.equal(replyRoute('w1:t1', 'fct_1'), '/api/v1/tabs/w1%3At1/needs/fct_1/_/reply/');
    assert.equal(replyRoute('w1:t1', 'fct/1'), '/api/v1/tabs/w1%3At1/needs/fct%2F1/_/reply/');
});

test('a refusal from the daemon becomes the short reason the overlay shows', () => {
    assert.equal(typingReason({ ok: true, status: 202, text: '{}' }), null);
    assert.equal(typingReason(answer(409, 'typing-busy')), REASON.busy);
    assert.equal(typingReason(answer(409, 'blocked')), REASON.blocked);
    assert.equal(typingReason(answer(409, 'not-open')), REASON.closed);
    assert.equal(typingReason(answer(404, 'unknown-need')), REASON.unknownNeed);
    assert.equal(typingReason(answer(404, 'unknown-pane')), REASON.unknownPane);
    assert.equal(typingReason(answer(400, 'note-too-long')), REASON.noteTooLong);
    assert.equal(typingReason(answer(400, 'reply-too-long')), REASON.replyTooLong);
    assert.equal(typingReason(answer(400, 'empty-reply')), REASON.emptyReply);
    assert.equal(typingReason(answer(409, 'unsupported')), REASON.unsupported);
    assert.equal(typingReason(answer(409, 'not-a-lane')), REASON.notALane);
    assert.equal(typingReason(null), REASON.down);
});

test('every reason a refusal can carry has a message in both languages', () => {
    const reasons = [REASON.busy, REASON.blocked, REASON.unknownPane, REASON.noteTooLong, REASON.replyTooLong, REASON.emptyReply, REASON.unsupported, REASON.notALane];
    for (const language of ['en', 'es'] as const) {
        const errors = MESSAGES[language]?.['doneErrors'];
        assert.ok(typeof errors === 'object' && errors !== null);
        const known = Object.keys(errors);
        assert.deepEqual(reasons.filter((reason) => !known.includes(reason)), []);
    }
});

test('the c key opens the compact popover', () => {
    assert.equal(keyAction(press('c'), false)?.action, 'compact');
    assert.equal(keyAction(press('c'), true), null);
});
