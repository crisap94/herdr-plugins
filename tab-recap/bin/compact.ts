import { setTimeout as sleep } from 'node:timers/promises';
import { NEEDS_DAEMON } from './api/fallback.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { loadSettings, messagesOf, stateDirectory } from '#src/daemon/config.ts';
import { beginCompact, noteFromRequest, opensAskPopup } from '#src/recap/application/compact-start.ts';
import type { Done } from '#src/ports/columns.ts';
import type { CompactAsk } from '#src/ports/requests.ts';
import { isUnknown, unknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { must } from '@stateforge-labs/session-ledger';
import { causeOf } from '@stateforge-labs/session-ledger';
import { parseText } from '@stateforge-labs/session-ledger';
import { textOf } from '@stateforge-labs/session-ledger';
import { parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';

const OK = 0;
const FAILED = 1;

function queueCompaction(_request: CompactAsk): Done {
    console.error(NEEDS_DAEMON);
    return unknown({ why: 'unreadable', detail: causeOf(must(parseText('the compact goes through the daemon API'))) });
}

export async function compactCommand(tab: string, pane: string | null, note: string | undefined): Promise<number> {
    const setting = loadSettings().compactNote;
    const text = note === undefined ? undefined : noteFromRequest(textOf(note));
    const m = messagesOf();
    const started = await beginCompact(must(parseTabId(tab)), pane === null ? null : must(parsePaneId(pane)), text, setting, {
        askNote: async (asked, shown) => {
            await sleep(Number(process.env['TAB_RECAP_COMPACT_DELAY_MS'] ?? 0) || 0);
            return new HerdrFleetPorts(textOf(stateDirectory())).agents().askNote(asked, shown);
        },
        queue: queueCompaction,
    });
    if (isUnknown(started)) {
        console.error(`tab-recap: 1 — ${(opensAskPopup(text, setting) === 'present' ? m.cli.modalFailed : m.cli.compactNotQueued)(saying(started.why))}`);
        return FAILED;
    }
    console.log(`tab-recap: ${m.cli.compactAsked}`);
    return OK;
}
