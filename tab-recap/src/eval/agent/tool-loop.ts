import { countOf, isUnknown, textOf, usdOf, type Count, type Text, type Usd } from '@stateforge-labs/session-ledger';
import type { HarnessRun } from '#src/ports/harness.ts';
import { parseLine, type Row } from '#src/adapters/transcripts/jsonl.ts';
import { saying } from '#src/recap/domain/saying.ts';
import type { AgentTools } from '#src/recap/application/agent-tools.ts';
import type { AgentToolDefinition, AgentToolName } from '#src/wire/agent/contract.ts';
import { EVAL_CLAIM } from './tool-desk.ts';

export const TOOL_CALL_LIMIT: Count = countOf(4);

export const READ_TOOLS: readonly AgentToolName[] = ['recap_open', 'recap_search'];

export interface ToolTurn {
    readonly request: Text;
    readonly result: Text;
}

export interface CallReply {
    readonly kind: 'call';
    readonly tool: Text;
    readonly args: Row;
}

export interface AnswerReply {
    readonly kind: 'answer';
    readonly text: Text;
}

export type Reply = CallReply | AnswerReply;

export interface Looped {
    readonly text: Text | null;
    readonly turns: readonly ToolTurn[];
    readonly costUsd: Usd;
    readonly unknown: Text | null;
}

export type Asker = (document: Text) => Promise<HarnessRun>;

const CALL = /^CALL\s+([a-z_]+)\s*(.*)$/su;
const ANSWER = /^ANSWER:\s*/u;

export function readReply(reply: Text): Reply {
    const trimmed = reply.trim();
    const call = CALL.exec(trimmed.split('\n')[0] ?? '');
    if (call !== null) return { kind: 'call', tool: textOf(call[1] ?? ''), args: parseLine(textOf(call[2] ?? '')) ?? {} };
    return { kind: 'answer', text: textOf(trimmed.replace(ANSWER, '')) };
}

export async function listedTools(desk: AgentTools): Promise<readonly AgentToolDefinition[]> {
    const listed = await desk.handle({ kind: 'list', caller: EVAL_CLAIM });
    return listed.kind === 'tools' ? listed.tools.filter((tool) => READ_TOOLS.some((name) => name === tool.name)) : [];
}

export function protocolOf(tools: readonly AgentToolDefinition[], limit: Count): Text {
    return textOf([
        'You can look up the saved notes of this session with tools.',
        `To use a tool, answer with ONE line and nothing else: CALL <tool> <JSON arguments>. You get the result in the next message. You can make at most ${limit} calls.`,
        'When you are ready, answer with: ANSWER: <your answer>.',
        '',
        'Tools:',
        ...tools.map((tool) => `- ${tool.name}: ${tool.description} Arguments: ${JSON.stringify(tool.inputSchema)}`),
    ].join('\n'));
}

function documentOf(first: Text, turns: readonly ToolTurn[], limit: Count): Text {
    const calls = turns.map((turn, at) => `<tool_call n="${at + 1}">${turn.request}</tool_call>\n<tool_result n="${at + 1}">\n${turn.result}\n</tool_result>`);
    const last = turns.length >= limit ? [`You made ${limit} calls. Make no more. Answer now with: ANSWER: <your answer>.`] : [];
    return textOf([first, ...calls, ...last].join('\n\n'));
}

async function turnOf(desk: AgentTools, reply: CallReply): Promise<ToolTurn> {
    const done = await desk.handle({ kind: 'call', caller: EVAL_CLAIM, tool: reply.tool, args: reply.args });
    return { request: textOf(`CALL ${reply.tool} ${JSON.stringify(reply.args)}`), result: done.kind === 'result' ? textOf(done.text) : textOf('') };
}

export async function loopOver(ask: Asker, desk: AgentTools, first: Text, limit: Count): Promise<Looped> {
    const turns: ToolTurn[] = [];
    let costUsd = usdOf(0);
    for (;;) {
        const ran = await ask(documentOf(first, turns, limit));
        if (isUnknown(ran)) return { text: null, turns, costUsd, unknown: saying(ran.why) };
        costUsd = usdOf(costUsd + ran.costUsd);
        const reply = readReply(ran.text);
        if (reply.kind === 'answer') return { text: reply.text, turns, costUsd, unknown: null };
        if (turns.length >= limit) return { text: null, turns, costUsd, unknown: textOf('the subject asked for a call beyond the limit') };
        turns.push(await turnOf(desk, reply));
    }
}
