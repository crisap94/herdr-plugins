import type { Count } from '#src/contract/kernel.ts';
import type { Entry } from '#src/ports/transcripts.ts';
import { brand, type Brand } from './brand.ts';
import type { ClosedWhy, Fact, Section } from './fact.ts';
import { redactFact, redactText, stripRemoteCredentials, type RedactRule } from './redact.ts';
import type { Text } from './text.ts';
import type { Instant } from './time.ts';

const asText = brand<string, 'Text'>;
const asCount = brand<number, 'Count'>;
const asMemoryFlag = brand<boolean, 'MemoryFlag'>;

export type MemoryFlag = Brand<boolean, 'MemoryFlag'>;

export const LOCAL_TENANT = asText('local');
export const LOCAL_PERSONAL_BANK = asText('user-local');
export const MEMORY_METADATA_MAX_BYTES: Count = asCount(2048);

const MEMORY_TOOL_SUFFIXES: readonly Text[] = [asText('memory_recall'), asText('memory_reflect')];
const MEMORY_MARKER = /<memory\s+ref="[^"]*"[^>]*>[\s\S]*?<\/memory>/iu;
const MEMORY_TAG_OPEN = /<memory\b/iu;
const TOKEN_WORDS = /[a-z0-9][a-z0-9_-]{2,}/giu;
const STOP_WORDS: ReadonlySet<Text> = new Set([
    'the', 'and', 'for', 'with', 'from', 'this', 'that', 'use', 'used', 'not',
    'are', 'was', 'has', 'have', 'will', 'can', 'into', 'per', 'via', 'but', 'our', 'your',
].map(asText));
const SAFE_SUB = /^[A-Za-z0-9_-]{1,64}$/u;

const MEMORY_SECTIONS: ReadonlySet<Section> = new Set<Section>(['decisions', 'rules', 'done', 'links']);
const MEMORY_DELETE_REASONS: ReadonlySet<ClosedWhy> = new Set<ClosedWhy>(['wrong', 'superseded', 'merged', 'rewritten']);

export type MemoryIntent = 'retain' | 'delete' | 'keep' | null;

export type HashHex = (input: Text) => Text;

export interface MemoryDocumentMetadata {
    readonly ref: Text;
}

export interface MemoryDocument {
    readonly bank: Text;
    readonly documentId: Text;
    readonly content: Text;
    readonly timestamp: Instant;
    readonly tags: readonly Text[];
    readonly metadata: MemoryDocumentMetadata;
}

export interface MemoryDocumentInput {
    readonly fact: Fact;
    readonly bank: Text;
    readonly tenant: Text;
    readonly repo: Text | null;
    readonly branch: Text | null;
    readonly agent: Text | null;
    readonly session: Text | null;
    readonly machine: Text | null;
    readonly runId: Text;
    readonly evidence: readonly Text[];
    readonly answer?: Text | null;
    readonly extraRedact?: readonly RedactRule[];
}

export function isMemoryToolName(name: Text): MemoryFlag {
    return asMemoryFlag(MEMORY_TOOL_SUFFIXES.some((suffix) => name.endsWith(suffix)));
}

export function hasMemoryMarker(input: Text): MemoryFlag {
    return asMemoryFlag(MEMORY_MARKER.test(input));
}

const escapeAttr = (value: Text): Text => asText(value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));

const escapeBody = (value: Text): Text => asText(value.replaceAll(/<\/memory\s*>/giu, '&lt;/memory&gt;').replaceAll(/<(\/?memory\b)/giu, '&lt;$1'));

export function wrapMemoryText(ref: Text, text: Text): Text {
    return asText(`<memory ref="${escapeAttr(ref)}">${escapeBody(text)}</memory>`);
}

export function markMemoryEntry(entry: Entry, toolName?: Text): Entry {
    const flagged = (toolName !== undefined && isMemoryToolName(toolName))
        || hasMemoryMarker(entry.text)
        || (entry.result !== undefined && hasMemoryMarker(entry.result));
    return flagged ? { ...entry, kind: 'memory' } : entry;
}

function hasMemoryEntry(entries: readonly Entry[]): MemoryFlag {
    return asMemoryFlag(entries.some((entry) => entry.kind === 'memory'));
}

function hasNonMemoryEvidence(entries: readonly Entry[]): MemoryFlag {
    return asMemoryFlag(entries.some((entry) => (entry.role === 'user' || entry.role === 'tool') && entry.kind !== 'memory'));
}

function contentTokens(text: Text): ReadonlySet<Text> {
    const out = new Set<Text>();
    for (const match of text.matchAll(TOKEN_WORDS)) {
        const word = asText(match[0].toLowerCase());
        if (!STOP_WORDS.has(word)) {
            out.add(word);
        }
    }
    return out;
}

type EvidenceBucket = 'memory' | 'independent';

const inBucket = (entry: Entry, bucket: EvidenceBucket): MemoryFlag =>
    asMemoryFlag(bucket === 'memory' ? entry.kind === 'memory' : (entry.role === 'user' || entry.role === 'tool') && entry.kind !== 'memory');

function tokensOfEntries(entries: readonly Entry[], bucket: EvidenceBucket): ReadonlySet<Text> {
    const out = new Set<Text>();
    for (const entry of entries) {
        if (!inBucket(entry, bucket)) {
            continue;
        }
        for (const word of contentTokens(entry.text)) {
            out.add(word);
        }
        if (entry.result !== undefined) {
            for (const word of contentTokens(entry.result)) {
                out.add(word);
            }
        }
    }
    return out;
}

function reliesOnMemory(entries: readonly Entry[], proposalText: Text): MemoryFlag {
    if (MEMORY_TAG_OPEN.test(proposalText)) {
        return asMemoryFlag(true);
    }
    const proposal = contentTokens(proposalText);
    const memory = tokensOfEntries(entries, 'memory');
    const independent = tokensOfEntries(entries, 'independent');
    let sharedMemory = 0;
    let sharedIndependent = 0;
    let memoryOnly = 0;
    for (const word of proposal) {
        const inMemory = memory.has(word);
        const inIndependent = independent.has(word);
        if (inMemory) {
            sharedMemory += 1;
            if (!inIndependent) {
                memoryOnly += 1;
            }
        }
        if (inIndependent) {
            sharedIndependent += 1;
        }
    }
    return asMemoryFlag(memoryOnly > 0 && sharedMemory >= sharedIndependent);
}

export function needsMemoryEvidenceRefusal(entries: readonly Entry[], proposalText?: Text): MemoryFlag {
    if (!hasMemoryEntry(entries)) {
        return asMemoryFlag(false);
    }
    if (!hasNonMemoryEvidence(entries)) {
        return asMemoryFlag(true);
    }
    return proposalText === undefined ? asMemoryFlag(false) : reliesOnMemory(entries, proposalText);
}

export function personalBankId(tenant: Text, hashHex: HashHex): Text {
    return SAFE_SUB.test(tenant) ? asText(`user-${tenant}`) : asText(`user-h${hashHex(tenant).slice(0, 32)}`);
}

export function normalizeRemote(remote: Text | null): Text | null {
    if (remote === null) {
        return null;
    }
    const stripped = stripRemoteCredentials(remote);
    if (stripped === '') {
        return null;
    }
    const lower = stripped.toLowerCase().replace(/\/+$/u, '').replace(/\.git$/u, '');
    return lower === '' ? null : asText(lower);
}

export function projectBankId(remote: Text | null, hashHex: HashHex): Text | null {
    const normalized = normalizeRemote(remote);
    return normalized === null ? null : asText(`project-${hashHex(normalized).slice(0, 16)}`);
}

const closedIntentOf = (fact: Fact): MemoryIntent => {
    const why = fact.closedWhy;
    if (why === null) {
        return null;
    }
    const longLived = MEMORY_SECTIONS.has(fact.section);
    if (MEMORY_DELETE_REASONS.has(why)) {
        return longLived || fact.section === 'needs' ? 'delete' : null;
    }
    if (why === 'answered' && fact.section === 'needs') {
        return 'retain';
    }
    return why === 'done' && longLived ? 'keep' : null;
};

export function memoryIntentOf(fact: Fact): MemoryIntent {
    if (fact.state === 'open') {
        return MEMORY_SECTIONS.has(fact.section) ? 'retain' : null;
    }
    return closedIntentOf(fact);
}

const byteLengthOf = (value: Text): Count => asCount(new TextEncoder().encode(value).length);

export function truncateRefJson(factId: Text, runId: Text, evidence: readonly Text[], maxBytes: Count = MEMORY_METADATA_MAX_BYTES): Text {
    let items = [...evidence];
    for (;;) {
        const encoded = asText(JSON.stringify({ fact: factId, run: runId, evidence: items }));
        if (byteLengthOf(encoded) <= maxBytes || items.length === 0) {
            return byteLengthOf(encoded) <= maxBytes ? encoded : asText(JSON.stringify({ fact: factId, run: runId, evidence: [] }).slice(0, maxBytes));
        }
        items = items.slice(0, -1);
    }
}

const tagPair = (key: Text, value: Text | null): readonly Text[] => {
    const trimmed = value?.trim() ?? '';
    return trimmed === '' ? [] : [asText(`${key}:${trimmed}`)];
};

const contentLinesOf = (safeFact: Fact, answer: Text | null | undefined, extra: readonly RedactRule[]): Text => {
    const lines: string[] = [safeFact.text];
    if (safeFact.why !== null && safeFact.why.trim() !== '') {
        lines.push(`Why: ${safeFact.why}`);
    }
    if (answer !== undefined && answer !== null && answer.trim() !== '') {
        lines.push(`Answer: ${redactText(answer, extra)}`);
    }
    return asText(lines.join('\n'));
};

export function factToMemoryDocument(input: MemoryDocumentInput): MemoryDocument {
    const extra = input.extraRedact ?? [];
    const safeFact = redactFact(input.fact, extra);
    const tags: readonly Text[] = [
        ...tagPair(asText('tenant'), input.tenant),
        ...tagPair(asText('repo'), normalizeRemote(input.repo)),
        ...tagPair(asText('branch'), input.branch),
        ...tagPair(asText('kind'), asText(safeFact.section)),
        ...tagPair(asText('agent'), input.agent),
        ...tagPair(asText('session'), input.session),
        ...tagPair(asText('machine'), input.machine),
    ];
    const safeEvidence = input.evidence.map((entry) => redactText(entry, extra));
    return {
        bank: input.bank,
        documentId: asText(safeFact.id),
        content: contentLinesOf(safeFact, input.answer, extra),
        timestamp: safeFact.firstAt,
        tags,
        metadata: { ref: truncateRefJson(asText(safeFact.id), input.runId, safeEvidence) },
    };
}
