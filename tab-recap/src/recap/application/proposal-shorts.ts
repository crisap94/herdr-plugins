import { countOf, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalRow } from '#src/ports/proposal-rows.ts';
import { shortProposalsOf, type ShortProposals } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';

const shortsOf = (rows: readonly ProposalRow[]): ShortProposals => shortProposalsOf(rows.map((each) => each.id), countOf(AGENT_LIMITS.shortIdHex));

export const proposalShortOf = (rows: readonly ProposalRow[], row: ProposalRow): Text => shortsOf(rows).of(row.id);

export function proposalByShort(rows: readonly ProposalRow[], typed: Text): ProposalRow | null {
    const id = shortsOf(rows).find(typed);
    return id === null ? null : (rows.find((each) => each.id === id) ?? null);
}
