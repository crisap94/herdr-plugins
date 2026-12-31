import { isFields } from '@stateforge-labs/herdr-sdk/core';
import { ANSWER_SCHEMAS } from '#src/adapters/job/prompts/answer-schemas.ts';
import type { BackendHarness, CostBasis, HarnessAsk, HarnessChoice, HarnessRun, RanText, StructuredSupport, ToolSupport } from '#src/ports/harness.ts';
import { uncheckedBackendText } from '#src/recap/domain/ids.ts';
import {
    causeOf,
    countOf,
    duration,
    exitCodeOf,
    must,
    parseText,
    parseUsd,
    textOf,
    unknown,
    type Count,
    type Milliseconds,
    type Text,
    type Usd,
} from '@stateforge-labs/session-ledger';

export type EndpointProtocol = 'openai' | 'anthropic';
export type UsageKnown = 'yes' | 'no';

export const ENDPOINT_PROTOCOLS: readonly EndpointProtocol[] = ['openai', 'anthropic'] as const;

export interface EndpointConfig {
    readonly url: Text;
    readonly protocol: EndpointProtocol;
    readonly keyEnv: Text;
    readonly timeoutMs: Milliseconds;
}

export interface TokenPrice {
    readonly inputPerMillion: Usd;
    readonly outputPerMillion: Usd;
}

export interface EndpointCost {
    readonly costUsd: Usd;
    readonly costBasis: CostBasis;
}

export interface EndpointUsage {
    readonly inputTokens: Count;
    readonly outputTokens: Count;
    readonly usageKnown: UsageKnown;
}

export interface EndpointText {
    readonly text: Text;
}

export type EndpointChoice = EndpointText;
export type EndpointOutput = EndpointText;
export type EndpointAnthropic = EndpointText;
export type EndpointReply = EndpointText & EndpointUsage;

interface HttpHeader {
    readonly name: Text;
    readonly value: Text;
}

interface BuiltRequest {
    readonly url: Text;
    readonly headers: readonly HttpHeader[];
    readonly body: Text;
}

type ApiKeyState =
    | { readonly kind: 'key'; readonly value: Text }
    | { readonly kind: 'none' }
    | { readonly kind: 'missing' };

const price = (input: Usd, output: Usd): TokenPrice => ({ inputPerMillion: input, outputPerMillion: output });

export const ENDPOINT_PRICES: ReadonlyMap<Text, TokenPrice> = new Map<Text, TokenPrice>([
    [textOf('gpt-4o-mini'), price(must(parseUsd(0.15)), must(parseUsd(0.6)))],
    [textOf('gpt-4o'), price(must(parseUsd(2.5)), must(parseUsd(10)))],
    [textOf('gpt-4.1-mini'), price(must(parseUsd(0.4)), must(parseUsd(1.6)))],
    [textOf('gpt-4.1'), price(must(parseUsd(2)), must(parseUsd(8)))],
    [textOf('claude-haiku-4-5'), price(must(parseUsd(1)), must(parseUsd(5)))],
    [textOf('claude-sonnet-4-5'), price(must(parseUsd(3)), must(parseUsd(15)))],
    [textOf('claude-opus-4-5'), price(must(parseUsd(5)), must(parseUsd(25)))],
]);

const ENDPOINT_ID = uncheckedBackendText('endpoint');
const ZERO_USD: Usd = must(parseUsd(0));
const ZERO_COUNT: Count = countOf(0);
const NO_USAGE: EndpointUsage = { inputTokens: ZERO_COUNT, outputTokens: ZERO_COUNT, usageKnown: 'no' };
const ANTHROPIC_VERSION = textOf('2023-06-01');
const ANTHROPIC_MAX_TOKENS = 4096;
const SCHEMA_TOOL_NAME = 'answer';
const DETAIL_LIMIT = 300;
const TOKENS_PER_MILLION = 1_000_000;

let activeFetch: typeof fetch = fetch;

export function swapEndpointFetch(next: typeof fetch): () => void {
    const before = activeFetch;
    activeFetch = next;
    return () => { activeFetch = before; };
}

export const parseEndpointProtocol = (raw: Text | undefined): EndpointProtocol => {
    const cleaned = (raw ?? '').trim().toLowerCase();
    return ENDPOINT_PROTOCOLS.find((protocol) => protocol === cleaned) ?? 'openai';
};

const priceFor = (model: Text): TokenPrice | null => {
    const exact = ENDPOINT_PRICES.get(model);
    if (exact !== undefined) return exact;
    for (const [name, entry] of ENDPOINT_PRICES) {
        if (model.startsWith(`${name}-`)) return entry;
    }
    return null;
};

export function endpointCostOf(model: Text, inputTokens: Count, outputTokens: Count): EndpointCost {
    const found = priceFor(model);
    if (found === null) return { costUsd: ZERO_USD, costBasis: 'unreported' };
    return { costUsd: must(parseUsd((inputTokens * found.inputPerMillion + outputTokens * found.outputPerMillion) / TOKENS_PER_MILLION)), costBasis: 'list' };
}

const resolveUrl = (config: EndpointConfig): Text => {
    const base = textOf(config.url.replace(/\/+$/u, ''));
    if (config.protocol === 'anthropic') return base.endsWith('/messages') ? base : textOf(`${base}/messages`);
    return base.endsWith('/chat/completions') || base.endsWith('/responses') ? base : textOf(`${base}/chat/completions`);
};

const fail = (code: Count, detail: Text, apiKey: ApiKeyState): HarnessRun => {
    const scrubbed = apiKey.kind === 'key' ? detail.replaceAll(apiKey.value, '[redacted]') : detail;
    return unknown({ why: 'failed', code: exitCodeOf(code), detail: causeOf(must(parseText(scrubbed.slice(0, DETAIL_LIMIT)))) });
};

const apiKeyOf = (keyEnv: Text): ApiKeyState => {
    const name = keyEnv.trim();
    if (name === '') return { kind: 'none' };
    const raw = process.env[name]?.trim() ?? '';
    return raw === '' ? { kind: 'missing' } : { kind: 'key', value: must(parseText(raw)) };
};

const header = (name: Text, value: Text): HttpHeader => ({ name, value });

const openaiBody = (url: Text, call: HarnessAsk, settings: HarnessChoice): Text => {
    const schema = call.answer?.kind === 'schema' ? ANSWER_SCHEMAS[call.answer.schema] : null;
    const schemaName = call.answer?.kind === 'schema' ? call.answer.schema : SCHEMA_TOOL_NAME;
    if (url.endsWith('/responses')) {
        const format = schema === null ? {} : { text: { format: { type: 'json_schema', name: schemaName, strict: true, schema } } };
        return must(parseText(JSON.stringify({ model: settings.model, instructions: call.instructions, input: call.input, ...format })));
    }
    const messages = [{ role: 'system', content: call.instructions }, { role: 'user', content: call.input }];
    const format = schema === null ? {} : { response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } } };
    return must(parseText(JSON.stringify({ model: settings.model, messages, ...format })));
};

const anthropicBody = (call: HarnessAsk, settings: HarnessChoice): Text => {
    const schema = call.answer?.kind === 'schema' ? ANSWER_SCHEMAS[call.answer.schema] : null;
    const structured = schema === null ? {} : { tools: [{ name: SCHEMA_TOOL_NAME, input_schema: schema }], tool_choice: { type: 'tool', name: SCHEMA_TOOL_NAME } };
    return must(parseText(JSON.stringify({
        model: settings.model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        system: call.instructions,
        messages: [{ role: 'user', content: call.input }],
        ...structured,
    })));
};

const buildRequest = (config: EndpointConfig, call: HarnessAsk, settings: HarnessChoice, apiKey: ApiKeyState): BuiltRequest => {
    const url = resolveUrl(config);
    const headers: HttpHeader[] = [header(textOf('content-type'), textOf('application/json'))];
    if (config.protocol === 'anthropic') {
        headers.push(header(textOf('anthropic-version'), ANTHROPIC_VERSION));
        if (apiKey.kind === 'key') headers.push(header(textOf('x-api-key'), apiKey.value));
        return { url, headers, body: anthropicBody(call, settings) };
    }
    if (apiKey.kind === 'key') headers.push(header(textOf('authorization'), textOf(`Bearer ${apiKey.value}`)));
    return { url, headers, body: openaiBody(url, call, settings) };
};

export function parseEndpointUsage(parsed: unknown, inputKey: Text, outputKey: Text): EndpointUsage {
    if (!isFields(parsed) || !isFields(parsed['usage'])) return NO_USAGE;
    const rawIn = parsed['usage'][inputKey];
    const rawOut = parsed['usage'][outputKey];
    const okIn = typeof rawIn === 'number' && Number.isFinite(rawIn) && rawIn >= 0;
    const okOut = typeof rawOut === 'number' && Number.isFinite(rawOut) && rawOut >= 0;
    return okIn && okOut ? { inputTokens: countOf(rawIn), outputTokens: countOf(rawOut), usageKnown: 'yes' } : NO_USAGE;
}

export function parseEndpointChoice(choices: unknown): EndpointChoice | null {
    if (!Array.isArray(choices) || choices.length === 0) return null;
    const first: unknown = choices[0];
    if (!isFields(first)) return null;
    const message = first['message'];
    return isFields(message) && typeof message['content'] === 'string' ? { text: must(parseText(message['content'])) } : null;
}

export function parseEndpointOutput(output: unknown): EndpointOutput | null {
    if (!Array.isArray(output)) return null;
    const parts = output.flatMap((item) => {
        if (!isFields(item) || !Array.isArray(item['content'])) return [];
        return item['content'].flatMap((block) => (isFields(block) && typeof block['text'] === 'string' ? [block['text']] : []));
    });
    return parts.length === 0 ? null : { text: must(parseText(parts.join(''))) };
}

export function parseEndpointAnthropic(parsed: unknown): EndpointAnthropic | null {
    if (!isFields(parsed) || !Array.isArray(parsed['content'])) return null;
    for (const block of parsed['content']) {
        if (isFields(block) && block['type'] === 'tool_use' && isFields(block['input'])) return { text: must(parseText(JSON.stringify(block['input']))) };
    }
    const parts = parsed['content'].flatMap((block) => (isFields(block) && block['type'] === 'text' && typeof block['text'] === 'string' ? [block['text']] : []));
    return parts.length === 0 ? null : { text: must(parseText(parts.join(''))) };
}

export function parseEndpointText(parsed: unknown, protocol: EndpointProtocol): EndpointText | null {
    if (!isFields(parsed)) return null;
    if (protocol === 'anthropic') return parseEndpointAnthropic(parsed);
    const direct = parsed['output_text'];
    if (typeof direct === 'string' && direct.length > 0) return { text: must(parseText(direct)) };
    return parseEndpointChoice(parsed['choices']) ?? parseEndpointOutput(parsed['output']);
}

const parseReply = (protocol: EndpointProtocol, raw: Text): EndpointReply | null => {
    try {
        const parsed: unknown = JSON.parse(raw);
        const found = parseEndpointText(parsed, protocol);
        if (found === null) return null;
        if (protocol === 'anthropic') return { text: found.text, ...parseEndpointUsage(parsed, textOf('input_tokens'), textOf('output_tokens')) };
        const chatUsage = parseEndpointUsage(parsed, textOf('prompt_tokens'), textOf('completion_tokens'));
        const usage = chatUsage.usageKnown === 'yes' ? chatUsage : parseEndpointUsage(parsed, textOf('input_tokens'), textOf('output_tokens'));
        return { text: found.text, ...usage };
    } catch {
        return null;
    }
};

const fetchErrorOf = (named: Text, timeoutMs: Milliseconds): HarnessRun => {
    if (named === 'TimeoutError' || named === 'AbortError') return unknown({ why: 'timeout', after: duration(timeoutMs) });
    return unknown({ why: 'unreachable', detail: causeOf(must(parseText(`endpoint did not answer (${named})`))) });
};

const costForReply = (reply: EndpointReply, model: Text): EndpointCost =>
    (reply.usageKnown === 'yes' ? endpointCostOf(model, reply.inputTokens, reply.outputTokens) : { costUsd: ZERO_USD, costBasis: 'unreported' });

export class EndpointHarnessPort implements BackendHarness {
    readonly id = ENDPOINT_ID;
    readonly limit = null;
    readonly structured: StructuredSupport = 'schema';
    readonly tools: ToolSupport = 'none';
    private readonly config: EndpointConfig;

    constructor(config: EndpointConfig) {
        this.config = config;
    }

    label(settings: HarnessChoice): Text {
        return must(parseText(settings.model.length === 0 ? 'endpoint' : `endpoint/${settings.model}`));
    }

    async run(call: HarnessAsk, settings: HarnessChoice): Promise<HarnessRun> {
        if (this.config.url.trim() === '') return unknown({ why: 'not-found', what: textOf('TAB_RECAP_ENDPOINT_URL (it is empty)') });
        const apiKey = apiKeyOf(this.config.keyEnv);
        if (apiKey.kind === 'missing') return unknown({ why: 'not-found', what: must(parseText(`API key env var ${this.config.keyEnv.trim()}`)) });
        const timeoutMs = settings.timeoutMs ?? this.config.timeoutMs;
        const built = buildRequest(this.config, call, settings, apiKey);
        let response: Response;
        try {
            const headers = new Headers(built.headers.map((entry) => [entry.name, entry.value]));
            response = await activeFetch(built.url, { method: 'POST', headers, body: built.body, signal: AbortSignal.timeout(timeoutMs) });
        } catch (error) {
            return fetchErrorOf(textOf(error instanceof Error ? error.name : 'error'), timeoutMs);
        }
        const raw = must(parseText(await response.text()));
        if (!response.ok) return fail(countOf(response.status), must(parseText(`HTTP ${response.status}: ${raw}`)), apiKey);
        const reply = parseReply(this.config.protocol, raw);
        if (reply === null) return unknown({ why: 'unreadable', detail: causeOf(must(parseText('endpoint answered without readable content'))) });
        const cost = costForReply(reply, settings.model);
        const result: RanText = { kind: 'ran', text: reply.text, costUsd: cost.costUsd, costBasis: cost.costBasis };
        return result;
    }
}
