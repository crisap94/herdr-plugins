import { byteBudgetOf, CLOSED_SHOWN_MS, countOf, instant, restoreTextOf, textOf, type Fact, type Instant, type RestoreFacts, type Text } from '@stateforge-labs/session-ledger';
import type { AgentTools } from '#src/recap/application/agent-tools.ts';
import { restoreIdsOf } from '#src/recap/application/agent-restore-ids.ts';
import { FORBIDDEN_PATTERNS } from '#src/recap/domain/forbidden-words.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import type { ArmId, Cut, RecallItem } from './recall-types.ts';
import { listedTools, protocolOf, TOOL_CALL_LIMIT } from './tool-loop.ts';
import { toolsOver } from './tool-desk.ts';

export const DO_NOT_KNOW = 'I do not know';

const BASE = [
    'You are a coding agent. Your session was compacted, and the operator asks you a question about the earlier work.',
    'Input: <compaction> is the text the compaction kept. <restore>, when it is present, holds the notes tab-recap restored. <question> is the question.',
    `Answer from this input only. If it does not hold the answer, answer exactly: ${DO_NOT_KNOW}. Do not guess. Use at most 60 words.`,
].join('\n');

export interface Restored {
    readonly plain: Text;
    readonly marked: Text;
    readonly tools: AgentTools;
    readonly protocol: Text;
}

export interface ArmSetup {
    readonly instructions: Text;
    readonly first: Text;
    readonly tools: AgentTools | null;
}

function factsAt(facts: readonly Fact[], at: Instant): RestoreFacts {
    const floor = instant(at - CLOSED_SHOWN_MS);
    return {
        at,
        lastRun: { at, cause: 'requested' },
        open: facts.filter((fact) => fact.state === 'open'),
        closed: facts.filter((fact) => fact.state === 'closed' && (fact.closedAt ?? 0) >= floor),
    };
}

export async function restoredOf(facts: readonly Fact[], at: Instant): Promise<Restored> {
    const shown = factsAt(facts, at);
    const budget = byteBudgetOf(countOf(HOOK_LIMITS.contextBytes));
    const tools = toolsOver(facts);
    return {
        plain: restoreTextOf(shown, budget, FORBIDDEN_PATTERNS),
        marked: restoreTextOf(shown, budget, FORBIDDEN_PATTERNS, restoreIdsOf(shown)),
        tools,
        protocol: protocolOf(await listedTools(tools), TOOL_CALL_LIMIT),
    };
}

function documentOf(cut: Cut, item: RecallItem, restore: Text | null): Text {
    const kept = restore === null || restore === '' ? [] : [`<restore>\n${restore}\n</restore>`];
    return textOf([`<compaction>\n${cut.compaction}\n</compaction>`, ...kept, `<question>\n${item.question}\n</question>`].join('\n\n'));
}

export function setupOf(arm: ArmId, cut: Cut, item: RecallItem, restored: Restored): ArmSetup {
    if (arm === 'A') return { instructions: textOf(BASE), first: documentOf(cut, item, null), tools: null };
    if (arm === 'B') return { instructions: textOf(BASE), first: documentOf(cut, item, restored.plain), tools: null };
    return { instructions: textOf(`${BASE}\n\n${restored.protocol}`), first: documentOf(cut, item, restored.marked), tools: restored.tools };
}
