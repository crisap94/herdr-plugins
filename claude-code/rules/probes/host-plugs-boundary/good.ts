import { must } from '@stateforge-labs/session-ledger';
import { RecapWriter } from '../../tab-recap/src/adapters/job/writer.ts';
import { effortOf } from '../../tab-recap/src/recap/domain/effort.ts';

export const probe = [must, RecapWriter, effortOf];
