import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { countOf, textOf } from '@stateforge-labs/session-ledger';
import { swapCustomRunner } from '#src/adapters/harness/custom.ts';
import type { ProcessOutcome, ProcessRunner } from '#src/adapters/os/process/control.ts';

export const SCRIPTED_PROGRAM = 'scripted-model';
const FIXED_PROGRAM = 'fake-model.sh';
const FIXED_RECAP = 'Fixed recap from the fake model.\n';

const outcome = (code: number, stdout: string, stderr: string, ending: ProcessOutcome['ending'] = 'finished'): ProcessOutcome => ({ code: countOf(code), stdout: textOf(stdout), stderr: textOf(stderr), ending });

function scripted(directory: string, input: string, timeoutMs: number): Promise<ProcessOutcome> {
    const calls = join(directory, 'calls');
    mkdirSync(calls, { recursive: true });
    const number = readdirSync(calls).length + 1;
    writeFileSync(join(calls, `${number}.txt`), input);
    const own = join(directory, 'answers', String(number));
    const answer = readFileSync(existsSync(own) ? own : join(directory, 'answers', 'default'), 'utf8');
    if (answer.startsWith('!fail')) {
        return Promise.resolve(outcome(1, '', 'the scripted model failed\n'));
    }
    if (answer.startsWith('!hang')) {
        return new Promise((resolve) => { setTimeout(() => { resolve(outcome(0, '', '', 'timed-out')); }, timeoutMs); });
    }
    return Promise.resolve(outcome(0, answer, ''));
}

const answered: ProcessRunner = (program, args, options) => {
    const words = args.map(String);
    if (words[0] === SCRIPTED_PROGRAM) {
        return scripted(words.at(-1) ?? '', String(options.input), Number(options.timeoutMs));
    }
    if (basename(String(program)) === FIXED_PROGRAM) {
        return Promise.resolve(outcome(0, FIXED_RECAP, ''));
    }
    return Promise.resolve(outcome(127, '', `${program}: not found\n`));
};

const installed = { count: 0, restore: (): void => undefined };

export function useFakeCommands(): () => void {
    if (installed.count === 0) {
        installed.restore = swapCustomRunner(answered);
    }
    installed.count += 1;
    const state = { done: false };
    return () => {
        if (state.done) {
            return;
        }
        state.done = true;
        installed.count -= 1;
        if (installed.count === 0) {
            installed.restore();
        }
    };
}

export function useCommandOutput(answer: (document: string) => string): () => void {
    return swapCustomRunner((_program, _args, options) => Promise.resolve(outcome(0, answer(String(options.input)), '')));
}

export const useEchoCommand = (): (() => void) => useCommandOutput((document) => document);

export function useFailingCommand(): () => void {
    return swapCustomRunner(() => Promise.resolve(outcome(3, '', 'the command failed\n')));
}
