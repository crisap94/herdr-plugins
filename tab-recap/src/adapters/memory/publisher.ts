import { isFields } from '@stateforge-labs/herdr-sdk/core';
import {
    countOf,
    duration,
    factToMemoryDocument,
    instant,
    LOCAL_PERSONAL_BANK,
    LOCAL_TENANT,
    memoryIntentOf,
    must,
    parseRedactPatterns,
    parseText,
    personalBankId,
    projectBankId,
    textOf,
    wrapMemoryText,
    type Count,
    type Duration,
    type Fact,
    type Instant,
    type MemoryDocument,
    type RunRef,
    type Text,
} from '@stateforge-labs/session-ledger';
import type { MemoryOutboxRepository, OutboxEntry, OutboxRow } from '#src/adapters/db/memory-outbox.ts';
import type { MemoryMode } from '#src/daemon/settings.ts';
import type { MemoryEnabled, MemoryRecallOptions, MemoryReflectOptions, MemoryToolsPort, OutboxCounts } from '#src/ports/memory-tools.ts';
import { HindsightClient, sha256Hex, type HindsightRecallItem } from './hindsight.ts';

export type { MemoryToolsPort };

export const BASE_BACKOFF_MS: Duration = duration(2_000);
export const MAX_BACKOFF_MS: Duration = duration(300_000);
export const MAX_PUBLISH_ATTEMPTS: Count = countOf(20);
const DEFAULT_PUBLISH_LIMIT: Count = countOf(50);

export type PublishStep = 'retained' | 'deleted' | 'failed' | 'deferred';
export type FailureStep = 'failed' | 'deferred';

export function backoffMs(attempts: Count): Duration {
    return duration(Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * (2 ** Math.max(0, attempts - 1))));
}

export interface MemoryFactContext {
    readonly repo: Text | null;
    readonly branch: Text | null;
    readonly agent: Text | null;
    readonly session: Text | null;
    readonly machine: Text | null;
    readonly evidence: readonly Text[];
    readonly answer?: Text | null;
}

export interface MemorySettingsView {
    readonly memory: MemoryMode;
    readonly redactPatterns: Text;
    readonly hindsightUrl: Text;
    readonly hindsightKeyEnv: Text;
}

export type MemorySink = (run: RunRef, changed: readonly Fact[]) => readonly OutboxEntry[];

export interface PublishOutcome {
    readonly retained: Count;
    readonly deleted: Count;
    readonly failed: Count;
    readonly deferred: Count;
}

const EMPTY_CONTEXT: MemoryFactContext = { repo: null, branch: null, agent: null, session: null, machine: null, evidence: [] };

export function localBanksFor(repo: Text | null): readonly Text[] {
    const personal = personalBankId(LOCAL_TENANT, sha256Hex);
    const project = projectBankId(repo, sha256Hex);
    return project === null ? [personal] : [personal, project];
}

const retainEntries = (fact: Fact, run: RunRef, banks: readonly Text[], ctx: MemoryFactContext, extraRedact: ReturnType<typeof parseRedactPatterns>): readonly OutboxEntry[] =>
    banks.map((bank) => {
        const doc = factToMemoryDocument({
            fact, bank, tenant: LOCAL_TENANT, repo: ctx.repo, branch: ctx.branch, agent: ctx.agent,
            session: ctx.session, machine: ctx.machine, runId: textOf(run.id), evidence: ctx.evidence,
            answer: ctx.answer ?? null, extraRedact,
        });
        return { fact: textOf(fact.id), bank, intent: 'retain', document: must(parseText(JSON.stringify(doc))), updatedAt: run.at };
    });

export function createMemorySink(
    outbox: Pick<MemoryOutboxRepository, 'banksHolding'>,
    settings: () => MemorySettingsView,
    contextOf: (run: RunRef) => MemoryFactContext = (): MemoryFactContext => EMPTY_CONTEXT,
): MemorySink {
    return (run, changed): readonly OutboxEntry[] => {
        const cfg = settings();
        if (cfg.memory !== 'on') {
            return [];
        }
        const extraRedact = parseRedactPatterns(cfg.redactPatterns);
        const ctx = contextOf(run);
        const targetBanks = localBanksFor(ctx.repo);
        return changed.flatMap((fact): readonly OutboxEntry[] => {
            const intent = memoryIntentOf(fact);
            if (intent === 'retain') {
                return retainEntries(fact, run, targetBanks, ctx, extraRedact);
            }
            if (intent === 'delete') {
                const banks = [...new Set<Text>([...outbox.banksHolding(textOf(fact.id)), ...targetBanks])];
                return banks.map((bank): OutboxEntry => ({ fact: textOf(fact.id), bank, intent: 'delete', document: null, updatedAt: run.at }));
            }
            return [];
        });
    };
}

const requireText = (value: ReturnType<typeof parseText>): Text => {
    if (value.kind !== 'ok') {
        throw new Error('invalid stored memory text');
    }
    return value.value;
};

function parseStoredDocument(raw: Text | null): MemoryDocument | null {
    if (raw === null) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!isFields(parsed) || !isFields(parsed['metadata'])) {
            return null;
        }
        const rawTime = parsed['timestamp'];
        const rawTags = parsed['tags'];
        if (typeof rawTime !== 'number' || !Array.isArray(rawTags)) {
            return null;
        }
        return {
            bank: requireText(parseText(parsed['bank'])),
            documentId: requireText(parseText(parsed['documentId'])),
            content: requireText(parseText(parsed['content'])),
            timestamp: instant(rawTime),
            tags: rawTags.map((item) => requireText(parseText(item))),
            metadata: { ref: requireText(parseText(parsed['metadata']['ref'])) },
        };
    } catch {
        return null;
    }
}

export class MemoryPublisher {
    private readonly outbox: MemoryOutboxRepository;
    private readonly client: HindsightClient;

    constructor(outbox: MemoryOutboxRepository, client: HindsightClient) {
        this.outbox = outbox;
        this.client = client;
    }

    counts(): OutboxCounts {
        return this.outbox.counts();
    }

    async publishDue(now: Instant, limit: Count = DEFAULT_PUBLISH_LIMIT): Promise<PublishOutcome> {
        const tally: Record<PublishStep, number> = { retained: 0, deleted: 0, failed: 0, deferred: 0 };
        for (const row of this.outbox.due(now, limit)) {
            tally[await this.publishOne(row, now)] += 1;
        }
        return { retained: countOf(tally.retained), deleted: countOf(tally.deleted), failed: countOf(tally.failed), deferred: countOf(tally.deferred) };
    }

    private async publishOne(row: OutboxRow, now: Instant): Promise<PublishStep> {
        if (row.intent === 'delete') {
            const result = await this.client.remove(row.bank, row.fact);
            if (result.kind === 'ok') {
                this.outbox.markDocument(row.fact, row.bank, 'deleted', now);
                return 'deleted';
            }
            return this.recordFailure(row, result.detail, now);
        }
        const doc = parseStoredDocument(row.document);
        if (doc === null) {
            this.outbox.recordFailure({ fact: row.fact, bank: row.bank, attempts: MAX_PUBLISH_ATTEMPTS, nextAt: now, state: 'failed', lastError: textOf('stored memory document is unreadable'), now });
            return 'failed';
        }
        const result = await this.client.retain(doc);
        if (result.kind === 'ok') {
            this.outbox.markDocument(row.fact, row.bank, 'retained', now);
            return 'retained';
        }
        return this.recordFailure(row, result.detail, now);
    }

    private recordFailure(row: OutboxRow, detail: Text, now: Instant): FailureStep {
        const attempts = countOf(row.attempts + 1);
        const failed = attempts >= MAX_PUBLISH_ATTEMPTS;
        this.outbox.recordFailure({
            fact: row.fact, bank: row.bank, attempts,
            nextAt: failed ? now : instant(now + backoffMs(attempts)),
            state: failed ? 'failed' : 'waiting', lastError: detail, now,
        });
        return failed ? 'failed' : 'deferred';
    }
}

const formatRecallItem = (item: HindsightRecallItem): Text => {
    const repoTag = item.tags.find((tag) => tag.startsWith('repo:')) ?? null;
    const parts = [`fact=${item.id}`, `bank=${item.bank}`, ...(item.timestamp === null ? [] : [`date=${item.timestamp}`]), ...(repoTag === null ? [] : [repoTag]), 'may be stale'];
    return wrapMemoryText(item.id, must(parseText(`[${parts.join(' · ')}]\n${item.text}`)));
};

const higherScore = (a: HindsightRecallItem, b: HindsightRecallItem): Count => countOf(b.score - a.score);

const defaultPersonalBanks = (): readonly Text[] => [LOCAL_PERSONAL_BANK];

export class LocalMemoryPort implements MemoryToolsPort {
    private readonly client: HindsightClient;
    private readonly settings: () => MemorySettingsView;
    private readonly defaultBanks: () => readonly Text[];

    constructor(client: HindsightClient, settings: () => MemorySettingsView, defaultBanks: () => readonly Text[] = defaultPersonalBanks) {
        this.client = client;
        this.settings = settings;
        this.defaultBanks = defaultBanks;
    }

    enabled(): MemoryEnabled {
        const cfg = this.settings();
        return cfg.memory === 'on' && cfg.hindsightUrl.trim() !== '' ? 'on' : 'off';
    }

    allowedBanks(): readonly Text[] {
        return this.defaultBanks();
    }

    private assertAllowed(banks: readonly Text[]): void {
        const allowed = new Set(this.allowedBanks());
        const denied = banks.filter((bank) => !allowed.has(bank));
        if (denied.length > 0) {
            throw new Error(`unauthorized memory bank: ${denied.join(', ')}`);
        }
    }

    async recall(query: Text, options: MemoryRecallOptions = {}): Promise<Text> {
        const requested = options.banks !== undefined && options.banks.length > 0 ? options.banks : this.allowedBanks();
        this.assertAllowed(requested);
        const replies = await Promise.all(requested.map((bank) => this.client.recall(bank, query, options.tags, options.budget)));
        const items = replies.flatMap((reply) => (reply.kind === 'ok' ? reply.value : [])).toSorted(higherScore);
        return items.length === 0 ? textOf('No matching memories found.') : must(parseText(items.map(formatRecallItem).join('\n\n')));
    }

    async reflect(query: Text, options: MemoryReflectOptions = {}): Promise<Text> {
        const bank = options.bank ?? this.allowedBanks()[0] ?? LOCAL_PERSONAL_BANK;
        this.assertAllowed([bank]);
        const reply = await this.client.reflect(bank, query);
        if (reply.kind === 'error') {
            throw new Error(reply.detail);
        }
        return wrapMemoryText(textOf(`reflect:${bank}`), must(parseText(`[bank=${bank} · may be stale]\n${reply.value}`)));
    }
}
