import type { Mode, Running, SlotContext, SlotModule } from '../slots.ts';

export const defaultOn: Mode = 'on';

async function startWithAgentTools(context: SlotContext): Promise<Running> {
    const { startHooks } = await import('#src/adapters/hooks/start.ts');
    const proposals = context.proposals ?? null;
    if (context.setting('TAB_RECAP_AGENT_TOOLS') !== 'on' || proposals === null) {
        return startHooks(context);
    }
    const { agentRouteOf, refreshAgentRelay } = await import('#src/adapters/agent/wiring.ts');
    refreshAgentRelay(context);
    return startHooks(context, agentRouteOf(context, proposals));
}

export const slot: SlotModule = { start: startWithAgentTools };
