import type { WordRoute } from '../types.ts';
import { LIFECYCLE_DESKTOP, LIFECYCLE_TERMINAL } from './lifecycle.ts';
import { LOCAL_TERMINAL } from './local.ts';
import { TABS_DESKTOP, TABS_TERMINAL } from './tabs.ts';
import { WORK_DESKTOP, WORK_TERMINAL } from './work.ts';

export type TerminalWord = 'show' | 'compact' | 'handoff' | 'configure' | 'start' | 'startup' | 'ensure' | 'stop' | 'toggle' | 'status' | 'column' | 'columns' | 'refresh' | 'backend' | 'rollback' | 'eval' | 'autocompact' | 'hooks' | 'pane' | 'mcp' | 'import-sessions';
export type DesktopWord = 'ensure' | 'start' | 'stop' | 'status' | 'refresh' | 'doc' | 'settings';

export const TERMINAL_WORDS = {
    ...TABS_TERMINAL,
    ...LIFECYCLE_TERMINAL,
    ...WORK_TERMINAL,
    ...LOCAL_TERMINAL,
} satisfies Readonly<Record<TerminalWord, WordRoute>>;

export const DESKTOP_WORDS = {
    ...TABS_DESKTOP,
    ...LIFECYCLE_DESKTOP,
    ...WORK_DESKTOP,
} satisfies Readonly<Record<DesktopWord, WordRoute>>;
