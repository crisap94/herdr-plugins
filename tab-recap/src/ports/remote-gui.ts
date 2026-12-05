import type { NonEmptyText, Text, Unknown } from '@stateforge-labs/session-ledger';

export type RemoteFile = { readonly kind: 'file'; readonly text: Text } | Unknown;

export interface RemoteGui {
    read(machine: NonEmptyText, path: NonEmptyText): Promise<RemoteFile>;
}
