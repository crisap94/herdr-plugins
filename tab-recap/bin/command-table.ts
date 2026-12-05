import type { SettingGet, SettingName } from '#src/daemon/settings.ts';
type CommandLoader = () => Promise<{ run: (args: readonly string[]) => number | Promise<number> }>;

export const COMMAND_TABLE: Readonly<Record<string, CommandLoader>> = {
    hooks: () => import('./commands/hooks.ts'),
    mcp: () => import('./commands/mcp.ts'),
    pane: () => import('./commands/pane.ts'),
};

export const COMMAND_SLOTS: Readonly<Record<string, { readonly slot: string; readonly key: SettingName }>> = {
    hooks: { slot: 'hooks', key: 'TAB_RECAP_HOOKS' },
    mcp: { slot: 'agent', key: 'TAB_RECAP_AGENT_TOOLS' },
    pane: { slot: 'view', key: 'TAB_RECAP_VIEW_SERVER' },
};

type SlotLoader = () => Promise<unknown>;

export const SLOT_LOADERS: Readonly<Record<string, SlotLoader>> = {
    hooks: () => import('#src/daemon/slots/hooks.ts'),
    view: () => import('#src/daemon/slots/view.ts'),
    roll: () => import('#src/daemon/slots/roll.ts'),
    timing: () => import('#src/daemon/slots/timing.ts'),
    agent: () => import('#src/daemon/slots/agent.ts'),
};

export async function slotDefault(slot: string, loaders: Readonly<Record<string, SlotLoader>> = SLOT_LOADERS): Promise<boolean> {
    const load = Object.hasOwn(loaders, slot) ? loaders[slot] : undefined;
    if (load === undefined) {
        return false;
    }
    try {
        const loaded = await load();
        return typeof loaded === 'object' && loaded !== null && 'defaultOn' in loaded && loaded.defaultOn === 'on';
    } catch {
        return false;
    }
}

export async function listedWords(setting: SettingGet, defaultOf: (slot: string) => Promise<boolean> = slotDefault): Promise<readonly string[]> {
    const listed = await Promise.all(Object.entries(COMMAND_SLOTS).map(async ([word, { slot, key }]) => {
        const value = setting(key);
        return value === 'on' || (value !== 'off' && await defaultOf(slot)) ? [word] : [];
    }));
    return listed.flat();
}

export function slottedCommand(word: string | undefined, args: readonly string[]): (() => Promise<number>) | undefined {
    const load = word === undefined || !Object.hasOwn(COMMAND_TABLE, word) ? undefined : COMMAND_TABLE[word];
    return load === undefined ? undefined : async () => (await load()).run(args);
}
