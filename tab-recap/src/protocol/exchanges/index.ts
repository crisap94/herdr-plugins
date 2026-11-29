import type { Exchange } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { compact } from './compact.ts';
import { handoff } from './handoff.ts';

export const EXCHANGES = [compact, handoff] as const satisfies readonly Exchange[];
