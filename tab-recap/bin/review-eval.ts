import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { countOf, must, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { checkedOut, type RefusedOut } from '#src/adapters/eval/out-dir.ts';
import { append, openRun, pathIn, RUN_FILES, writeRunFile, yamlOf, type RunFolder } from '#src/adapters/eval/run-files.ts';
import { LIBRARY_IDS, LibraryHarnessPort } from '#src/adapters/harness/library.ts';
import { HarnessReviewer } from '#src/adapters/job/proposal-reviewer.ts';
import { corpusOf, type ReviewCase } from '#src/eval/agent/review-corpus.ts';
import { outcomeRow, reviewMarkdown, reviewRow, reviewTally, scoreRow } from '#src/eval/agent/review-report.ts';
import { labelOf, runReview, type Reviewing, type ReviewOutcome } from '#src/eval/agent/review-run.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import { REVIEW_USAGE, SMOKE_CASES, SMOKE_CONFIGS, reviewOptionsOf, type ReviewOptions } from './eval-arguments.ts';
import { realWorld } from './eval-real.ts';
import type { EvalWorld } from './eval-world.ts';

const SLOTS = countOf(4);
const TIMEOUT = uncheckedMilliseconds(10 * 60_000);

const say = (world: EvalWorld, line: string): void => { world.print(textOf(line)); };

function refusal(world: EvalWorld, refused: RefusedOut): number {
    say(world, `tab-recap: 2 - --out ${refused.out} is inside the ${refused.place}: choose a folder outside the transcripts, the plugin state and the repository`);
    return 2;
}

function reviewingsOf(world: EvalWorld, options: ReviewOptions): readonly Reviewing[] {
    const all = options.models.flatMap((model) => options.efforts.map((effort) => ({ model: textOf(model), effort })));
    const chosen = options.smoke ? all.slice(0, SMOKE_CONFIGS) : all;
    return chosen.map((config) => ({
        config: { label: labelOf(config.model, config.effort), model: config.model, effort: config.effort },
        reviewer: new HarnessReviewer(new LibraryHarnessPort(world.runtime, LIBRARY_IDS.codex, TIMEOUT), { model: config.model, effort: config.effort }),
    }));
}

function provenance(world: EvalWorld, folder: RunFolder, argv: readonly string[], options: ReviewOptions, parts: { readonly sha256: Text; readonly configs: readonly Reviewing[]; readonly cases: number }): void {
    writeRunFile(folder, RUN_FILES.run, yamlOf({
        id: folder.id, kind: 'review', commit: world.commit, command: `bun bin/review-eval.ts ${argv.join(' ')}`, started: new Date(world.clock.now()).toISOString(),
        params: { corpus_sha256: parts.sha256, models: options.models, efforts: options.efforts, repeats: options.repeats, smoke: options.smoke },
        models: parts.configs.map((each) => each.config.label), repeats: options.repeats, smoke: options.smoke, cases: parts.cases, corpus: options.corpus, corpus_sha256: parts.sha256,
    }));
}

function journal(folder: RunFolder, cases: readonly ReviewCase[]): (outcome: ReviewOutcome) => void {
    for (const each of cases) append(pathIn(folder, RUN_FILES.items), { id: each.id, label: each.label, gold: each.gold });
    return (outcome) => {
        append(pathIn(folder, RUN_FILES.answers), outcomeRow(outcome));
        append(pathIn(folder, RUN_FILES.scores), scoreRow(outcome));
    };
}

export async function reviewEvalCommand(argv: readonly string[], world: EvalWorld): Promise<number> {
    const options = reviewOptionsOf(argv);
    if ('problem' in options) {
        say(world, `tab-recap: 2 - ${options.problem}\n${REVIEW_USAGE}`);
        return 2;
    }
    const out = checkedOut(must(parseFsPath(resolve(options.out))), { transcripts: must(parseFsPath(join(world.home, '.claude', 'projects'))), state: world.state, repository: world.repository });
    if (out.kind === 'refused') return refusal(world, out);
    const raw = readFileSync(options.corpus);
    const corpus = corpusOf(raw.toString('utf8').split('\n').map((line) => textOf(line)), world.mint);
    if (corpus.kind === 'refused') {
        say(world, `tab-recap: 3 - ${options.corpus} line ${corpus.line}: ${corpus.why}`);
        return 3;
    }
    const cases = options.smoke ? corpus.cases.slice(0, SMOKE_CASES) : corpus.cases;
    const folder = openRun(out.out, must(parseText(`${new Date(world.clock.now()).toISOString().replaceAll(/\D/gu, '').slice(0, 14)}-review${options.smoke ? '-smoke' : ''}`)));
    const configs = reviewingsOf(world, options);
    provenance(world, folder, argv, options, { sha256: textOf(createHash('sha256').update(raw).digest('hex')), configs, cases: cases.length });
    const outcomes = await runReview({ configs, cases, repeats: countOf(options.repeats), slots: SLOTS }, world.clock, journal(folder, cases));
    const tally = reviewTally(outcomes);
    writeRunFile(folder, RUN_FILES.reportText, reviewMarkdown(tally));
    writeRunFile(folder, RUN_FILES.reportData, textOf(`${JSON.stringify(reviewRow(tally), null, 2)}\n`));
    say(world, `${reviewMarkdown(tally)}\nrun folder: ${folder.dir}`);
    return 0;
}

if (import.meta.main) {
    process.exitCode = await reviewEvalCommand(process.argv.slice(2), realWorld());
}
