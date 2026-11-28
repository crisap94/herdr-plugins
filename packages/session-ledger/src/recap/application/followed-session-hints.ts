import type { LegacyFollowedSession } from '#src/recap/domain/followed-session-shape.ts';
import type { Workplaces } from '#src/ports/lane-repo.ts';
import type { SessionHint } from '#src/ports/recap-input.ts';
import type { Entry } from '#src/ports/transcripts.ts';
import { brand } from '#src/recap/domain/brand.ts';
import type { Text } from '#src/recap/domain/text.ts';

const FILES_SHOWN = 5;

export function touchedFiles(entries: readonly Entry[]): readonly Text[] {
    const seen: Text[] = [];
    for (const entry of entries) {
        if (entry.role === 'tool' && entry.kind === 'edit' && entry.text !== '') {
            seen.splice(0, seen.length, ...seen.filter((known) => known !== entry.text), brand<string, 'Text'>(entry.text));
        }
    }
    return seen.slice(-FILES_SHOWN);
}

export async function hintOf(session: LegacyFollowedSession, entries: readonly Entry[], repos: Workplaces): Promise<SessionHint> {
    const found = session.cwd === null ? null : await repos.repoOf(session.cwd);
    return {
        cwd: session.cwd,
        repo: found?.kind === 'repo' ? found.root : null,
        branch: found?.kind === 'repo' ? found.branch : null,
        files: touchedFiles(entries),
    };
}
