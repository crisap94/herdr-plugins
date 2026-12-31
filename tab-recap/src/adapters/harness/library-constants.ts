import { environmentName, must, parseText, type EnvironmentName, type Text } from '@stateforge-labs/session-ledger';

export const LIBRARY_IDS = { claude: 'claude', codex: 'codex', opencode: 'opencode' } as const;

export type LibraryKey = (typeof LIBRARY_IDS)[keyof typeof LIBRARY_IDS];

export const TOOL_ROUTE_DENIED = ['opencode'] as const;

export const ackEnvFor = (id: LibraryKey): EnvironmentName =>
    environmentName(must(parseText(`TAB_RECAP_${id.toUpperCase()}_POLICY_ACK`)));

export const ackMessageFor = (id: LibraryKey): Text =>
    must(parseText(`${id} is not acknowledged: set ${ackEnvFor(id)}=on to let the recap run on the ${id} login, or choose another backend`));

export const LIBRARY_HARNESS = {
    loginStore: 'login-store',
    harnessDefaultEffort: 'harness-default',
    failedCode: 1,
    detailLimit: 300,
    ackKey: ackEnvFor('claude'),
    ackMessage: ackMessageFor('claude'),
    timeoutKind: 'timeout',
    exitKind: 'exit',
} as const;
