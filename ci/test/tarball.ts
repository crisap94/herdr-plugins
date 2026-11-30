import { readFileSync } from 'node:fs';

const BLOCK = 512;

type TarEntry = { readonly name: string; readonly body: Buffer };

function field(header: Buffer, from: number, length: number): string {
    const raw = header.subarray(from, from + length);
    const end = raw.indexOf(0);
    return raw.subarray(0, end === -1 ? length : end).toString('utf8');
}

function paxPath(body: Buffer): string | undefined {
    for (const line of body.toString('utf8').split('\n')) {
        const match = /^\d+ path=(.*)$/u.exec(line);
        if (match !== null) {
            return match[1];
        }
    }
    return undefined;
}

function entryName(header: Buffer, pending: string | undefined): string {
    if (pending !== undefined) {
        return pending;
    }
    const prefix = field(header, 345, 155);
    const own = field(header, 0, 100);
    return prefix === '' ? own : `${prefix}/${own}`;
}

function sizeOf(header: Buffer): number {
    return Number.parseInt(field(header, 124, 12).trim() || '0', 8);
}

function tarEntries(tarball: string): readonly TarEntry[] {
    const data = Buffer.from(Bun.gunzipSync(readFileSync(tarball)));
    const entries: TarEntry[] = [];
    let offset = 0;
    let pending: string | undefined;
    while (offset + BLOCK <= data.length) {
        const header = data.subarray(offset, offset + BLOCK);
        if (header.every((byte) => byte === 0)) {
            break;
        }
        const size = sizeOf(header);
        const kind = String.fromCharCode(header[156] ?? 0);
        const body = data.subarray(offset + BLOCK, offset + BLOCK + size);
        offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
        if (kind === 'x') {
            pending = paxPath(body) ?? pending;
        } else if (kind === 'L') {
            pending = field(body, 0, body.length);
        } else if (kind !== 'g') {
            entries.push({ name: entryName(header, pending), body });
            pending = undefined;
        }
    }
    return entries;
}

export function tarList(tarball: string): readonly string[] {
    return tarEntries(tarball).map((entry) => entry.name);
}

export function tarRead(tarball: string, name: string): string {
    const entry = tarEntries(tarball).find((candidate) => candidate.name === name);
    if (entry === undefined) {
        throw new Error(`${tarball} has no ${name}`);
    }
    return entry.body.toString('utf8');
}
