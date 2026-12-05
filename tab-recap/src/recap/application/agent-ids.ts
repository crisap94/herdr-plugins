import { countOf, type Fact } from '@stateforge-labs/session-ledger';
import type { CallerFacts } from '#src/ports/agent-tools.ts';
import { shortIdsOf, type ShortIds } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';

export const shortIdsOfFacts = (facts: readonly Fact[]): ShortIds => shortIdsOf(facts.map((fact) => fact.id), countOf(AGENT_LIMITS.shortIdHex));

export const idsOfCaller = (facts: CallerFacts): ShortIds => shortIdsOfFacts([...facts.open, ...facts.closed]);
