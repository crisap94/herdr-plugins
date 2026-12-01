import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countOf, textOf } from '@stateforge-labs/session-ledger';
import type { ProcessOutcome, ProcessRunner } from '#src/adapters/os/process/control.ts';

const TASKS: readonly (readonly [string, string])[] = [
    ['You judge a recap', 'score'],
    ['You compare a recap', 'cover'],
    ['You are handed over', 'readback'],
    ['You grade six', 'grade'],
];

const taskOf = (text: string): string => TASKS.find(([marker]) => text.includes(marker))?.[1] ?? 'writer';

const outcome = (code: number, stdout: string): ProcessOutcome => ({ code: countOf(code), stdout: textOf(stdout), stderr: textOf(''), ending: 'finished' });

export const judgeRunner = (): ProcessRunner => (_command, args, options) => {
    const dir = String(args[0]);
    const text = String(options.input).replace(/\n+$/u, '');
    const task = taskOf(text);
    const log = join(dir, 'asked.log');
    appendFileSync(log, `${task}\n`);
    const n = readFileSync(log, 'utf8').split('\n').filter((line) => line === task).length;
    writeFileSync(join(dir, `doc.${task}.${n}`), text);
    const answer = [join(dir, `${task}.${n}`), join(dir, task)].find((file) => existsSync(file));
    return Promise.resolve(answer === undefined ? outcome(1, '') : outcome(0, readFileSync(answer, 'utf8')));
};
