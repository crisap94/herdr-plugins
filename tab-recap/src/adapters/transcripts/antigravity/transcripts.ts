import { antigravityBrainRoots, antigravityHumanPrompt, antigravityToolUses, locateAntigravityTranscript, readAntigravityRecords } from '@stateforge-labs/harness-adapters/antigravity';
import type { AntigravityRecord } from '@stateforge-labs/harness-adapters/antigravity';
import { antigravityStorePaths, openAntigravityStore } from '@stateforge-labs/harness-adapters/antigravity/store';
import { parseAgentKind } from '#src/recap/domain/ids.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { grewOf, markMemoryEntry, must, parseInstant, sourcePathOf, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { Chunk, ChunkResult, Count, Directory, Entry, InFlightResult, Instant, LegacyFollowedSession, LegacySessionReader as SessionReader, Located, ObservedResult, Position, PromptResult, SourcePath, Text } from '@stateforge-labs/session-ledger';
import { parseUnreadable, readJsonlFrom, tailSpan, type SupportedReading } from '../jsonl.ts';
import { namedCallOf, toolEntryOf } from '../tool-calls.ts';
import { antigravityObservedOf } from './context.ts';
import { ANTIGRAVITY_SPLIT, antigravityInFlightOf } from './in-flight.ts';

function instantOf(record: AntigravityRecord): Instant | undefined {
    const parsed = parseInstant(record.at);
    return parsed.kind === 'ok' ? parsed.value : undefined;
}

function entriesOf(record: AntigravityRecord): readonly Entry[] {
    const at = instantOf(record);
    const when = at === undefined ? {} : { at };
    if (record.kind === 'user-input') {
        const prompt = antigravityHumanPrompt(record);
        return prompt === null || prompt.trim() === '' ? [] : [markMemoryEntry({ role: 'user', text: textOf(prompt), ...when })];
    }
    if (record.kind === 'planner-response') {
        const agent: readonly Entry[] = record.content.trim() === '' ? [] : [markMemoryEntry({ role: 'agent', text: textOf(record.content), ...when })];
        const tools = antigravityToolUses(record).map((use) => markMemoryEntry(toolEntryOf(namedCallOf('antigravity', textOf(use.name), use.args), at ?? null), textOf(use.name)));
        return [...agent, ...tools];
    }
    return [];
}

export function extractAntigravityOf(lines: readonly Text[]): Omit<Chunk, 'kind' | 'position' | 'grew'> {
    const records = readAntigravityRecords(lines).records;
    const entries = records.flatMap(entriesOf);
    return { entries, notes: [], marks: [], title: null, lastPrompt: entries.findLast((entry) => entry.role === 'user')?.text ?? null, harnessRecap: null };
}

export interface AntigravityLocations {
    readonly roots?: readonly FsPath[];
    readonly storePaths?: readonly FsPath[];
}

export class AntigravityTranscripts implements SessionReader {
    readonly agent = must(parseAgentKind('antigravity'));
    readonly inFlight: SupportedReading = { kind: 'supported', split: ANTIGRAVITY_SPLIT, read: (source, budget) => this.readInFlight(source, budget) };
    private readonly roots: readonly FsPath[];
    private readonly storePaths: readonly FsPath[];

    constructor(locations: AntigravityLocations = {}) {
        this.roots = locations.roots ?? antigravityBrainRoots().map(fsPathOf);
        this.storePaths = locations.storePaths ?? antigravityStorePaths().map(fsPathOf);
    }

    locate(lane: LegacyFollowedSession): Promise<Located> {
        return Promise.resolve(this.find(lane));
    }

    read(source: SourcePath, was: Position, budget: Count): Promise<ChunkResult> {
        try {
            const { lines, position, grew, more } = readJsonlFrom(fsPathOf(source), was, budget);
            return Promise.resolve({ kind: 'chunk', ...extractAntigravityOf(lines), position, grew: grewOf(grew === 'present'), more: more === 'present' });
        } catch (error) {
            return Promise.resolve(parseUnreadable(error));
        }
    }

    latestPrompt(source: SourcePath, budget: Count): Promise<PromptResult> {
        try {
            return Promise.resolve({ kind: 'prompt', text: extractAntigravityOf(tailSpan(fsPathOf(source), budget).lines).lastPrompt });
        } catch (error) {
            return Promise.resolve(parseUnreadable(error));
        }
    }

    observed(source: SourcePath, budget: Count): Promise<ObservedResult> {
        try {
            const records = readAntigravityRecords(tailSpan(fsPathOf(source), budget).lines).records;
            return Promise.resolve({ kind: 'observed', observed: antigravityObservedOf(records) });
        } catch (error) {
            return Promise.resolve(parseUnreadable(error));
        }
    }

    private readInFlight(source: SourcePath, budget: Count): Promise<InFlightResult> {
        try {
            const records = readAntigravityRecords(tailSpan(fsPathOf(source), budget).lines).records;
            return Promise.resolve(antigravityInFlightOf(records));
        } catch (error) {
            return Promise.resolve(parseUnreadable(error));
        }
    }

    private find(lane: LegacyFollowedSession): Located {
        if (lane.session !== null) {
            const direct = locateAntigravityTranscript(lane.session, this.roots);
            if (direct !== null) {
                return { kind: 'located', source: sourcePathOf(direct.path) };
            }
        }
        if (lane.cwd !== null) {
            const byCwd = this.findByCwd(lane.cwd);
            if (byCwd !== null) {
                return { kind: 'located', source: sourcePathOf(byCwd) };
            }
        }
        return unknown({ why: 'not-found', what: textOf(`an antigravity transcript for ${lane.session ?? lane.cwd ?? lane.key}`) });
    }

    private findByCwd(cwd: Directory): FsPath | null {
        for (const dbPath of this.storePaths) {
            const store = openAntigravityStore(dbPath);
            if (store === null) {
                continue;
            }
            try {
                const found = store.findConversationByCwd(cwd);
                const located = found === null ? null : locateAntigravityTranscript(found.conversationId, this.roots);
                if (located !== null) {
                    return fsPathOf(located.path);
                }
            } finally {
                store.close();
            }
        }
        return null;
    }
}
