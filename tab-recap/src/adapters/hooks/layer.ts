import type { HookContext, Middleware, NeutralKind, NeutralReply } from '@stateforge-labs/harness-hooks';
import type { HookAnswer, HookCall, HookHarness, HookKind, HookReceiver } from '#src/wire/hooks/contract.ts';

const HARNESS_MAP: Readonly<Record<HookHarness, HookHarness>> = {
    claude: 'claude',
    codex: 'codex',
    opencode: 'opencode',
    antigravity: 'antigravity',
};

const HARNESSES: readonly HookHarness[] = Object.values(HARNESS_MAP);

const KINDS: readonly HookKind[] = ['stop', 'session-start', 'pre-compact', 'prompt-submit'];

const kindOf = (kind: NeutralKind): HookKind => KINDS.find((known) => known === kind) ?? 'other';

function callOf(context: HookContext): HookCall | null {
    const harness = HARNESSES.find((known) => known === context.event.harness) ?? null;
    if (harness === null) {
        return null;
    }
    const source = context.event.source ?? null;
    const rawWorkspaces = context.raw['workspacePaths'];
    const firstWorkspace: unknown = Array.isArray(rawWorkspaces) ? rawWorkspaces[0] : null;
    const cwd = [context.raw['cwd'], context.raw['directory'], firstWorkspace].find((value): value is string => typeof value === 'string') ?? null;
    return {
        harness,
        kind: kindOf(context.event.kind),
        native: context.event.native,
        session: context.event.session,
        source: source === 'fork' ? 'startup' : source,
        cwd,
    };
}

function replyOf(answer: HookAnswer): NeutralReply {
    return answer.kind === 'context' ? { context: answer.text } : {};
}

export function receiverLayer(receiver: HookReceiver): Middleware {
    return async (context): Promise<NeutralReply> => {
        const call = callOf(context);
        return call === null ? {} : replyOf(await receiver.handle(call));
    };
}
