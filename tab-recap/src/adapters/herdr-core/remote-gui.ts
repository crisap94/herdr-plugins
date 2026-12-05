import { causeOf, err, must, ok, parseCount, parseText, textOf, unknown, type Count, type NonEmptyText, type ParseFailure, type Result, type Text } from '@stateforge-labs/session-ledger';
import { isFields } from '#src/recap/domain/fields.ts';
import type { RemoteFile, RemoteGui } from '#src/ports/remote-gui.ts';
import { duration, parseHcParams, parseNonEmptyText as parseCoreText, unknownOfCore } from './sdk-core.ts';
import type { CoreLink, Duration, HcParams, NonEmptyText as CoreText } from './sdk-core.ts';

export type RemoteWire = Pick<CoreLink, 'call'>;

export interface RemoteFilePage {
    readonly first: Count;
    readonly last: Count;
    readonly lines: Count;
    readonly text: Text;
}

const FILE_READ_METHOD: CoreText = must(parseCoreText('file.read'));
const READ_TIMEOUT: Duration = duration(10_000);
const MOST_PAGES = 64;
const ODD_PAGE: Text = must(parseText('file.read answered with no text'));
const TOO_LONG: Text = must(parseText('file.read has more pages than the reader follows'));

export function parseRemoteFilePage(input: unknown): Result<RemoteFilePage, ParseFailure> {
    if (!isFields(input)) {
        return err({ kind: 'not-a-row' });
    }
    const first = parseCount(input['first']);
    const last = parseCount(input['last']);
    const lines = parseCount(input['lines']);
    const text = parseText(input['text']);
    if (first.kind === 'err') { return first; }
    if (last.kind === 'err') { return last; }
    if (lines.kind === 'err') { return lines; }
    if (text.kind === 'err') { return text; }
    return ok({ first: first.value, last: last.value, lines: lines.value, text: text.value });
}

const paramsOf = (machine: NonEmptyText, path: NonEmptyText, cursor: Count | null): HcParams => must(parseHcParams(cursor === null ? { on: machine, path } : { on: machine, path, ['offset']: cursor }));

export class HcCoreRemoteGui implements RemoteGui {
    private readonly wire: RemoteWire;
    private readonly timeout: Duration;

    constructor(wire: RemoteWire, timeout: Duration = READ_TIMEOUT) {
        this.wire = wire;
        this.timeout = timeout;
    }

    async read(machine: NonEmptyText, path: NonEmptyText): Promise<RemoteFile> {
        const pieces: Text[] = [];
        let cursor: Count | null = null;
        for (let pages = 0; pages < MOST_PAGES; pages += 1) {
            const answer = await this.wire.call(FILE_READ_METHOD, paramsOf(machine, path, cursor), this.timeout);
            if (answer.kind === 'unknown') {
                return unknownOfCore(answer);
            }
            const page = parseRemoteFilePage(answer.value);
            if (page.kind === 'err') {
                return unknown({ why: 'unreadable', detail: causeOf(ODD_PAGE) });
            }
            pieces.push(page.value.text);
            if (page.value.last >= page.value.lines) {
                return { kind: 'file', text: textOf(pieces.join('\n')) };
            }
            cursor = must(parseCount(page.value.last + 1));
        }
        return unknown({ why: 'unreadable', detail: causeOf(TOO_LONG) });
    }
}
