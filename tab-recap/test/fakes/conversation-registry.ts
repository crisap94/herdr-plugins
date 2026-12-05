import { cursorOf, grewOf, sourcePathOf, textOf, unknown, type Entry, type LegacySessionReader as SessionReader, type TranscriptRegistry } from '@stateforge-labs/session-ledger';
import { agentKind } from '#test/support/ids.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';

const unreachable = (): ReturnType<typeof unknown> => unknown({ why: 'not-found', what: textOf('no transcript of that conversation') });

export function conversationRegistry(conversations: Readonly<Record<string, readonly Entry[]>>): TranscriptRegistry {
    const reader: SessionReader = {
        agent: agentKind('claude'),
        locate: (seat) => Promise.resolve(Object.hasOwn(conversations, String(seat.session)) ? { kind: 'located', source: sourcePathOf(String(seat.session)) } : unreachable()),
        read: (source) => Promise.resolve({
            kind: 'chunk', entries: conversations[String(source)] ?? [], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: { cursor: cursorOf(0), tail: null }, grew: grewOf(false),
        }),
        latestPrompt: () => Promise.resolve({ kind: 'prompt', text: null }),
        inFlight: { kind: 'supported', split: { kind: 'foreground-only', why: 'codex-cells' }, read: () => Promise.reject(new Error('not read here')) },
    };
    return registryWith({ claude: reader });
}
