import type { Count, Text } from '@stateforge-labs/session-ledger';

export interface ServedSkill {
    readonly name: Text;
    readonly uri: Text;
    readonly description: Text;
    readonly text: Text;
    readonly digest: Text;
    readonly size: Count;
}

export interface AgentSkills {
    served(): readonly ServedSkill[];
}
