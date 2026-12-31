import { createHash } from 'node:crypto';
import { isFields } from '@stateforge-labs/herdr-sdk/core';
import {
    countOf,
    duration,
    must,
    parseText,
    textOf,
    type Count,
    type Duration,
    type HashHex,
    type MemoryDocument,
    type Text,
} from '@stateforge-labs/session-ledger';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface HindsightConfig {
    readonly url: Text;
    readonly keyEnv: Text;
    readonly timeoutMs?: Duration;
}

export interface HindsightRecallItem {
    readonly id: Text;
    readonly bank: Text;
    readonly text: Text;
    readonly score: Count;
    readonly timestamp: Text | null;
    readonly tags: readonly Text[];
}

export type HindsightResult<T> =
    | { readonly kind: 'ok'; readonly value: T }
    | { readonly kind: 'error'; readonly status: Count | null; readonly detail: Text };

type ApiKeyState =
    | { readonly kind: 'key'; readonly value: Text }
    | { readonly kind: 'none' }
    | { readonly kind: 'missing' };

const DEFAULT_TIMEOUT_MS: Duration = duration(15_000);
const DETAIL_LIMIT = 300;
const SCORE_SCALE = 1_000_000;
const EMPTY_TEXT = textOf('');

export const sha256Hex: HashHex = (input: Text): Text => textOf(createHash('sha256').update(input).digest('hex'));

const apiKeyOf = (keyEnv: Text): ApiKeyState => {
    const name = keyEnv.trim();
    if (name === '') {
        return { kind: 'none' };
    }
    const raw = process.env[name]?.trim() ?? '';
    return raw === '' ? { kind: 'missing' } : { kind: 'key', value: must(parseText(raw)) };
};

const scrub = (detail: Text, apiKey: ApiKeyState): Text => {
    const cleaned = apiKey.kind === 'key' ? detail.replaceAll(apiKey.value, '[redacted]') : detail;
    return must(parseText(cleaned.slice(0, DETAIL_LIMIT)));
};

const baseOf = (url: Text): Text => textOf(url.trim().replace(/\/+$/u, ''));

const okText = (result: ReturnType<typeof parseText>): Text | null => (result.kind === 'ok' ? result.value : null);

const firstText = (values: readonly ReturnType<typeof parseText>[]): Text | null => {
    for (const value of values) {
        if (value.kind === 'ok') {
            return value.value;
        }
    }
    return null;
};

function parseRecallRow(bank: Text, rawRow: Text): HindsightRecallItem | null {
    try {
        const row: unknown = JSON.parse(rawRow);
        if (!isFields(row)) {
            return null;
        }
        const text = firstText([parseText(row['text']), parseText(row['content'])]);
        if (text === null) {
            return null;
        }
        const rawScore = row['score'];
        const rawTags = row['tags'];
        const id = firstText([parseText(row['document_id']), parseText(row['id'])]) ?? textOf(`mem:${bank}`);
        const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? countOf(Math.round(rawScore * SCORE_SCALE)) : countOf(0);
        const timestamp = firstText([parseText(row['timestamp']), parseText(row['occurred_start'])]);
        const tags = Array.isArray(rawTags) ? rawTags.flatMap((item) => { const tag = okText(parseText(item)); return tag === null ? [] : [tag]; }) : [];
        return { id, bank, text, score, timestamp, tags };
    } catch {
        return null;
    }
}

function parseRecallItems(bank: Text, raw: Text): readonly HindsightRecallItem[] {
    if (raw.trim() === '') {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        const fallback = Array.isArray(parsed) ? parsed : [];
        const rows = isFields(parsed) && Array.isArray(parsed['results']) ? parsed['results'] : fallback;
        return rows.flatMap((row) => {
            if (!isFields(row)) {
                return [];
            }
            const item = parseRecallRow(bank, textOf(JSON.stringify(row)));
            return item === null ? [] : [item];
        });
    } catch {
        return [];
    }
}

function parseReflectText(raw: Text): Text {
    if (raw.trim() === '') {
        return EMPTY_TEXT;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return isFields(parsed) && typeof parsed['text'] === 'string' ? textOf(parsed['text']) : raw;
    } catch {
        return raw;
    }
}

function parseBankNames(raw: Text): readonly Text[] {
    if (raw.trim() === '') {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        const rows = Array.isArray(parsed) ? parsed : [];
        const fieldRows = isFields(parsed) && Array.isArray(parsed['banks']) ? parsed['banks'] : rows;
        return fieldRows.flatMap((row) => {
            if (typeof row === 'string') return [textOf(row)];
            if (isFields(row) && typeof row['bank_id'] === 'string') return [textOf(row['bank_id'])];
            return isFields(row) && typeof row['id'] === 'string' ? [textOf(row['id'])] : [];
        });
    } catch {
        return [];
    }
}

const buildHeaders = (apiKey: ApiKeyState): Headers => {
    const pairs: [string, string][] = [['content-type', 'application/json']];
    if (apiKey.kind === 'key') {
        pairs.push(['authorization', `Bearer ${apiKey.value}`]);
    }
    return new Headers(pairs);
};

export class HindsightClient {
    private readonly config: () => HindsightConfig;
    private readonly ensured = new Set<Text>();

    constructor(config: () => HindsightConfig) {
        this.config = config;
    }

    private async send(method: HttpMethod, path: Text, bodyJson?: Text): Promise<HindsightResult<Text>> {
        const cfg = this.config();
        const base = baseOf(cfg.url);
        if (base === '') {
            return { kind: 'error', status: null, detail: textOf('TAB_RECAP_HINDSIGHT_URL is empty') };
        }
        const apiKey = apiKeyOf(cfg.keyEnv);
        if (apiKey.kind === 'missing') {
            return { kind: 'error', status: null, detail: must(parseText(`missing API key env var ${cfg.keyEnv.trim()}`)) };
        }
        let response: Response;
        try {
            response = await fetch(`${base}${path}`, {
                method,
                headers: buildHeaders(apiKey),
                ...(bodyJson === undefined ? {} : { body: bodyJson }),
                signal: AbortSignal.timeout(cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS),
            });
        } catch (error) {
            const named = error instanceof Error ? error.name : 'error';
            return { kind: 'error', status: null, detail: scrub(textOf(`hindsight request failed (${named})`), apiKey) };
        }
        const raw = textOf(await response.text());
        if (!response.ok) {
            return { kind: 'error', status: countOf(response.status), detail: scrub(textOf(`HTTP ${response.status}: ${raw}`), apiKey) };
        }
        return { kind: 'ok', value: raw };
    }

    async ensureBank(bank: Text): Promise<HindsightResult<void>> {
        if (this.ensured.has(bank)) {
            return { kind: 'ok', value: undefined };
        }
        const result = await this.send('PUT', textOf(`/v1/default/banks/${encodeURIComponent(bank)}`), textOf(JSON.stringify({ name: bank })));
        if (result.kind === 'error') {
            return result;
        }
        this.ensured.add(bank);
        return { kind: 'ok', value: undefined };
    }

    private evictIfMissing(bank: Text, result: HindsightResult<Text>): void {
        if (result.kind === 'error' && result.status === 404) {
            this.ensured.delete(bank);
        }
    }

    async retain(doc: MemoryDocument): Promise<HindsightResult<void>> {
        const created = await this.ensureBank(doc.bank);
        if (created.kind === 'error') {
            return created;
        }
        const body = textOf(JSON.stringify({
            items: [{
                document_id: doc.documentId,
                content: doc.content,
                timestamp: new Date(doc.timestamp).toISOString(),
                tags: [...doc.tags],
                metadata: { ref: doc.metadata.ref },
                update_mode: 'replace',
            }],
            async: false,
        }));
        const result = await this.send('POST', textOf(`/v1/default/banks/${encodeURIComponent(doc.bank)}/memories`), body);
        this.evictIfMissing(doc.bank, result);
        return result.kind === 'error' ? result : { kind: 'ok', value: undefined };
    }

    async remove(bank: Text, documentId: Text): Promise<HindsightResult<void>> {
        const result = await this.send('DELETE', textOf(`/v1/default/banks/${encodeURIComponent(bank)}/documents/${encodeURIComponent(documentId)}`));
        if (result.kind === 'error' && result.status === 404) {
            this.ensured.delete(bank);
            return { kind: 'ok', value: undefined };
        }
        return result.kind === 'error' ? result : { kind: 'ok', value: undefined };
    }

    async recall(bank: Text, query: Text, tags?: readonly Text[], budget?: Count): Promise<HindsightResult<readonly HindsightRecallItem[]>> {
        const body = textOf(JSON.stringify({
            query,
            ...(tags === undefined || tags.length === 0 ? {} : { tags: [...tags] }),
            ...(budget === undefined ? {} : { max_tokens: budget }),
        }));
        const sent = await this.send('POST', textOf(`/v1/default/banks/${encodeURIComponent(bank)}/memories/recall`), body);
        this.evictIfMissing(bank, sent);
        return sent.kind === 'error' ? sent : { kind: 'ok', value: parseRecallItems(bank, sent.value) };
    }

    async reflect(bank: Text, query: Text): Promise<HindsightResult<Text>> {
        const sent = await this.send('POST', textOf(`/v1/default/banks/${encodeURIComponent(bank)}/reflect`), textOf(JSON.stringify({ query })));
        this.evictIfMissing(bank, sent);
        return sent.kind === 'error' ? sent : { kind: 'ok', value: parseReflectText(sent.value) };
    }

    async banks(): Promise<HindsightResult<readonly Text[]>> {
        const sent = await this.send('GET', textOf('/v1/default/banks'));
        return sent.kind === 'error' ? sent : { kind: 'ok', value: parseBankNames(sent.value) };
    }
}
