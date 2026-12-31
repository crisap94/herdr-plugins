import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FORBIDDEN } from './support/words.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { ledgerPathOf } from '../src/compose.ts';
import { answerOf, contextJson } from '../src/hook.ts';
import { briefOf, CONTEXT_BUDGET_BYTES, restoreText } from '../src/settings.ts';
import type { HookAnswer, HookDeps } from '../src/hook.ts';
import type { HookSession } from '../src/payload.ts';
import { LOG_FILE } from '../src/runner.ts';
import { fact } from './support/fakes.ts';
import { keptLedger, payloadOf } from './support/ledger.ts';

const MAIN = join(import.meta.dirname, '..', 'src', 'main.ts');
const FAKE_RUNNER = join(import.meta.dirname, 'support', 'fake-runner.ts');
const TOOLING = /\b(ledger|tools?|plugins?|recaps?|tabs?|herdr|session-ledger|claude-code|hooks?)\b/iu;
const SILENT: HookAnswer = { kind: 'silent' };

interface Recorder {
    readonly deps: HookDeps;
    readonly started: HookSession[];
    readonly logged: string[];
}

function recorder(stateDir: string, env: HookDeps['env'] = {}, now = Date.now()): Recorder {
    const started: HookSession[] = [];
    const logged: string[] = [];
    return { started, logged, deps: { env, stateDir, clock: { now: (): Instant => instant(now) }, log: (line) => { logged.push(line); }, startRunner: (hook) => { started.push(hook); } } };
}

function scratch(): string {
    return mkdtempSync(join(tmpdir(), 'claude-code-hook-'));
}

test('Stop and PostCompact start the runner for the hook session and print nothing', async () => {
    const dir = scratch();
    try {
        const seen = recorder(join(dir, 'state'));
        assert.deepEqual(await answerOf('Stop', payloadOf('Stop-01-base'), seen.deps), SILENT);
        assert.deepEqual(await answerOf('PostCompact', payloadOf('PostCompact-02-auto'), seen.deps), SILENT);
        assert.deepEqual(seen.started.map((hook) => hook.session), ['fx-Stop-1', 'fx-PostCompact-2']);
        assert.deepEqual(seen.started[0], { session: 'fx-Stop-1', records: '/home/user/.claude/projects/p/fx-Stop-1.jsonl', cwd: '/tmp/work' });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a Stop whose transcript is not named after its session is not followed, and says so in the log', async () => {
    const seen = recorder('/nonexistent');
    const payload = JSON.stringify({ ...JSON.parse(payloadOf('Stop-01-base')) as object, transcript_path: '/x/projects/p/other.jsonl' });
    assert.deepEqual(await answerOf('Stop', payload, seen.deps), SILENT);
    assert.deepEqual(seen.started, []);
    assert.match(seen.logged.join('\n'), /not named after the session/u);
});

test('SessionStart startup, clear and fork do nothing; compact and resume with no ledger print nothing', async () => {
    const dir = scratch();
    try {
        const seen = recorder(join(dir, 'state'));
        for (const name of ['SessionStart-01-startup', 'SessionStart-03-clear', 'hand-SessionStart-fork', 'hand-SessionStart-compact', 'SessionStart-02-resume']) {
            assert.deepEqual(await answerOf('SessionStart', payloadOf(name), seen.deps), SILENT, name);
        }
        assert.deepEqual(seen.started, []);
        assert.equal(existsSync(join(dir, 'state')), false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('SessionStart after a compaction puts the facts back as additionalContext in the documented JSON shape, worded for the same agent', async () => {
    const { host, open: history } = await keptLedger('fx-SessionStart-compact');
    try {
        const seen = recorder(host.stateDir, {}, host.clock.now);
        const answer = await answerOf('SessionStart', payloadOf('hand-SessionStart-compact'), seen.deps);
        assert.equal(answer.kind, 'print');
        for (const fact of history) {
            assert.ok(answer.kind === 'print' && answer.text.includes(JSON.stringify(fact.text).slice(1, -1)), fact.text);
        }
        const parsed = JSON.parse(answer.kind === 'print' ? answer.text : '{}') as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
        assert.deepEqual(Object.keys(parsed), ['hookSpecificOutput']);
        assert.equal(parsed.hookSpecificOutput.hookEventName, 'SessionStart');
        assert.equal(FORBIDDEN.test(parsed.hookSpecificOutput.additionalContext), false);
        assert.equal(TOOLING.test(parsed.hookSpecificOutput.additionalContext), false);
        assert.match(parsed.hookSpecificOutput.additionalContext, /^These are my notes/u);
        assert.deepEqual(parsed, JSON.parse(contextJson(parsed.hookSpecificOutput.additionalContext)));
        assert.deepEqual(seen.logged, []);
    } finally {
        host.dispose();
    }
});

test('SessionStart compact and resume write nothing to the host log, however many times they run', async () => {
    const { host } = await keptLedger('fx-SessionStart-compact');
    try {
        const seen = recorder(host.stateDir, {}, host.clock.now);
        assert.equal((await answerOf('SessionStart', payloadOf('hand-SessionStart-compact'), seen.deps)).kind, 'print');
        assert.equal((await answerOf('SessionStart', payloadOf('hand-SessionStart-compact'), seen.deps)).kind, 'print');
        assert.equal((await answerOf('SessionStart', payloadOf('SessionStart-02-resume'), seen.deps)).kind, 'silent');
        assert.deepEqual(seen.logged, []);
        assert.equal(existsSync(join(host.stateDir, LOG_FILE)), false);
    } finally {
        host.dispose();
    }
});

test('a hook that reads an older ledger leaves the file at its version and takes no backup', async () => {
    const dir = scratch();
    try {
        const stateDir = join(dir, 'state');
        mkdirSync(stateDir, { recursive: true });
        const path = ledgerPathOf(stateDir);
        const made = new Database(path);
        made.exec('CREATE TABLE older (id INTEGER)');
        made.close();
        const seen = recorder(stateDir, { SESSION_LEDGER_PRECOMPACT: 'on' });
        assert.deepEqual(await answerOf('SessionStart', payloadOf('hand-SessionStart-compact'), seen.deps), SILENT);
        assert.deepEqual(await answerOf('PreCompact', payloadOf('PreCompact-01-manual'), seen.deps), SILENT);
        const after = new Database(path, { readonly: true });
        assert.equal(Number((after.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 0);
        assert.deepEqual(after.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(), [{ name: 'older' }]);
        after.close();
        assert.equal(readdirSync(stateDir).some((name) => name.endsWith('.bak')), false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a session the ledger never followed gets nothing back on resume', async () => {
    const { host } = await keptLedger('fx-another-session');
    try {
        assert.deepEqual(await answerOf('SessionStart', payloadOf('SessionStart-02-resume'), recorder(host.stateDir).deps), SILENT);
    } finally {
        host.dispose();
    }
});

test('the context stays under the hook cap of 10,000 characters: the restore is fitted to a smaller budget', () => {
    const at = instant(Date.UTC(2026, 0, 1));
    const open = Array.from({ length: 60 }, (_, index) => fact(`f${index}`, index % 2 === 0 ? 'done' : 'next', `a long fact number ${index} ${'x'.repeat(400)}`, at - index));
    const facts = { at, lastRun: { at, cause: 'turn-ended' as const }, open, closed: [] };
    const text = restoreText(facts);
    assert.ok(text.length > 0);
    assert.ok(Buffer.byteLength(text) <= CONTEXT_BUDGET_BYTES, `${Buffer.byteLength(text)}`);
    assert.ok(text.length <= 10_000);
});

test('PreCompact does nothing unless SESSION_LEDGER_PRECOMPACT=on; then it prints the template guidance built from the open facts', async () => {
    const { host, open: history } = await keptLedger('fx-PreCompact-1');
    try {
        assert.deepEqual(await answerOf('PreCompact', payloadOf('PreCompact-01-manual'), recorder(host.stateDir).deps), SILENT);
        const on = recorder(host.stateDir, { SESSION_LEDGER_PRECOMPACT: 'on' });
        const answer = await answerOf('PreCompact', payloadOf('PreCompact-01-manual'), on.deps);
        const expected = briefOf(history, {});
        assert.match(expected, /^When you summarize this conversation, keep these, most important first: \(1\) /u);
        assert.deepEqual(answer, { kind: 'print', text: expected });
        assert.equal(expected.includes('\n'), false);
        assert.equal(FORBIDDEN.test(expected), false);
        assert.equal(TOOLING.test(expected), false);
        assert.deepEqual(await answerOf('PreCompact', payloadOf('PreCompact-02-auto'), on.deps), SILENT);
    } finally {
        host.dispose();
    }
});

test('a malformed payload, an unknown event and a payload of another event print nothing and are logged', async () => {
    const seen = recorder('/nonexistent');
    assert.deepEqual(await answerOf('Stop', '{not json', seen.deps), SILENT);
    assert.deepEqual(await answerOf('Stop', JSON.stringify({ hook_event_name: 'Notification' }), seen.deps), SILENT);
    assert.deepEqual(await answerOf('PostCompact', payloadOf('Stop-01-base'), seen.deps), SILENT);
    assert.deepEqual(seen.started, []);
    assert.equal(seen.logged.length, 3);
});

interface Ran {
    readonly code: number | null;
    readonly out: string;
    readonly err: string;
}

const mainWith = (event: string, payload: string, env: Record<string, string>): Ran => {
    const ran = spawnSync(process.execPath, [MAIN, event], { input: payload, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: '/nonexistent', ...env } });
    return { code: ran.status, out: ran.stdout, err: ran.stderr };
};

async function eventually(check: () => boolean): Promise<void> {
    for (let tries = 0; tries < 200 && !check(); tries += 1) {
        await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
}

test('main, piped a Stop payload: exit 0, nothing on stdout, and the runner starts detached with the session', async () => {
    const dir = scratch();
    try {
        const stateDir = join(dir, 'state');
        const ran = mainWith('Stop', payloadOf('Stop-02-base'), { SESSION_LEDGER_STATE_DIR: stateDir, SESSION_LEDGER_RUNNER: FAKE_RUNNER });
        assert.deepEqual(ran, { code: 0, out: '', err: '' });
        const calls = join(stateDir, 'fake-runner.jsonl');
        await eventually(() => existsSync(calls));
        const call = JSON.parse(readFileSync(calls, 'utf8').trim()) as { args: string[]; pid: number; sid: number };
        assert.equal(call.sid, call.pid, 'the runner leads its own session');
        assert.deepEqual(call.args, ['fx-Stop-2', '/home/user/.claude/projects/p/fx-Stop-2.jsonl', '/home/user/.cache/tmp/-home-user-Work/fx-Stop-2/scratchpad/stop3.DWJO']);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('main, piped a SessionStart compact payload over a kept ledger: exit 0 and exactly the context JSON on stdout', async () => {
    const { host } = await keptLedger('fx-SessionStart-compact');
    try {
        const ran = mainWith('SessionStart', payloadOf('hand-SessionStart-compact'), { SESSION_LEDGER_STATE_DIR: host.stateDir });
        assert.equal(ran.code, 0);
        assert.equal(ran.err, '');
        const parsed = JSON.parse(ran.out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
        assert.equal(ran.out, contextJson(parsed.hookSpecificOutput.additionalContext));
        assert.equal(parsed.hookSpecificOutput.hookEventName, 'SessionStart');
        assert.equal(FORBIDDEN.test(parsed.hookSpecificOutput.additionalContext), false);
        assert.equal(TOOLING.test(parsed.hookSpecificOutput.additionalContext), false);
    } finally {
        host.dispose();
    }
});

test('main never fails the hook: an internal error exits 0 silently', () => {
    const dir = scratch();
    try {
        const stateFile = join(dir, 'state');
        writeFileSync(stateFile, 'a file where the state folder should be');
        assert.deepEqual(mainWith('Stop', payloadOf('Stop-01-base'), { SESSION_LEDGER_STATE_DIR: stateFile, SESSION_LEDGER_RUNNER: FAKE_RUNNER }), { code: 0, out: '', err: '' });
        assert.deepEqual(mainWith('Stop', '{', { SESSION_LEDGER_STATE_DIR: join(dir, 'other') }), { code: 0, out: '', err: '' });
        assert.match(readFileSync(join(dir, 'other', LOG_FILE), 'utf8'), /payload refused \(malformed/u);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
