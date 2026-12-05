import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { must } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/experiment/stats.ts';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';

export interface Places {
    readonly transcripts: FsPath;
    readonly state: FsPath;
    readonly repository: FsPath;
}

export type Forbidden = 'transcripts' | 'state' | 'repository';

export interface AllowedOut {
    readonly kind: 'allowed';
    readonly out: FsPath;
}

export interface RefusedOut {
    readonly kind: 'refused';
    readonly place: Forbidden;
    readonly out: FsPath;
}

export type CheckedOut = AllowedOut | RefusedOut;

const PLACES: readonly Forbidden[] = ['transcripts', 'state', 'repository'];

function realOf(path: FsPath): FsPath {
    const tail: string[] = [];
    let head: string = resolve(path);
    while (!existsSync(head) && dirname(head) !== head) {
        tail.unshift(head.slice(dirname(head).length + 1));
        head = dirname(head);
    }
    return must(parseFsPath(join(existsSync(head) ? realpathSync(head) : head, ...tail)));
}

const within = (child: FsPath, parent: FsPath): Flag => (child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`) ? 'yes' : 'no');

export function checkedOut(out: FsPath, places: Places): CheckedOut {
    const real = realOf(out);
    const hit = PLACES.find((place) => within(real, realOf(places[place])) === 'yes');
    return hit === undefined ? { kind: 'allowed', out: real } : { kind: 'refused', place: hit, out: real };
}

export function repositoryOf(start: FsPath): FsPath | null {
    for (let at: string = resolve(start); ; at = dirname(at)) {
        if (existsSync(join(at, '.git'))) return must(parseFsPath(at));
        if (dirname(at) === at) return null;
    }
}
