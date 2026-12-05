import { textOf, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalRow } from '#src/ports/proposal-rows.ts';
import { prefixOf, resolveHex, shortHexes, shortIdText } from '#src/recap/domain/short-id.ts';

const MARK = 'p';

export function proposalShortOf(rows: readonly ProposalRow[], row: ProposalRow): Text {
    const shorts = shortHexes(rows.map((each) => each.id));
    return shortIdText(textOf(`${MARK}${shorts.get(row.id) ?? row.id}`));
}

export function proposalByShort(rows: readonly ProposalRow[], typed: Text): ProposalRow | null {
    const prefix = prefixOf(typed);
    if (!prefix.startsWith(MARK)) {
        return null;
    }
    const hex = resolveHex(rows.map((each) => each.id), textOf(prefix.slice(MARK.length)));
    return hex === null ? null : (rows.find((each) => each.id === hex) ?? null);
}
