import type { Text } from '@stateforge-labs/session-ledger';

export type ExtraLanguage = 'French' | 'German' | 'Portuguese' | 'Italian' | 'Japanese' | 'Chinese' | 'Korean' | 'Russian' | 'Dutch';

export interface OptionWords {
    readonly harnessDefault: (harness: Text) => Text;
    readonly noModelList: Text;
    readonly targetFocused: Text;
    readonly targetAll: Text;
    readonly languages: Readonly<Record<ExtraLanguage, Text>>;
    readonly other: Text;
    readonly custom: (value: Text) => Text;
    readonly pickKeys: Text;
}
