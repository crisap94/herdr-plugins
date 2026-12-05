import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countOf, textOf } from '@stateforge-labs/session-ledger';
import { feedTextOf, type FeedItem } from '#src/recap/domain/feed.ts';
import { BUNDLED_TEMPLATES, BUNDLED_VALUES, bundledSkills, filled, skillsFrom } from '#src/adapters/agent/skills.ts';
import { CALLER_REFUSALS } from '#src/recap/application/agent-tools.ts';
import { refusalText } from '#src/recap/application/agent-proposal-tools.ts';
import type { ProposalRefusal } from '#src/ports/agent-tools.ts';
import { AGENT_LIMITS, AGENT_SETTING_KEYS, AGENT_SKILLS, AGENT_TOOL_NAMES, type AgentResponse } from '#src/wire/agent/contract.ts';
import { PANE_A, SESSION_A, claim, factIn, worldOf } from './agent-world.ts';

const ROOT = join(import.meta.dirname, '..', '..');
const SKILL_FOLDERS = readdirSync(join(ROOT, 'skills')).toSorted();
const skills = bundledSkills().served();
const world = worldOf({ facts: [factIn(SESSION_A, 'g1', 'goal', 'Ship the cart rewrite')], skills: bundledSkills() });

interface Rpc {
    readonly ok: boolean;
    readonly result?: Record<string, unknown>;
    readonly code?: number;
    readonly message?: string;
}

async function rpc(method: string, params: Record<string, unknown>, pane: string | null = PANE_A, session: string | null = SESSION_A): Promise<Rpc> {
    const reply: AgentResponse = await world.tools.handle({ kind: 'rpc', caller: claim(pane, session), method, params });
    assert.equal(reply.kind, 'rpc');
    return reply;
}

const frontOf = (text: string): Record<string, unknown> => {
    assert.ok(text.startsWith('---\n'), 'a SKILL.md starts with its frontmatter');
    const end = text.indexOf('\n---\n');
    assert.ok(end > 0);
    return Bun.YAML.parse(text.slice(4, end)) as Record<string, unknown>;
};

const shaOf = (text: string): string => `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;

test('the daemon bundles the four skills, each in a folder of its own name, in a stable order', () => {
    assert.deepEqual([...SKILL_FOLDERS], [...AGENT_SKILLS.names].toSorted());
    assert.deepEqual(skills.map((skill) => skill.name).toSorted(), [...SKILL_FOLDERS]);
    assert.deepEqual([...BUNDLED_TEMPLATES.keys()].toSorted(), [...SKILL_FOLDERS]);
});

test('every skill has valid frontmatter whose name is its folder, a description of at most 1024 characters, and a uri that ends with its name and SKILL.md', () => {
    for (const skill of skills) {
        const front = frontOf(skill.text);
        assert.equal(front['name'], skill.name);
        assert.equal(front['description'], skill.description);
        assert.ok(typeof front['description'] === 'string' && front['description'].length > 0 && front['description'].length <= 1024);
        assert.equal(skill.uri, `skill://${skill.name}/SKILL.md`);
    }
});

test('the digest and the size describe the served bytes, each skill is far below the 100 KB limit, and no placeholder is left', () => {
    for (const skill of skills) {
        assert.equal(skill.digest, shaOf(skill.text));
        assert.match(skill.digest, /^sha256:[0-9a-f]{64}$/u);
        assert.equal(skill.size, Buffer.byteLength(skill.text, 'utf8'));
        assert.ok(skill.size < 100_000, `${skill.name} has ${skill.size} bytes`);
        assert.ok(!skill.text.includes('{{') && !skill.text.includes('}}'), `${skill.name} keeps a placeholder`);
    }
});

test('the placeholders carry the limits and the setting keys of this version', () => {
    const memory = skills.find((skill) => skill.name === 'working-memory')?.text ?? '';
    assert.ok(memory.includes(`At most ${AGENT_LIMITS.pendingPerSession} proposals wait`));
    assert.ok(memory.includes(`A proposal has at most ${AGENT_LIMITS.roundsPerProposal} rounds`));
    assert.ok(memory.includes(`${AGENT_LIMITS.reviewsPerHour} proposals in one hour`));
    assert.ok(memory.includes(`up to ${AGENT_LIMITS.verdictWaitMs / 1000} seconds`));
    const trouble = skills.find((skill) => skill.name === 'troubleshoot')?.text ?? '';
    for (const key of Object.values(AGENT_SETTING_KEYS)) {
        assert.ok(trouble.includes(key), `troubleshoot names ${key}`);
        assert.ok(readFileSync(join(ROOT, 'config.example.env'), 'utf8').includes(key), `config.example.env names ${key}`);
    }
});

const demo = (folder: string, body: string, ...values: readonly [string, string][]): ReturnType<typeof skillsFrom> =>
    skillsFrom(new Map([[textOf(folder), textOf(`---\nname: demo\ndescription: x\n---\n${body}\n`)]]), new Map(values.map(([key, value]) => [textOf(key), textOf(value)])));

test('a template that names a placeholder without a value fails, and another value changes the served bytes and the digest', () => {
    assert.throws(() => demo('demo', '{{unknown}}'), /unknown/u);
    const first = demo('demo', '{{pending}}', ['pending', '5']).served()[0];
    const second = demo('demo', '{{pending}}', ['pending', '6']).served()[0];
    assert.notEqual(first?.digest, second?.digest);
    assert.equal(filled(textOf('a {{x}} b'), new Map([[textOf('x'), textOf('1')]])), 'a 1 b');
    assert.ok(BUNDLED_VALUES.size > 5);
});

test('a skill whose folder differs from its frontmatter name is refused', () => {
    assert.throws(() => demo('other', 'text'), /other/u);
    assert.throws(() => skillsFrom(new Map([[textOf('demo'), textOf('no frontmatter')]]), new Map()), /demo/u);
});

const firstWords = (text: string): string => (text.split(/[.:]\s/u)[0] ?? text).split(' ').slice(0, 7).join(' ').replace(/[.,:;()]+$/u, '');

test('troubleshoot quotes the start of every refusal text the tools can return', () => {
    const trouble = skills.find((skill) => skill.name === 'troubleshoot')?.text ?? '';
    const proposal: readonly ProposalRefusal[] = ['no-session', 'unknown-fact', 'fact-closed', 'task-ambiguous', 'no-task', 'too-many-pending', 'too-many-reviews', 'rounds', 'unknown-reply', 'decision-needs-why', 'no-recap-yet', 'review-off'];
    const texts = [...Object.values(CALLER_REFUSALS), ...proposal.map((reason) => refusalText(reason))];
    for (const text of texts) {
        assert.ok(trouble.includes(firstWords(text)), `troubleshoot misses: ${firstWords(text)}`);
    }
    for (const literal of ['tab-recap is not reachable: the recap tools are off or the daemon is not running.', 'tab-recap could not read its notes just now', 'tab-recap has no tool called', 'tab-recap could not understand that request.', 'tab-recap could not answer that request.', 'tab-recap answered with something this relay does not understand.']) {
        assert.ok(trouble.includes(literal), `troubleshoot misses: ${literal}`);
    }
});

test('working-memory shows the shape of every change line the prompt feed writes', () => {
    const memory = skills.find((skill) => skill.name === 'working-memory')?.text ?? '';
    const subject = textOf('Wire the totals');
    const fact = textOf('#a1b2c3');
    const sections = ['needs', 'decisions', 'next', 'now', 'done', 'links', 'rules'] as const;
    const items: readonly FeedItem[] = [
        ...(['accepted', 'rejected', 'asked'] as const).flatMap((verdict) => (['close', 'add'] as const).map((asks): FeedItem => ({ kind: 'verdict', proposal: textOf('#p1a2b3'), asks, subject, verdict, reason: textOf('measured') }))),
        { kind: 'closed', fact, why: 'done', text: subject },
        ...sections.flatMap((section): FeedItem[] => [{ kind: 'added', fact, section, text: subject }, { kind: 'updated', fact, section, text: subject }]),
    ];
    const shownAs = (item: FeedItem, line: string): string => {
        const bare = line.replace(/^- /u, '');
        switch (item.kind) {
            case 'verdict':
                return `was ${bare.split(' was ')[1]?.split(':')[0] ?? ''}`;
            case 'closed':
                return bare.replace('(done)', '(why)').replace(subject, 'text');
            default:
                return `\`${bare.replace(/^(new|updated) /u, '').replace(` #a1b2c3: ${subject}`, '')}\``;
        }
    };
    for (const item of items) {
        const line = feedTextOf([item], countOf(4000))?.split('\n')[1] ?? '';
        assert.ok(memory.includes(shownAs(item, line)), `working-memory misses the change line: ${line}`);
        if (item.kind === 'verdict') {
            assert.ok(memory.includes(`your proposal #p... to ${item.asks} "note"`), `working-memory misses: to ${item.asks} "note"`);
        }
    }
    assert.ok(memory.includes('tab-recap, since your last prompt:'));
    assert.ok(memory.includes('and N more: recap_open lists them'));
});

test('working-memory names every tool, and each tool name of a skill is a real tool', () => {
    const memory = skills.find((skill) => skill.name === 'working-memory')?.text ?? '';
    for (const name of AGENT_TOOL_NAMES) {
        assert.ok(memory.includes(`\`${name}\``), `working-memory names ${name}`);
    }
    for (const skill of skills) {
        for (const named of skill.text.match(/recap_[a-z_]+/gu) ?? []) {
            assert.ok((AGENT_TOOL_NAMES as readonly string[]).includes(named), `${skill.name} names ${named}`);
        }
    }
});

test('catch-up proposes nothing: it names no proposing tool as a step', () => {
    const catchUp = skills.find((skill) => skill.name === 'catch-up')?.text ?? '';
    assert.match(catchUp, /Do not call `recap_propose_close` or `recap_propose_add`/u);
    assert.ok(!/\d\. .*recap_propose/u.test(catchUp));
});

test('skills/list returns the four skills with their frontmatter and one resource each, marked complete, public and with a ttl', async () => {
    const reply = await rpc('skills/list', { '_meta': { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } });
    assert.equal(reply.ok, true);
    const result = reply.result as { resultType: string; skills: { uri: string; frontmatter: { name: string; description: string }; resources: { uri: string; digest: string; size: number }[] }[]; ttlMs: number; cacheScope: string; nextCursor?: string };
    assert.equal(result.resultType, 'complete');
    assert.equal(result.ttlMs, AGENT_SKILLS.servedTtlMs);
    assert.equal(result.cacheScope, 'public');
    assert.ok(!('nextCursor' in result));
    assert.equal(result.skills.length, 4);
    for (const entry of result.skills) {
        const skill = skills.find((each) => each.uri === entry.uri);
        assert.ok(skill !== undefined);
        assert.deepEqual(entry.frontmatter, { name: skill.name, description: skill.description });
        assert.deepEqual(entry.resources, [{ uri: skill.uri, digest: skill.digest, size: skill.size }]);
    }
});

test('skills/get answers one skill by its uri, and resources/read answers the served text as markdown', async () => {
    const uri = 'skill://checkpoint/SKILL.md';
    const got = await rpc('skills/get', { uri });
    const entry = (got.result as { skill: { uri: string }; resultType: string }).skill;
    assert.equal(entry.uri, uri);
    assert.equal((got.result as { resultType: string }).resultType, 'complete');
    const read = await rpc('resources/read', { uri });
    const contents = (read.result as { contents: { uri: string; mimeType: string; text: string }[] }).contents;
    assert.equal(contents.length, 1);
    const [first] = contents;
    assert.ok(first !== undefined);
    assert.equal(first.mimeType, 'text/markdown');
    const served = skills.find((skill) => skill.uri === uri);
    assert.equal(first.text, served?.text);
    assert.equal(shaOf(first.text), served?.digest);
});

test('an unknown uri, a uri that is not a SKILL.md and a missing uri answer -32602', async () => {
    for (const [method, params] of [['skills/get', { uri: 'skill://nothing/SKILL.md' }], ['skills/get', { uri: 'skill://checkpoint/other.md' }], ['skills/get', {}], ['resources/read', { uri: 'skill://nothing/SKILL.md' }], ['resources/read', { uri: 42 }]] as const) {
        const reply = await rpc(method, params);
        assert.equal(reply.ok, false, method);
        assert.equal(reply.code, -32602, method);
    }
});

test('resources/list names the skill files and resources/templates/list is empty; any other method answers -32601', async () => {
    const listed = await rpc('resources/list', {});
    assert.equal((listed.result as { resources: unknown[] }).resources.length, 4);
    const templates = await rpc('resources/templates/list', {});
    assert.deepEqual((templates.result as { resourceTemplates: unknown[] }).resourceTemplates, []);
    const other = await rpc('prompts/list', {});
    assert.deepEqual([other.ok, other.code], [false, -32601]);
});

test('an unresolved caller (no lane, no pane, no session) still gets the four skills, their text and the resource list, all public', async () => {
    for (const [pane, session] of [[null, null], ['w9:p9', 'z-session-9999']] as const) {
        const listed = await rpc('skills/list', {}, pane, session);
        const result = listed.result as { skills: { uri: string }[]; ttlMs: number; cacheScope: string; resultType: string };
        assert.deepEqual(result.skills.map((skill) => skill.uri).toSorted(), skills.map((skill) => skill.uri).toSorted());
        assert.deepEqual([result.resultType, result.ttlMs, result.cacheScope], ['complete', AGENT_SKILLS.servedTtlMs, 'public']);
        const read = await rpc('resources/read', { uri: 'skill://checkpoint/SKILL.md' }, pane, session);
        assert.equal((read.result as { contents: { text: string }[] }).contents[0]?.text, skills.find((skill) => skill.name === 'checkpoint')?.text);
        const resources = await rpc('resources/list', {}, pane, session);
        assert.equal(resources.ok, true);
        assert.equal((resources.result as { resources: unknown[] }).resources.length, 4);
    }
});

test('with the agent tools off the daemon has no skill catalog: skills/list and resources/list are an empty complete list, never an error', async () => {
    const bare = worldOf({ facts: [] });
    const reply = await bare.tools.handle({ kind: 'rpc', caller: claim(PANE_A, SESSION_A), method: 'skills/list', params: {} });
    assert.deepEqual(reply, { kind: 'rpc', ok: true, result: { resultType: 'complete', skills: [], ttlMs: AGENT_SKILLS.servedTtlMs, cacheScope: 'public' } });
    const resources = await bare.tools.handle({ kind: 'rpc', caller: claim(null, null), method: 'resources/list', params: {} });
    assert.deepEqual(resources, { kind: 'rpc', ok: true, result: { resultType: 'complete', resources: [], ttlMs: AGENT_SKILLS.servedTtlMs, cacheScope: 'public' } });
});

const propertyNames = (schema: unknown): string[] => {
    if (typeof schema !== 'object' || schema === null) return [];
    const properties = (schema as { properties?: Record<string, unknown> }).properties ?? {};
    return Object.entries(properties).flatMap(([name, value]) => [name].concat(propertyNames(value)));
};

test('the tool schemas still carry no identity field next to the skills', async () => {
    const listed = await world.tools.handle({ kind: 'list', caller: claim(PANE_A, SESSION_A) });
    assert.ok(listed.kind === 'tools');
    const names = listed.tools.flatMap((tool) => propertyNames(tool.inputSchema));
    assert.ok(names.length > 5);
    assert.deepEqual(names.filter((name) => /session|tab|scope|task|pane|caller|harness/iu.test(name)), []);
});
