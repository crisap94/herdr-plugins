import { test } from 'node:test';
import assert from 'node:assert/strict';
import { curateSettingOf, reviewSettingOf, type JobSetting } from '#src/recap/domain/job.ts';
import { typedReader, type RawReader } from '#test/fakes/settings-readers.ts';

const reviewOf = (reader: RawReader): JobSetting => {
    const get = typedReader(reader);
    return reviewSettingOf(get, curateSettingOf(get));
};

const curated: RawReader = (key) => ({ TAB_RECAP_CURATE_BY: 'codex', TAB_RECAP_CURATE_MODEL: 'gpt-6-luna', TAB_RECAP_CURATE_EFFORT: 'high' })[key];

const mixed: RawReader = (key) => ({ TAB_RECAP_CURATE_BY: 'codex', TAB_RECAP_CURATE_MODEL: 'gpt-6-luna', TAB_RECAP_CURATE_EFFORT: 'high', TAB_RECAP_REVIEW_EFFORT: 'low' })[key];

const own: RawReader = (key) => ({ TAB_RECAP_CURATE_BY: 'codex', TAB_RECAP_REVIEW_BY: ' Claude ', TAB_RECAP_REVIEW_MODEL: 'haiku' })[key];

test('the proposal review defaults to the curator\'s harness, model and effort', () => {
    assert.deepEqual(reviewOf(curated), { by: 'codex', model: 'gpt-6-luna', effort: 'high' });
    assert.deepEqual(reviewOf(() => undefined), { by: 'recap', model: '', effort: 'medium' });
});

test('TAB_RECAP_REVIEW_BY, _MODEL and _EFFORT each override only their own part of the curator\'s', () => {
    assert.deepEqual(reviewOf(mixed), { by: 'codex', model: 'gpt-6-luna', effort: 'low' });
    assert.deepEqual(reviewOf(own), { by: 'claude', model: 'haiku', effort: 'medium' });
    assert.equal(reviewOf((key) => (key === 'TAB_RECAP_REVIEW_BY' ? 'off' : undefined)).by, 'off');
});
