import { instant, must, parseText } from '@stateforge-labs/session-ledger';
import { rollBack, type Liveness } from '#src/adapters/db/merge/rollback.ts';
import { stateDirectory } from '#src/daemon/config.ts';
import type { Messages } from '#src/i18n/index.ts';
import { processAlive } from '../stop-marker.ts';

const OK = 0;
const FAILED = 1;

const liveness = (pid: number): Liveness => (processAlive(pid) ? 'alive' : 'gone');

export function rollbackCommand(t: Messages['rollback']): number {
    const outcome = rollBack(stateDirectory(), liveness, instant(Date.now()));
    if (outcome.kind === 'running') {
        console.error(`tab-recap: 1 — ${t.stopFirst}`);
        return FAILED;
    }
    if (outcome.kind === 'nothing') {
        console.error(`tab-recap: 1 — ${t.nothing}`);
        return FAILED;
    }
    if (outcome.kind === 'failed') {
        console.error(`tab-recap: 1 — ${outcome.why}`);
        return FAILED;
    }
    for (const restored of outcome.restored) {
        console.log(`tab-recap: ${t.done(must(parseText(restored.store)), restored.version, must(parseText(new Date(restored.takenAt).toISOString())), must(parseText(restored.setAside)))}`);
    }
    console.log(`tab-recap: ${t.reinstall}`);
    return OK;
}
