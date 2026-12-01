import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textOf } from '@stateforge-labs/session-ledger';
import { run } from '#src/adapters/os/process/control.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import { answerThread, askThread, onMainThread } from '#test/support/threads.ts';

async function tried(): Promise<string> {
    try {
        const outcome = await run(fsPathOf('/bin/true'), [], { input: textOf(''), timeoutMs: uncheckedMilliseconds(5_000), cwd: fsPathOf('/'), env: {} });
        return `ran ${outcome.ending} ${outcome.stderr}`;
    } catch (error) {
        return `refused ${error instanceof Error ? error.message : String(error)}`;
    }
}

if (onMainThread()) {
    test('a test thread that starts a process is refused, because the process guard reaches threads too', async () => {
        assert.match(String(await askThread(new URL(import.meta.url))), /no-processes: .*called (Bun|child_process)\./);
    });
} else {
    answerThread(await tried());
}
