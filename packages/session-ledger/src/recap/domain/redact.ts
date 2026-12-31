import { brand } from './brand.ts';
import type { Fact } from './fact.ts';
import type { Text } from './text.ts';

const asText = brand<string, 'Text'>;

export interface RedactRule {
    readonly name: Text;
    readonly pattern: RegExp;
    readonly keepPrefix?: true;
}

const BUILTIN_REDACT_RULES: readonly RedactRule[] = [
    { name: asText('private-key'), pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu },
    { name: asText('bearer'), pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu },
    { name: asText('basic'), pattern: /\bBasic\s+[A-Za-z0-9+/=]{8,}/giu },
    { name: asText('anthropic-key'), pattern: /\bsk-ant-[A-Za-z0-9_-]{8,}/gu },
    { name: asText('openai-key'), pattern: /\bsk-[A-Za-z0-9_-]{16,}/gu },
    { name: asText('github-token'), pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,})/gu },
    { name: asText('gitlab-token'), pattern: /\bglpat-[A-Za-z0-9_-]{8,}/gu },
    { name: asText('aws-key'), pattern: /\bAKIA[0-9A-Z]{16}\b/gu },
    { name: asText('google-key'), pattern: /\bAIza[0-9A-Za-z_-]{20,}/gu },
    { name: asText('slack-token'), pattern: /\bxox[baprs]-[A-Za-z0-9-]{8,}/gu },
    { name: asText('jwt'), pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/gu },
    { name: asText('url-credentials'), pattern: /(https?:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/giu, keepPrefix: true },
];

export const redactMark = (rule: Text): Text => asText(`[redacted:${rule}]`);

export function parseRedactPatterns(raw: Text | undefined): readonly RedactRule[] {
    if (raw === undefined || raw.trim() === '') {
        return [];
    }
    const rules: RedactRule[] = [];
    let index = 0;
    for (const line of raw.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed === '' || trimmed.startsWith('#')) {
            continue;
        }
        try {
            index += 1;
            rules.push({ name: asText(`custom-${index}`), pattern: new RegExp(trimmed, 'gu') });
        } catch {
            continue;
        }
    }
    return rules;
}

export function redactText(input: Text, extra: readonly RedactRule[] = []): Text {
    let out: string = input;
    for (const rule of [...BUILTIN_REDACT_RULES, ...extra]) {
        const mark = redactMark(rule.name);
        const re = new RegExp(rule.pattern.source, rule.pattern.flags);
        out = rule.keepPrefix === true ? out.replace(re, `$1${mark}@`) : out.replace(re, mark);
    }
    return asText(out);
}

export function stripRemoteCredentials(remote: Text): Text {
    const trimmed = remote.trim();
    if (trimmed === '') {
        return asText('');
    }
    const withoutCreds = trimmed.replace(/(https?:\/\/)[^/\s:@]+(?::[^/\s@]*)?@/giu, '$1');
    const queryAt = withoutCreds.indexOf('?');
    return asText(queryAt >= 0 ? withoutCreds.slice(0, queryAt) : withoutCreds);
}

export function redactFact(fact: Fact, extra: readonly RedactRule[] = []): Fact {
    return {
        ...fact,
        text: redactText(fact.text, extra),
        why: fact.why === null ? null : redactText(fact.why, extra),
        ref: fact.ref === null ? null : redactText(fact.ref, extra),
        anchor: fact.anchor === null ? null : redactText(fact.anchor, extra),
    };
}
