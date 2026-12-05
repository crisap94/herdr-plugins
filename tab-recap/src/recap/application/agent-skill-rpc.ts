import { textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { ServedSkill } from '#src/ports/agent-skills.ts';
import { AGENT_SKILLS, type AgentRpcReply } from '#src/wire/agent/contract.ts';
import type { ToolArgs } from './agent-request.ts';

const SKILL_METHODS = ['skills/list', 'skills/get', 'resources/list', 'resources/read', 'resources/templates/list'] as const;

type SkillMethod = (typeof SKILL_METHODS)[number];

const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;

const MARKDOWN = 'text/markdown';

const methodOf = (method: Text): SkillMethod | null => SKILL_METHODS.find((each) => each === method) ?? null;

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

const complete = (result: SkillResult): AgentRpcReply => ({
    ok: true,
    result: {
        resultType: 'complete',
        ...result,
        ttlMs: AGENT_SKILLS.servedTtlMs,
        cacheScope: 'public',
    },
});

const invalid = (message: Text): AgentRpcReply => ({ ok: false, code: INVALID_PARAMS, message });

const entryOf = (skill: ServedSkill): SkillEntry => ({
    uri: skill.uri,
    frontmatter: { name: skill.name, description: skill.description },
    resources: [{ uri: skill.uri, digest: skill.digest, size: skill.size }],
});

const uriOf = (params: ToolArgs): Text | null => (typeof params['uri'] === 'string' ? textOf(params['uri']) : null);

const found = (skills: readonly ServedSkill[], uri: Text): ServedSkill | null => skills.find((skill) => skill.uri === uri) ?? null;

function getSkill(skills: readonly ServedSkill[], params: ToolArgs): AgentRpcReply {
    const uri = uriOf(params);
    if (uri === null) {
        return invalid(textOf('skills/get needs the uri of a SKILL.md.'));
    }
    const skill = found(skills, uri);
    return skill === null ? invalid(textOf(`No skill is served at ${uri}`)) : complete({ skill: entryOf(skill) });
}

function readResource(skills: readonly ServedSkill[], params: ToolArgs): AgentRpcReply {
    const uri = uriOf(params);
    if (uri === null) {
        return invalid(textOf('resources/read needs a uri.'));
    }
    const skill = found(skills, uri);
    return skill === null ? invalid(textOf(`No resource is served at ${uri}`)) : complete({ contents: [{ uri: skill.uri, mimeType: MARKDOWN, text: skill.text }] });
}

export function skillRpc(method: Text, params: ToolArgs, skills: readonly ServedSkill[]): AgentRpcReply {
    const known = methodOf(method);
    switch (known) {
        case 'skills/list':
            return complete({ skills: skills.map(entryOf) });
        case 'skills/get':
            return getSkill(skills, params);
        case 'resources/list':
            return complete({ resources: skills.map((skill) => ({ uri: skill.uri, name: skill.name, mimeType: MARKDOWN, size: skill.size })) });
        case 'resources/templates/list':
            return complete({ resourceTemplates: [] });
        case 'resources/read':
            return readResource(skills, params);
        case null:
            return { ok: false, code: METHOD_NOT_FOUND, message: textOf('Method not found') };
        default: {
            const exhaustive: never = known;
            return exhaustive;
        }
    }
}
