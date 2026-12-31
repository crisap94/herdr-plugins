import type { Mode, Running, SlotContext, SlotModule } from '../slots.ts';

export const defaultOn: Mode = 'on';

export const slot: SlotModule = {
    start: async (context: SlotContext): Promise<Running> => {
        const { startHooks } = await import('#src/adapters/hooks/start.ts');
        return startHooks(context);
    },
};
