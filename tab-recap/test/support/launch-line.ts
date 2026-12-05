import { textOf } from '@stateforge-labs/session-ledger';
import type { LaunchLine } from '#src/host/install.mjs';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';

export const lineOf = (command: string, args: readonly string[]): LaunchLine => ({ command: fsPathOf(command), args: args.map((word) => textOf(word)) });
