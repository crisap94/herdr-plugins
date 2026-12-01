import { mkdirSync } from 'node:fs';
import { basename } from 'node:path';
import type { BackendHarness, HarnessAsk, HarnessRun } from '#src/ports/harness.ts';
import { unknown, exitCodeOf } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { uncheckedBackendText } from '#src/recap/domain/ids.ts';
import { causeOf } from '@stateforge-labs/session-ledger';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { parseText, type Text, textOf } from '@stateforge-labs/session-ledger';
import { duration, type Milliseconds } from '@stateforge-labs/session-ledger';
import { parseUsd } from '@stateforge-labs/session-ledger';
import { run, scrubbedEnv, type ProcessRunner } from '../os/process/control.ts';

const CUSTOM_ID = uncheckedBackendText('custom');
const FREE = must(parseUsd(0));

let runner: ProcessRunner = run;

export function swapCustomRunner(next: ProcessRunner): () => void {
    const before = runner;
    runner = next;
    return () => { runner = before; };
}

export function splitArgv(line: Text): Text[] {
    const argv: Text[] = [];
    let word = '';
    let quote: '"' | "'" | null = null;
    let started = false;
    for (const char of line) {
        if (quote !== null) {
            if (char === quote) { quote = null; } else { word += char; }
        } else if (char === '"' || char === "'") {
            quote = char;
            started = true;
        } else if (/\s/.test(char)) {
            if (started) { argv.push(must(parseText(word))); }
            word = '';
            started = false;
        } else {
            word += char;
            started = true;
        }
    }
    return started ? [...argv, must(parseText(word))] : argv;
}

export class CustomHarnessPort implements BackendHarness {
    readonly id = CUSTOM_ID;
    readonly limit = null;
    private readonly argv: readonly Text[];
    private readonly workDir: FsPath;
    private readonly timeoutMs: Milliseconds;

    constructor(command: Text, workDir: FsPath, timeoutMs: Milliseconds) {
        this.argv = splitArgv(command);
        this.workDir = workDir;
        this.timeoutMs = timeoutMs;
    }

    label(): Text {
        return must(parseText(`custom/${basename(this.argv[0] ?? '?')}`));
    }

    async run(call: HarnessAsk): Promise<HarnessRun> {
        const [program, ...args] = this.argv;
        if (program === undefined) {
            return unknown({ why: 'not-found', what: textOf('TAB_RECAP_CUSTOM_CMD (it is empty)') });
        }
        mkdirSync(this.workDir, { recursive: true });
        const input = textOf(`${call.input}\n\n${call.instructions}`);
        const ran = await runner(fsPathOf(program), args, { input, timeoutMs: this.timeoutMs, cwd: this.workDir, env: scrubbedEnv() });
        if (ran.ending === 'timed-out') {
            return unknown({ why: 'timeout', after: duration(this.timeoutMs) });
        }
        if (ran.code !== 0 || ran.stdout.trim() === '') {
            return unknown({ why: 'failed', code: exitCodeOf(ran.code), detail: causeOf(must(parseText((ran.stderr || ran.stdout).trim().slice(0, 300)))) });
        }
        return { kind: 'ran', text: must(parseText(ran.stdout)), costUsd: FREE };
    }
}
