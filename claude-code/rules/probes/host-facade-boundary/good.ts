import { join } from 'node:path';
import { createEngine } from '@stateforge-labs/session-ledger';
import { openStore } from '@stateforge-labs/session-ledger-sqlite';
import { guidanceOf } from '@stateforge-labs/recap-view';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { createRuntime } from '@stateforge-labs/harness-adapters/runtime';
import { unfenced } from '@stateforge-labs/harness-adapters/text';
import { follow } from './sibling.ts';

export const probe = [join, createEngine, openStore, guidanceOf, GitWorkplaces, createRuntime, unfenced, follow];
