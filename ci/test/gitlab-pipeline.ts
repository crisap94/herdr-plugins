import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

declare const Bun: Readonly<{ YAML: Readonly<{ parse(text: string): unknown }> }>;

export const repository = join(dirname(new URL(import.meta.url).pathname), '..', '..');
export const CI_TEXT = readFileSync(join(repository, '.gitlab-ci.yml'), 'utf8');

export type Env = Readonly<Record<string, string>>;
export type Matrix = Readonly<Record<string, readonly string[]>>;
export type Rule = Readonly<{ if?: string; when?: string; changes?: readonly string[]; exists?: readonly string[] }>;
export type Need = string | Readonly<{ job: string; optional?: boolean; artifacts?: boolean; parallel?: Readonly<{ matrix?: readonly Matrix[] }> }>;
export type PipelineJob = Readonly<{
    stage?: string;
    extends?: string | readonly string[];
    script?: readonly string[];
    rules?: readonly Rule[];
    needs?: readonly Need[];
    interruptible?: boolean;
    allow_failure?: unknown;
    timeout?: string;
    resource_group?: string;
    parallel?: number | Readonly<{ matrix?: readonly Matrix[] }>;
}>;
export type Pipeline = Readonly<{ stages: readonly string[]; templates: ReadonlyMap<string, PipelineJob>; jobs: ReadonlyMap<string, PipelineJob> }>;

const GLOBAL_KEYS: ReadonlySet<string> = new Set(['include', 'variables', 'default', 'workflow', 'stages']);

function parentsOf(job: PipelineJob): readonly string[] {
    if (job.extends === undefined) return [];
    return typeof job.extends === 'string' ? [job.extends] : job.extends;
}

function isJobBody(name: string, body: unknown): body is PipelineJob {
    return !GLOBAL_KEYS.has(name) && typeof body === 'object' && body !== null && !Array.isArray(body);
}

function parse(): Pipeline {
    const parsed = Bun.YAML.parse(CI_TEXT) as Readonly<Record<string, unknown>>;
    assert.equal(typeof parsed, 'object', '.gitlab-ci.yml does not parse to a mapping');
    const raw = new Map<string, PipelineJob>();
    for (const [name, body] of Object.entries(parsed)) {
        if (isJobBody(name, body)) raw.set(name, body);
    }
    const resolved = (name: string): PipelineJob => {
        const own = raw.get(name);
        assert.ok(own !== undefined, `no job or template ${name}`);
        return Object.assign({}, ...parentsOf(own).map((parent) => resolved(parent)), own) as PipelineJob;
    };
    const templates = new Map([...raw].filter(([name]) => name.startsWith('.')));
    const jobs = new Map<string, PipelineJob>();
    for (const name of raw.keys()) {
        if (name.startsWith('.')) continue;
        const job = resolved(name);
        if (job.script !== undefined || job.stage !== undefined) jobs.set(name, job);
    }
    return { stages: (parsed['stages'] ?? []) as readonly string[], templates, jobs };
}

const PIPELINE = parse();

export function pipeline(): Pipeline {
    return PIPELINE;
}

export function needName(need: Need): string {
    return typeof need === 'string' ? need : need.job;
}

export function globToRegExp(glob: string): RegExp {
    let source = '';
    for (let index = 0; index < glob.length; index += 1) {
        const rest = glob.slice(index);
        if (rest.startsWith('**/')) {
            source += '(?:.*/)?';
            index += 2;
        } else if (rest.startsWith('**')) {
            source += '.*';
            index += 1;
        } else if (rest.startsWith('*')) source += '[^/]*';
        else source += (glob[index] ?? '').replace(/[.+?^${}()|[\]\\]/gu, '\\$&');
    }
    return new RegExp(`^${source}$`, 'u');
}

function atomHolds(atom: string, env: Env): boolean {
    const text = atom.trim();
    const compared = /^\$(\w+) (==|!=) (?:"([^"]*)"|\$(\w+))$/u.exec(text);
    if (compared !== null) {
        const right = compared[4] === undefined ? compared[3] : env[compared[4]];
        return (env[compared[1] ?? ''] === right) === (compared[2] === '==');
    }
    const matched = /^\$(\w+) =~ \/((?:\\.|[^/\\])*)\/$/u.exec(text);
    if (matched !== null) return new RegExp((matched[2] ?? '').replaceAll('\\/', '/'), 'u').test(env[matched[1] ?? ''] ?? '');
    const bare = /^\$(\w+)$/u.exec(text);
    assert.ok(bare !== null, `the rule evaluator does not understand: ${text}`);
    return (env[bare[1] ?? ''] ?? '') !== '';
}

function conditionHolds(expression: string, env: Env): boolean {
    return expression.split(' || ').some((alternative) => alternative.split(' && ').every((atom) => atomHolds(atom, env)));
}

function ruleMatches(rule: Rule, env: Env, files: readonly string[]): boolean {
    assert.equal(rule.exists, undefined, 'the rule evaluator does not understand exists:');
    if (rule.if !== undefined && !conditionHolds(rule.if, env)) return false;
    if (rule.changes !== undefined && !rule.changes.some((glob) => files.some((file) => globToRegExp(glob).test(file)))) return false;
    return true;
}

export function runs(job: PipelineJob, env: Env, files: readonly string[] = []): boolean {
    if (job.rules === undefined) return true;
    const first = job.rules.find((rule) => ruleMatches(rule, env, files));
    return first !== undefined && first.when !== 'never';
}

export function jobsThatRun(env: Env, files: readonly string[] = []): readonly string[] {
    return [...PIPELINE.jobs]
        .filter(([, job]) => runs(job, env, files))
        .map(([name]) => name)
        .toSorted();
}
