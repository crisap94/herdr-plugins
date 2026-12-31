import type { AnyFactStore } from '#src/ports/ledger.ts';
import type { Text } from '#src/recap/domain/text.ts';
import type { Instant } from '#src/recap/domain/time.ts';
import { brand } from '#src/recap/domain/brand.ts';
import { instant } from '#src/recap/domain/time.ts';
import type { Entry } from '#src/ports/transcripts.ts';
import { LEDGER_GATES } from '#src/recap/domain/gates/ledger-gates.ts';
import type { TaskShape } from '#src/recap/domain/grouping.ts';
import type { Ground } from './extract-job.ts';
import { anchorSource } from './anchor-source.ts';
import type { Built } from './recap-input.ts';
import { scopeIdOf } from '#src/recap/domain/followed-session-shape.ts';

const REPEAT_WINDOW_MS = 24 * 3_600_000;

export interface GroundWorld {
    readonly scope: Text;
    readonly tasks: readonly TaskShape[];
    readonly built: Built;
    readonly entries: readonly Entry[];
    readonly ledger: Pick<AnyFactStore, 'openOf' | 'recentlyClosed'>;
    readonly now: Instant;
    readonly language: Text;
}

export async function groundOf(world: GroundWorld): Promise<Ground> {
    const { scope, tasks, built, now } = world;
    const source = anchorSource(built.input);
    const agents = built.input.agents.flatMap((agent) => [agent.id, agent.label, agent.kind]).filter((name) => name !== '').map((name) => brand<string, 'Text'>(name.toLowerCase()));
    const grounds = await Promise.all(tasks.map(async (task) => {
        const [open, closedLately] = await Promise.all([
            world.ledger.openOf({ scope: scopeIdOf(scope), key: task.id }),
            world.ledger.recentlyClosed({ scope: scopeIdOf(scope), key: task.id }, instant(now - REPEAT_WINDOW_MS)),
        ]);
        return {
            key: brand<string, 'Text'>(task.id), scope, shown: built.numbering.shown.get(brand<string, 'Text'>(task.id)) ?? new Map(),
            open, closedLately, source, language: world.language, agents,
        };
    }));
    return {
        gates: LEDGER_GATES, now, facts: new Map(built.input.ledgers.flatMap((ledger) => ledger.facts.map((fact) => [brand<string, 'Text'>(fact.id), fact] as const))),
        resolving: {
            tasks: tasks.map((task) => brand<string, 'Text'>(task.id)), agents: built.input.agents, taskOf: built.numbering.taskOf,
            turns: world.entries.flatMap((entry) => (entry.at === undefined ? [] : [entry.at])), clock: { now, zone: brand<string, 'Text'>(built.input.scope.zone) },
        },
        grounds,
    };
}
