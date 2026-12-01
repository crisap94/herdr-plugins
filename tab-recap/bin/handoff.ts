import { setTimeout as sleep } from 'node:timers/promises';
import { databaseFile } from '#src/adapters/db/database.ts';
import { notReadyLine, openCliStore } from '#src/daemon/cli-store.ts';
import { openPrintStore } from '#src/adapters/db/print-store.ts';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { GitWorksite } from '#src/adapters/git/worksite.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { modalTranscriptRegistry } from '#src/adapters/transcripts/registry.ts';
import { Pidfile } from '#src/adapters/os/pidfile.ts';
import { SYSTEM_PROCESS_TABLE, type ProcessTable } from '#src/adapters/os/process-table.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { loadSettings, messagesOf, stateDirectory } from '#src/daemon/config.ts';
import type { HandoffPrintService } from '#src/ports/handoff-print.ts';
import type { RefreshFirst } from '#src/ports/requests.ts';
import { noteFromRequest } from '#src/recap/application/compact-start.ts';
import { EditTally } from '#src/recap/application/edit-tally.ts';
import { PrintedHandoffs } from '#src/recap/application/handoff-print.ts';
import { deliverHandoff, type DeliverDeps, type DeliverRequest } from '#src/recap/application/handoff-request.ts';
import { listClosedLanes, type ClosedListing } from '#src/recap/application/handoff-listing.ts';
import { serializeClosedListing } from '#src/recap/render/closed-listing.ts';
import type { ClosedLaneIdentity } from '#src/recap/domain/closures.ts';
import { exitCodeOf, messageKeyOf, type HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { instant } from '@stateforge-labs/session-ledger';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import { closedOf, listingOf, paneOf, problem, sourceProblem, targetProblem } from './handoff-closed.ts';
import type { HandoffProblem, HandoffValues, ListingArguments } from './handoff-closed.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';

export type { HandoffProblem, HandoffValues } from './handoff-closed.ts';

export type DeliverArguments = Omit<DeliverRequest, 'refresh'> & { readonly refresh: boolean };

export type HandoffArguments =
    | { readonly mode: 'print'; readonly from: SessionKey; readonly to: SessionKey | null; readonly note: string | null; readonly closed: ClosedLaneIdentity | null }
    | ({ readonly mode: 'deliver' } & DeliverArguments)
    | ListingArguments;

export interface HandoffWiring {
    readonly printer: HandoffPrintService;
    readonly deliver: (request: DeliverArguments) => Promise<HandoffOutcome>;
    readonly list: (tab: ScopeId) => ClosedListing;
}

export interface HandoffReport {
    readonly exit: number;
    readonly out: string | null;
    readonly err: string | null;
}

const OK = 0;

function reportOf(outcome: HandoffOutcome): HandoffReport {
    const key = messageKeyOf(outcome);
    const text = key === null ? '' : messagesOf().cli.handoff[key];
    const exit = exitCodeOf(outcome);
    return exit === OK ? { exit, out: `tab-recap: ${text}`, err: null } : { exit, out: null, err: `tab-recap: ${exit} — ${text}` };
}

function listingReportOf(listing: ClosedListing): HandoffReport {
    if (listing.kind === 'unreadable') {
        return reportOf({ kind: 'failed', reason: 'source-unreadable' });
    }
    const text = serializeClosedListing(listing.records);
    return { exit: OK, out: text === '' ? null : text, err: null };
}

export async function handoffReport(args: HandoffArguments, wiring: HandoffWiring): Promise<HandoffReport> {
    if (args.mode === 'list') {
        return listingReportOf(wiring.list(args.tab));
    }
    if (args.mode === 'print') {
        const printed = await wiring.printer.renderForPrint({ from: args.from, to: args.to, note: args.note === null ? null : textOf(args.note), closed: args.closed });
        return printed.kind === 'text' ? { exit: OK, out: printed.text, err: printed.info === null ? null : `tab-recap: ${printed.info}` } : reportOf(printed);
    }
    return reportOf(await wiring.deliver(args));
}

export async function handoffCommand(args: HandoffArguments, wiring: HandoffWiring): Promise<number> {
    const report = await handoffReport(args, wiring);
    if (report.out !== null) {
        console.log(report.out);
    }
    if (report.err !== null) {
        console.error(report.err);
    }
    return report.exit;
}

function shapeProblem(values: HandoffValues, positionals: readonly string[], closed: ClosedLaneIdentity | null): string | null {
    if (positionals.length > 1) {
        return 'handoff takes no argument';
    }
    return sourceProblem(values.from ?? [], closed) ?? targetProblem(values, closed);
}

function printOf(values: HandoffValues, from: SessionKey, note: string | null, closed: ClosedLaneIdentity | null): HandoffArguments | HandoffProblem {
    const raw = values.to?.[0];
    if (raw === undefined) {
        return { mode: 'print', from, to: null, note, closed };
    }
    const to = paneOf(raw);
    return to === null ? problem('--to needs a pane id') : { mode: 'print', from, to, note, closed };
}

function deliverOf(values: HandoffValues, from: SessionKey, note: Text | null, closed: ClosedLaneIdentity | null): HandoffArguments | HandoffProblem {
    const raw = values.to?.[0];
    if (raw === undefined) {
        return problem('--to is required unless --print');
    }
    const to = paneOf(raw);
    return to === null ? problem('--to needs a pane id') : { mode: 'deliver', from, to, note, refresh: values.refresh === true, closed };
}

export function handoffArgumentsOf(values: HandoffValues, positionals: readonly string[]): HandoffArguments | HandoffProblem {
    if (values['list-closed'] === true) {
        return listingOf(values, positionals);
    }
    const selector = closedOf(values);
    if (selector !== null && 'problem' in selector) {
        return selector;
    }
    const shape = shapeProblem(values, positionals, selector);
    if (shape !== null) {
        return problem(shape);
    }
    const from = selector === null ? paneOf(values.from?.[0]) : selector.pane;
    if (from === null) {
        return problem('--from needs a pane id');
    }
    const note = values.note === undefined ? null : noteFromRequest(textOf(values.note));
    return values.print === true ? printOf(values, from, note, selector) : deliverOf(values, from, note, selector);
}

function deliverDeps(table: ProcessTable): DeliverDeps {
    const pidfile = new Pidfile(fsPathOf(stateDirectory()), { table });
    const version = codeVersion();
    return {
        pacing: { now: () => instant(Date.now()), sleep },
        daemon: () => ({ pid: pidfile.alive(), version: pidfile.daemonVersion() }),
        cliVersion: version === null ? null : textOf(version),
        openStore: () => {
            const store = openCliStore();
            if (store.kind !== 'ready') {
                throw new Error(notReadyLine(store, messagesOf()));
            }
            return store;
        },
    };
}

function printerOf(): HandoffPrintService {
    const transcripts = modalTranscriptRegistry();
    const fleet = new HerdrFleetPorts(textOf(stateDirectory()));
    return new PrintedHandoffs({
        openStore: () => openPrintStore(databaseFile(stateDirectory()), loadSettings().closedLaneDays),
        transcripts,
        worksite: { reader: new GitWorksite(), repo: new GitWorkplaces(new SystemClock()), edits: new EditTally(transcripts) },
        tokens: fleet,
        target: { status: (pane) => fleet.agents().status(pane) },
        closedDays: loadSettings().closedLaneDays,
        now: () => instant(Date.now()),
        flush: () => Promise.resolve(),
        log: (line) => { console.error(`tab-recap: ${line}`); },
    });
}

function listerOf(): (tab: ScopeId) => ClosedListing {
    return (tab) => {
        const store = openPrintStore(databaseFile(stateDirectory()), loadSettings().closedLaneDays);
        try {
            return listClosedLanes(store.closures, tab, instant(Date.now()));
        } finally {
            store.close();
        }
    };
}

export const refreshFirstOf = (refresh: DeliverArguments['refresh']): RefreshFirst => (refresh ? 'refresh-first' : 'as-is');

export function productionWiring(table: ProcessTable = SYSTEM_PROCESS_TABLE): HandoffWiring {
    return {
        printer: printerOf(),
        deliver: (request) => deliverHandoff({ ...request, refresh: refreshFirstOf(request.refresh) }, deliverDeps(table)),
        list: listerOf(),
    };
}
