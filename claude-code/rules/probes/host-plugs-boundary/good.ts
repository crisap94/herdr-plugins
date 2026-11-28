import { must } from '@stateforge-labs/session-ledger';
import { RecapWriter } from '../../tab-recap/src/adapters/job/writer.ts';
import { noticing } from '../../tab-recap/src/adapters/harness/confinement-notice.ts';

export const probe = [must, RecapWriter, noticing];
