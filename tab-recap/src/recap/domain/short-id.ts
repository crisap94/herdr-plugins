import { countOf, textOf, type Count, type FactId, type Text } from '@stateforge-labs/session-ledger';

export const SHORT_ID_MARK = textOf('#');

interface IdBody {
    readonly id: FactId;
    readonly body: Text;
}

type Ordering = -1 | 0 | 1;

const bodyOf = (id: FactId): Text => {
    const raw = String(id).toLowerCase();
    return textOf(raw.slice(raw.indexOf('_') + 1));
};

const commonStart = (left: Text, right: Text): Count => {
    let at = 0;
    while (at < left.length && at < right.length && left[at] === right[at]) {
        at += 1;
    }
    return countOf(at);
};

const byBody = (a: IdBody, b: IdBody): Ordering => {
    if (a.body === b.body) {
        return 0;
    }
    return a.body < b.body ? -1 : 1;
};

export function shortIdsOf(ids: readonly FactId[], least: Count): ReadonlyMap<FactId, Text> {
    const sorted = [...new Set(ids)].map((id): IdBody => ({ id, body: bodyOf(id) })).toSorted(byBody);
    return new Map(
        sorted.map(({ id, body }, at): readonly [FactId, Text] => {
            const before = at === 0 ? 0 : commonStart(body, sorted[at - 1]?.body ?? textOf(''));
            const after = commonStart(body, sorted[at + 1]?.body ?? textOf(''));
            const length = Math.min(body.length, Math.max(least, before + 1, after + 1));
            return [id, textOf(`${SHORT_ID_MARK}${body.slice(0, length)}`)];
        }),
    );
}
