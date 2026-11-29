import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTIONS_ENABLED, REASON } from 'herdr-desktop-mods/tab-recap/contract';
import { compactRoute, replyRoute, typingReason } from '../mods/tab-recap/typing.js';
import { MESSAGES } from 'herdr-desktop-mods/tab-recap/catalog';
import { keyAction } from 'herdr-desktop-mods/tab-recap/keys';
import type { KeyPress } from '../types/tab-recap-keys.d.ts';

const modifiers = { shift: false, control: false, alt: false, platform: false, function: false };
const press = (key: string): KeyPress => ({ key, keystroke: key, modifiers });
const answer = (status: number, error: string): { readonly ok: boolean; readonly status: number; readonly text: string } => ({ ok: status < 400, status, text: JSON.stringify({ error }) });

test('Compact and Reply are switched on', () => {
    assert.deepEqual(ACTIONS_ENABLED, { compact: true, reply: true });
});

test('Compact posts the lane and its note to the daemon route, and no note at all when it is empty', () => {
    assert.equal(compactRoute('w1:t1', 'w1:p1', 'keep hello.txt'), '/v1/tabs/w1%3At1/compact?pane=w1%3Ap1&note=keep%20hello.txt');
    assert.equal(compactRoute('w1:t1', 'w1:p1', ''), '/v1/tabs/w1%3At1/compact?pane=w1%3Ap1');
});

test('Reply posts the lane and the text to the need route, with the text escaped', () => {
    assert.equal(replyRoute('w1:t1', 'w1:p1', 'fct_1', 'Use Postgres: (prod_db) & more'), '/v1/tabs/w1%3At1/needs/fct_1/reply?pane=w1%3Ap1&text=Use%20Postgres%3A%20(prod_db)%20%26%20more');
    assert.equal(replyRoute('w1:t1', 'w1:p1', 'fct_1', ''), '/v1/tabs/w1%3At1/needs/fct_1/reply?pane=w1%3Ap1&text=');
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
    assert.equal(typingReason(null), REASON.down);
});

test('every reason a refusal can carry has a message in both languages', () => {
    const reasons = [REASON.busy, REASON.blocked, REASON.unknownPane, REASON.noteTooLong, REASON.replyTooLong, REASON.emptyReply];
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
