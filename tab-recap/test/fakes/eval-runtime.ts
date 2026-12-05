import { fakeOutput, fakeRuntime as libraryFake, type FakeRuntime } from '@stateforge-labs/harness-adapters/testing';
import { instant, textOf, type Clock, type Text } from '@stateforge-labs/session-ledger';
import type { HarnessRuntime } from '#src/adapters/harness/library.ts';
import type { EvalWorld } from '../../bin/eval-world.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { must } from '@stateforge-labs/session-ledger';
import { fakeRuntime, type PolicedRuntime } from '#test/fakes/harness-runtime.ts';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';

type RunRequest = FakeRuntime['requests'][number];

export type Responder = (request: RunRequest) => string;

export interface Answering extends PolicedRuntime {
    readonly asked: readonly { readonly id: string; readonly request: RunRequest }[];
}

export function answering(responders: Readonly<Record<string, Responder>>, costOf: (request: RunRequest) => number = () => 0): Answering {
    const base = fakeRuntime({ scripts: {} });
    const asked: { readonly id: string; readonly request: RunRequest }[] = [];
    return {
        ...base,
        asked,
        headless: (id, options) => ({
            ...base.headless(id, options),
            run: (request) => {
                asked.push({ id, request });
                return libraryFake({ scripts: { [id]: [fakeOutput({ text: responders[id]?.(request) ?? '', cost: { usd: costOf(request), basis: 'list' } })] } }).headless(id, options).run(request);
            },
        }),
    };
}

export const FIXED_CLOCK: Clock = { now: () => instant(Date.parse('2026-12-05T10:00:00Z')) };

export interface Printed {
    readonly lines: Text[];
    readonly logs: Text[];
}

const path = (raw: string): FsPath => must(parseFsPath(raw));

export function worldOver(runtime: HarnessRuntime, places: { readonly home: string; readonly state: string; readonly repository: string }, printed: Printed): EvalWorld {
    return {
        runtime, clock: FIXED_CLOCK, commit: textOf('0123456789abcdef'), home: path(places.home), state: path(places.state), repository: path(places.repository),
        acknowledgement: 'acknowledged', log: (line) => { printed.logs.push(line); }, print: (line) => { printed.lines.push(line); }, mint: mintFactId,
    };
}
