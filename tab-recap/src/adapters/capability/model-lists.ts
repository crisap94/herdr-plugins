import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, exitCodeOf, must, parseMilliseconds, parseText, textOf, unknown, duration, type Milliseconds, type Text } from '@stateforge-labs/session-ledger';
import type { ModelCache, ModelListFile, ModelLister, ModelListing, ModelLists, ModelPick } from '#src/ports/model-lists.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { writeAtomically } from '../os/atomic-file.ts';
import { run, scrubbedEnv, type ProcessRunner } from '../os/process/control.ts';

export type ModelPicks = readonly ModelPick[];
export type CachedSlugs = readonly Text[];

const picks = (slugs: CachedSlugs): ModelPicks => slugs.map((slug) => ({ slug, name: slug }));

export const CLAUDE_MODELS: readonly ModelPick[] = picks(['haiku', 'sonnet', 'opus', 'fable'].map((word) => textOf(word)));

export const CODEX_FALLBACK: readonly ModelPick[] = picks(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'].map((word) => textOf(word)));

export const OPENCODE_FALLBACK: readonly ModelPick[] = picks(['anthropic/claude-sonnet-4-5', 'anthropic/claude-haiku-4-5', 'openai/gpt-6-sol', 'openai/gpt-6-luna'].map((word) => textOf(word)));

export const FALLBACK_LISTS: ModelLists = { claude: CLAUDE_MODELS, codex: CODEX_FALLBACK, opencode: OPENCODE_FALLBACK };

const LISTED = 'list';
const OPENCODE_FILE = 'opencode-models.json';
const LIST_TIMEOUT_MS = 120_000;
const MODEL_LINE = /^[\w.@-]+\/\S+$/u;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const textAt = (file: FsPath): Text => {
    try {
        return textOf(readFileSync(file, 'utf8'));
    } catch {
        return textOf('');
    }
};

export function parseModelPicks(raw: Text): ModelPicks {
    try {
        const document: unknown = JSON.parse(raw);
        const models = isFields(document) ? document['models'] : null;
        return Array.isArray(models) ? models.flatMap((entry) => {
            const slug = isFields(entry) && typeof entry['slug'] === 'string' ? entry['slug'].trim() : '';
            const name = isFields(entry) && typeof entry['display_name'] === 'string' ? entry['display_name'].trim() : '';
            const shown = isFields(entry) && (entry['visibility'] === undefined || entry['visibility'] === LISTED);
            return slug === '' || !shown ? [] : [{ slug: textOf(slug), name: textOf(name === '' ? slug : name) }];
        }) : [];
    } catch {
        return [];
    }
}

export function parseCachedSlugs(raw: Text): CachedSlugs {
    try {
        const document: unknown = JSON.parse(raw);
        const models = isFields(document) ? document['models'] : null;
        return Array.isArray(models) ? models.flatMap((model) => (typeof model === 'string' && model.trim() !== '' ? [textOf(model.trim())] : [])) : [];
    } catch {
        return [];
    }
}

export function codexModelsAt(file: FsPath): readonly ModelPick[] | null {
    const found = parseModelPicks(textAt(file));
    return found.length === 0 ? null : found;
}

export function codexModelsFile(env: NodeJS.ProcessEnv, home: FsPath): FsPath {
    const given = env['TAB_RECAP_CODEX_MODELS']?.trim() ?? '';
    const codexHome = env['CODEX_HOME']?.trim() ?? '';
    return fsPathOf(given === '' ? join(codexHome === '' ? join(home, '.codex') : codexHome, 'models_cache.json') : given);
}

export const modelLinesOf = (stdout: Text): readonly Text[] => [...new Set(stdout.split('\n').map((line) => line.trim()).filter((line) => MODEL_LINE.test(line)))].map((line) => textOf(line));

export class OpencodeModelLister implements ModelLister {
    private readonly runner: ProcessRunner;
    private readonly workDir: FsPath;
    private readonly timeoutMs: Milliseconds;

    constructor(workDir: FsPath, runner: ProcessRunner = run, timeoutMs: Milliseconds = must(parseMilliseconds(LIST_TIMEOUT_MS))) {
        this.workDir = workDir;
        this.runner = runner;
        this.timeoutMs = timeoutMs;
    }

    async list(): Promise<ModelListing> {
        const ran = await this.runner(fsPathOf('opencode'), [textOf('models')], { input: textOf(''), timeoutMs: this.timeoutMs, cwd: this.workDir, env: scrubbedEnv() });
        if (ran.ending === 'timed-out') {
            return unknown({ why: 'timeout', after: duration(this.timeoutMs) });
        }
        if (ran.code !== 0) {
            return unknown({ why: 'failed', code: exitCodeOf(ran.code), detail: causeOf(must(parseText((ran.stderr || ran.stdout).trim().slice(0, 300)))) });
        }
        return { kind: 'listed', models: modelLinesOf(ran.stdout) };
    }
}

export class OpencodeModelFile implements ModelListFile {
    private readonly path: FsPath;

    constructor(stateDir: FsPath) {
        this.path = fsPathOf(join(stateDir, OPENCODE_FILE));
    }

    read(): ModelCache {
        const found = parseCachedSlugs(textAt(this.path));
        return found.length === 0 ? { kind: 'absent' } : { kind: 'cached', models: found };
    }

    keep(models: readonly Text[]): void {
        writeAtomically(this.path, textOf(`${JSON.stringify({ models })}\n`));
    }
}

export function modelListsAt(codexFile: FsPath, opencode: ModelListFile): ModelLists {
    const cached = opencode.read();
    return {
        claude: CLAUDE_MODELS,
        codex: codexModelsAt(codexFile) ?? CODEX_FALLBACK,
        opencode: cached.kind === 'cached' ? picks(cached.models) : OPENCODE_FALLBACK,
    };
}
