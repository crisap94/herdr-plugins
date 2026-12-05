import { blankRecap, must, parseCount, type Count, parseNonEmptyText, parseText, type Instant, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { messagesFor, type Messages } from '#src/i18n/index.ts';
import type { AgoUnit } from '#src/i18n/messages.ts';
import type { TabLaneRecord } from '#src/ports/tab-views.ts';
import { worstStatus, type GuiIndexRow, type GuiLane, type GuiTab, type GuiTask } from '#src/recap/domain/gui-tab.ts';
import type { Flag, GuiGroup } from '#src/recap/domain/gui-tab-parts.ts';
import { parsePaneId, type SessionKey } from '#src/recap/domain/ids.ts';
import { remoteLaneOf } from '#src/recap/domain/remote-lane.ts';
import { guiIndexRow } from './gui-index-build.ts';
import { guiLaneOf } from './gui-tab-lanes.ts';
import { BLANK_READS } from './gui-tab-reads.ts';

export interface RemoteSide {
    readonly machine: NonEmptyText;
    readonly lanes: readonly TabLaneRecord[];
    readonly doc: GuiTab | null;
    readonly row: GuiIndexRow | null;
    readonly readAt: Instant | null;
    readonly stale: Flag;
}

const SEPARATOR = '/';
const MINUTE_S = 60;
const HOUR_S = 3600;
const DAY_S = 86_400;

const prefixed = (machine: NonEmptyText, id: NonEmptyText): NonEmptyText => must(parseNonEmptyText(`${machine}${SEPARATOR}${id}`));

const panePrefixed = (machine: NonEmptyText, terminal: SessionKey): SessionKey => must(parsePaneId(`${machine}${SEPARATOR}${terminal}`));

const soleSide = (local: GuiTab, sides: readonly RemoteSide[]): RemoteSide | null => {
    const [only] = sides;
    return local.lanes.length === 0 && sides.length === 1 && only !== undefined ? only : null;
};

const textOfMachine = (side: RemoteSide): Text => must(parseText(side.machine));

function laneOf(local: GuiTab, side: RemoteSide, record: TabLaneRecord, now: Instant): GuiLane | null {
    const terminal = remoteLaneOf(record.pane)?.terminal;
    const known = side.doc?.lanes.find((each) => each.pane === terminal);
    const status = parseNonEmptyText(record.status);
    if (known !== undefined) {
        return { ...known, pane: record.pane, machine: textOfMachine(side), status: status.kind === 'ok' ? status.value : known.status };
    }
    const messages = messagesFor(local.locale);
    const drawn = guiLaneOf(record, { reads: BLANK_READS, messages, now, recap: blankRecap(local.tab) });
    return drawn === null ? null : { ...drawn, machine: textOfMachine(side) };
}

const lanesOf = (local: GuiTab, sides: readonly RemoteSide[], now: Instant): readonly GuiLane[] =>
    sides.flatMap((side) => side.lanes.flatMap((record) => laneOf(local, side, record, now) ?? []));

const taskOf = (machine: NonEmptyText, task: GuiTask): GuiTask => ({ ...task, id: prefixed(machine, task.id) });

const groupOf = (machine: NonEmptyText, group: GuiGroup): GuiGroup => ({ task: group.task === null ? null : prefixed(machine, group.task), lanes: group.lanes.map((lane) => panePrefixed(machine, lane)) });

interface Ago {
    readonly amount: Count;
    readonly unit: AgoUnit;
}

const agoOf = (seconds: Count): Ago => {
    if (seconds < MINUTE_S) { return { amount: seconds, unit: 's' }; }
    if (seconds < HOUR_S) { return { amount: must(parseCount(Math.floor(seconds / MINUTE_S))), unit: 'min' }; }
    return seconds < DAY_S ? { amount: must(parseCount(Math.floor(seconds / HOUR_S))), unit: 'h' } : { amount: must(parseCount(Math.floor(seconds / DAY_S))), unit: 'd' };
};

function ageText(messages: Messages, from: Instant, now: Instant): Text {
    const { amount, unit } = agoOf(must(parseCount(Math.max(0, Math.floor((now - from) / 1000)))));
    return messages.ago(amount, unit);
}

function warningsOf(side: RemoteSide, messages: Messages, now: Instant): readonly Text[] {
    if (side.stale === 'no') { return []; }
    return [side.readAt === null ? messages.remote.unread(side.machine) : messages.remote.stale(side.machine, ageText(messages, side.readAt, now))];
}

function newer(first: Instant | null, second: Instant | null): Instant | null {
    if (first === null || second === null) { return first ?? second; }
    return first > second ? first : second;
}

function mixed(local: GuiTab, sides: readonly RemoteSide[]): Pick<GuiTab, 'tasks' | 'groups' | 'cuts' | 'recapAt' | 'writing'> {
    const docs = sides.flatMap((side) => (side.doc === null ? [] : [{ machine: side.machine, doc: side.doc }]));
    return {
        tasks: [...local.tasks, ...docs.flatMap(({ machine, doc }) => doc.tasks.map((task) => taskOf(machine, task)))],
        groups: [...local.groups, ...docs.flatMap(({ machine, doc }) => doc.groups.map((group) => groupOf(machine, group)))],
        cuts: [...local.cuts, ...docs.flatMap(({ machine, doc }) => doc.cuts.map((cut) => ({ ...cut, task: cut.task === null ? null : prefixed(machine, cut.task) })))],
        recapAt: docs.reduce<Instant | null>((best, each) => newer(best, each.doc.recapAt), local.recapAt),
        writing: local.writing === 'writing' || docs.some((each) => each.doc.writing === 'writing') ? 'writing' : 'resting',
    };
}

function whole(local: GuiTab, side: RemoteSide): Pick<GuiTab, 'tasks' | 'groups' | 'cuts' | 'recapAt' | 'writing' | 'name' | 'breaks' | 'session' | 'claudeRecaps' | 'error'> {
    const doc = side.doc;
    if (doc === null) { return { ...local }; }
    return {
        tasks: doc.tasks, groups: doc.groups.map((group) => ({ task: group.task, lanes: group.lanes.map((lane) => panePrefixed(side.machine, lane)) })), cuts: doc.cuts, recapAt: doc.recapAt, writing: doc.writing,
        name: doc.name, breaks: doc.breaks, session: doc.session, claudeRecaps: doc.claudeRecaps, error: doc.error,
    };
}

export function mergeRemote(local: GuiTab, sides: readonly RemoteSide[], now: Instant): GuiTab {
    if (sides.length === 0) { return local; }
    const messages = messagesFor(local.locale);
    const sole = soleSide(local, sides);
    const lanes = [...local.lanes, ...lanesOf(local, sides, now)];
    const body = sole === null ? mixed(local, sides) : whole(local, sole);
    return { ...local, ...body, lanes, status: worstStatus(lanes), warnings: [...local.warnings, ...sides.flatMap((side) => warningsOf(side, messages, now))] };
}

export function remoteIndexRow(merged: GuiTab, local: GuiTab, sides: readonly RemoteSide[]): GuiIndexRow {
    const row = guiIndexRow(merged);
    const remote = soleSide(local, sides)?.row;
    return remote === undefined || remote === null ? row : { ...row, headline: remote.headline, needs: remote.needs, waitingSince: remote.waitingSince };
}
