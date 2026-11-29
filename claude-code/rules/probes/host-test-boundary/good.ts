import { goldenWriter } from '@stateforge-labs/session-ledger/testkit';
import { fakeRuntime } from '@stateforge-labs/harness-adapters/testing';
import { composeEngine } from '../../../src/compose.ts';

export const probe = [goldenWriter, fakeRuntime, composeEngine];
