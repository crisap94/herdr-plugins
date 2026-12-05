import { blankRecap, instant, NO_SECTIONS, textOf } from '@stateforge-labs/session-ledger';
import { guiTabOf } from '#src/recap/application/gui-tab-build.ts';
import { guiIndexRow } from '#src/recap/application/gui-index-build.ts';
import { BLANK_READS } from '#src/recap/application/gui-tab-reads.ts';
import { paneIdOf } from '#src/recap/domain/ids.ts';
import { tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';

type Json = Record<string, unknown>;

export const RECAP_AT = 7000;

export function remoteDoc(tab: string, terminal: string, name: string, at: number): Json {
    const recap = {
        ...blankRecap(tabId(tab)), at: instant(RECAP_AT), backend: textOf('custom'),
        tasks: [{ id: textOf('t1'), name: textOf(name), sessions: [paneIdOf(terminal)], markdown: textOf(`# ${name}`), sections: { ...NO_SECTIONS, goal: textOf(`Goal of ${name}`), now: [textOf(`doing ${name}`)] } }],
    };
    const view = viewRecord({ tab, column: null, at: 5, lanes: [{ pane: terminal, agent: 'claude', status: 'idle', title: `remote ${terminal}`, cwd: '/srv/work' }] });
    return { ...JSON.parse(JSON.stringify(guiTabOf(recap, view, instant(at), BLANK_READS))), at };
}

export function remoteRow(doc: Json): Json {
    const typed = guiTabOf({ ...blankRecap(tabId(String(doc['tab']))), at: instant(RECAP_AT) }, null, instant(Number(doc['at'])), BLANK_READS);
    return { ...JSON.parse(JSON.stringify(guiIndexRow(typed))), at: doc['at'], name: doc['name'], headline: 'the remote headline', needs: 2, waitingSince: 1234 };
}
