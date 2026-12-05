import { createHash } from 'node:crypto';
import { countOf, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { AgentSkills, ServedSkill } from '#src/ports/agent-skills.ts';
import { AGENT_LIMITS, AGENT_SETTING_KEYS, AGENT_SKILLS } from '#src/wire/agent/contract.ts';
import catchUp from '../../../skills/catch-up/SKILL.md' with { type: 'text' };
import checkpoint from '../../../skills/checkpoint/SKILL.md' with { type: 'text' };
import troubleshoot from '../../../skills/troubleshoot/SKILL.md' with { type: 'text' };
import workingMemory from '../../../skills/working-memory/SKILL.md' with { type: 'text' };

export type PlaceholderValues = ReadonlyMap<Text, Text>;

export type SkillTemplates = ReadonlyMap<Text, Text>;

const LEFT_OPEN = /\{\{[A-Za-z]*\}\}/u;
const FRONT = /^---\n([\s\S]*?)\n---\n/u;
const NAME_LINE = /^name: (.+)$/mu;
const DESCRIPTION_LINE = /^description: (.+)$/mu;

const entry = (key: Text, value: Text | Count): [Text, Text] => [key, textOf(String(value))];

export const BUNDLED_TEMPLATES: SkillTemplates = new Map([
    entry(textOf('working-memory'), textOf(workingMemory)),
    entry(textOf('checkpoint'), textOf(checkpoint)),
    entry(textOf('catch-up'), textOf(catchUp)),
    entry(textOf('troubleshoot'), textOf(troubleshoot)),
]);

export const BUNDLED_VALUES: PlaceholderValues = new Map([
    entry(textOf('rounds'), countOf(AGENT_LIMITS.roundsPerProposal)),
    entry(textOf('pending'), countOf(AGENT_LIMITS.pendingPerSession)),
    entry(textOf('reviewsPerHour'), countOf(AGENT_LIMITS.reviewsPerHour)),
    entry(textOf('verdictWaitSeconds'), countOf(AGENT_LIMITS.verdictWaitMs / 1000)),
    entry(textOf('argumentChars'), countOf(AGENT_LIMITS.argumentChars)),
    entry(textOf('agentToolsKey'), textOf(AGENT_SETTING_KEYS.tools)),
    entry(textOf('reviewByKey'), textOf(AGENT_SETTING_KEYS.reviewBy)),
    entry(textOf('reviewModelKey'), textOf(AGENT_SETTING_KEYS.reviewModel)),
    entry(textOf('reviewEffortKey'), textOf(AGENT_SETTING_KEYS.reviewEffort)),
    entry(textOf('feedKey'), textOf(AGENT_SETTING_KEYS.feed)),
    entry(textOf('restoreKey'), textOf(AGENT_SETTING_KEYS.restore)),
]);

export function filled(template: Text, values: PlaceholderValues): Text {
    let text = template;
    for (const [key, value] of values) {
        text = textOf(text.replaceAll(`{{${key}}}`, value));
    }
    const left = LEFT_OPEN.exec(text);
    if (left !== null) {
        throw new Error(`skill text names the placeholder ${left[0]} and no value fills it`);
    }
    return text;
}

function servedOf(folder: Text, template: Text, values: PlaceholderValues): ServedSkill {
    const text = filled(template, values);
    const head = FRONT.exec(text)?.[1] ?? '';
    const name = NAME_LINE.exec(head)?.[1];
    const description = DESCRIPTION_LINE.exec(head)?.[1];
    if (name !== folder || description === undefined) {
        throw new Error(`skill ${folder} needs a frontmatter with name ${folder} and a description`);
    }
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength > AGENT_SKILLS.maxFileBytes) {
        throw new Error(`skill ${folder} is larger than ${AGENT_SKILLS.maxFileBytes} bytes`);
    }
    return {
        name: textOf(name),
        uri: textOf(`${AGENT_SKILLS.uriScheme}${name}/${AGENT_SKILLS.entryFile}`),
        description: textOf(description),
        text,
        digest: textOf(`sha256:${createHash('sha256').update(bytes).digest('hex')}`),
        size: countOf(bytes.byteLength),
    };
}

export function skillsFrom(templates: SkillTemplates, values: PlaceholderValues): AgentSkills {
    const all = [...templates].map(([folder, template]) => servedOf(folder, template, values));
    return { served: (): readonly ServedSkill[] => all };
}

export const bundledSkills = (): AgentSkills => skillsFrom(BUNDLED_TEMPLATES, BUNDLED_VALUES);
