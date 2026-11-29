import { createEngine, SECTIONS } from '@stateforge-labs/session-ledger';
import type { Engine, ScopeId } from '@stateforge-labs/session-ledger';
import { SWEEP_EVERY } from '@stateforge-labs/session-ledger/compaction-timing';
import { backupsOf } from '@stateforge-labs/session-ledger-sqlite';
import type { Opened, Role } from '@stateforge-labs/session-ledger-sqlite';
import type { Handle } from '@stateforge-labs/session-ledger-sqlite/driver';
import { screen } from '@stateforge-labs/recap-view';
import type { Cursor, Frame, Height, Screen } from '@stateforge-labs/recap-view';

export type Holding = {
    readonly engine: Engine;
    readonly scope: ScopeId;
    readonly role: Role;
    readonly opened: Opened;
    readonly handle: Handle;
};

export const build = createEngine;
export const sections = SECTIONS;
export const every = SWEEP_EVERY;
export const backups = (path: string): readonly string[] => backupsOf(path);
export const draw = (frame: Frame, height: Height, cursor: Cursor): Screen => screen(frame, height, cursor);
