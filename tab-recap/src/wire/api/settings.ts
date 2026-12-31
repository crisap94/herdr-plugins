import type { AppliesOn } from './types.ts';

export const RESTART_ENVS: readonly string[] = [
    'TAB_RECAP_HOOKS',
    'TAB_RECAP_AGENT_TOOLS',
    'TAB_RECAP_SELF_ROLL',
    'TAB_RECAP_VIEW_SERVER',
    'TAB_RECAP_TIMING_EVENTS',
    'TAB_RECAP_SESSION_SCOPES',
    'TAB_RECAP_SESSION_SHARE',
    'TAB_RECAP_MIN_TAB_COLS',
    'TAB_RECAP_CLOSE_GRACE_MS',
    'TAB_RECAP_AGENTS',
    'TAB_RECAP_SCREEN_AGENTS',
    'TAB_RECAP_TABS',
    'TAB_RECAP_REMOTE_GUI_DIR',
    'TAB_RECAP_CLOSED_LANE_DAYS',
    'TAB_RECAP_ENGINE',
    'TAB_RECAP_ENGINE_URL',
];

export function appliesOnOf(env: string): AppliesOn {
    return RESTART_ENVS.includes(env) ? 'restart' : 'now';
}
