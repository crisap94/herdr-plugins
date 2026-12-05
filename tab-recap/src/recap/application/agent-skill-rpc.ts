import { textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ServedSkill } from '#src/ports/agent-skills.ts';
import { AGENT_SKILLS, type AgentRpcReply } from '#src/wire/agent/contract.ts';
import type { ToolArgs } from './agent-request.ts';

export type SkillAccess = 'served' | 'refused';

export const SKILL_METHODS = ['skills/list', 'skills/get', 'resources/list', 'resources/read', 'resources/templates/list'] as const;

type SkillMethod = (typeof SKILL_METHODS)[number];

const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;

const MARKDOWN = 'text/markdown';

const methodOf = (method: Text): SkillMethod | null => SKILL_METHODS.find((each) => each === method) ?? null;

export const isSkillMethod = (method: Text): Flag => (methodOf(method) === null ? NO : YES);

interface Frontmatter {
    readonly name: Text;
    readonly description: Text;
}

interface SkillFile {
    readonly uri: Text;
    readonly digest: Text;
    readonly size: Count;
}

interface SkillEntry {
    readonly uri: Text;
    readonly frontmatter: Frontmatter;
    readonly resources: readonly SkillFile[];
}

interface Content {
    readonly uri: Text;
    readonly mimeType: typeof MARKDOWN;
    readonly text: Text;
}

interface ResourceLink {
    readonly uri: Text;
    readonly name: Text;
    readonly mimeType: typeof MARKDOWN;
    readonly size: Count;
}

type SkillResult =
    | { readonly skills: readonly SkillEntry[] }
    | { readonly skill: SkillEntry }
    | { readonly contents: readonly Content[] }
    | { readonly resources: readonly ResourceLink[] }
    | { readonly resourceTemplates: readonly never[] };

const complete = (result: SkillResult, access: SkillAccess): AgentRpcReply => ({
    ok: true,
    result: {
        resultType: 'complete',
        ...result,
        ttlMs: access === 'served' ? AGENT_SKILLS.servedTtlMs : AGENT_SKILLS.refusedTtlMs,
        cacheScope: access === 'served' ? 'public' : 'private',
    },
});

const invalid = (message: Text): AgentRpcReply => ({ ok: false, code: INVALID_PARAMS, message });

const entryOf = (skill: ServedSkill): SkillEntry => ({
    uri: skill.uri,
    frontmatter: { name: skill.name, description: skill.description },
    resources: [{ uri: skill.uri, digest: skill.digest, size: skill.size }],
});

const uriOf = (params: ToolArgs): Text | null => (typeof params['uri'] === 'string' ? textOf(params['uri']) : null);

const found = (skills: readonly ServedSkill[], uri: Text | null, access: SkillAccess): ServedSkill | null =>
    access === 'served' ? (skills.find((skill) => skill.uri === uri) ?? null) : null;

function getSkill(skills: readonly ServedSkill[], params: ToolArgs, access: SkillAccess): AgentRpcReply {
    const uri = uriOf(params);
    if (uri === null) {
        return invalid(textOf('skills/get needs the uri of a SKILL.md.'));
    }
    const skill = found(skills, uri, access);
    return skill === null ? invalid(textOf(`No skill is served at ${uri}`)) : complete({ skill: entryOf(skill) }, access);
}

function readResource(skills: readonly ServedSkill[], params: ToolArgs, access: SkillAccess): AgentRpcReply {
    const uri = uriOf(params);
    if (uri === null) {
        return invalid(textOf('resources/read needs a uri.'));
    }
    const skill = found(skills, uri, access);
    return skill === null ? invalid(textOf(`No resource is served at ${uri}`)) : complete({ contents: [{ uri: skill.uri, mimeType: MARKDOWN, text: skill.text }] }, access);
}

export function skillRpc(method: Text, params: ToolArgs, skills: readonly ServedSkill[], access: SkillAccess): AgentRpcReply {
    const served = access === 'served' ? skills : [];
    const known = methodOf(method);
    switch (known) {
        case 'skills/list':
            return complete({ skills: served.map(entryOf) }, access);
        case 'skills/get':
            return getSkill(skills, params, access);
        case 'resources/list':
            return complete({ resources: served.map((skill) => ({ uri: skill.uri, name: skill.name, mimeType: MARKDOWN, size: skill.size })) }, access);
        case 'resources/templates/list':
            return complete({ resourceTemplates: [] }, access);
        case 'resources/read':
            return readResource(skills, params, access);
        case null:
            return { ok: false, code: METHOD_NOT_FOUND, message: textOf('Method not found') };
        default: {
            const exhaustive: never = known;
            return exhaustive;
        }
    }
}
