import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { SCRIPTED_PROGRAM, useFakeCommands } from '#test/support/fake-commands.ts';

export interface ScriptedModel {
    readonly command: string;
    readonly directory: string;
    answer(call: number | 'default', text: string): void;
    calls(): readonly string[];
    clean(): void;
}

const callsIn = (directory: string): readonly string[] => {
    try {
        return readdirSync(join(directory, 'calls')).toSorted((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10)).map((name) => readFileSync(join(directory, 'calls', name), 'utf8'));
    } catch {
        return [];
    }
};

export function scriptedModel(): ScriptedModel {
    const fixture = scratch('tab-recap-model-');
    const directory = join(fixture.root, 'model');
    mkdirSync(join(directory, 'answers'), { recursive: true });
    const release = useFakeCommands();
    return {
        command: `${process.execPath} ${SCRIPTED_PROGRAM} ${directory}`,
        directory,
        answer: (call, text) => { writeFileSync(join(directory, 'answers', String(call)), text); },
        calls: () => callsIn(directory),
        clean: () => { release(); rmSync(fixture.root, { recursive: true, force: true }); },
    };
}
