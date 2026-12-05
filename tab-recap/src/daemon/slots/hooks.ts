import type { Mode, Running, SlotContext, SlotModule } from '../slots.ts';

export const defaultOn: Mode = 'on';

async function startWithAgentTools(context: SlotContext): Promise<Running> {
    const { startHooks } = await import('#src/adapters/hooks/start.ts');
    if (context.setting('TAB_RECAP_AGENT_TOOLS') !== 'on') {
        return startHooks(context);
    }
    const { agentRouteOf, refreshAgentRelay } = await import('#src/adapters/agent/wiring.ts');
    refreshAgentRelay(context);
    const proposals = context.proposals ?? null;
    return startHooks(context, proposals === null ? null : agentRouteOf(context, proposals));
}

export const slot: SlotModule = { start: startWithAgentTools };
