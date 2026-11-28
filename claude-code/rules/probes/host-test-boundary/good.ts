import { goldenWriter } from '@stateforge-labs/session-ledger/testkit';
import { composeEngine } from '../../../src/compose.ts';

export const probe = [goldenWriter, composeEngine];
