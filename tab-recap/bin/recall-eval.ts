import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { countOf, must, parseDirectory, parsePositiveCount, parseText, textOf, type Fact, type Text } from '@stateforge-labs/session-ledger';
import { LIBRARY_IDS, LibraryHarnessPort } from '#src/adapters/harness/library.ts';
import { checkedOut, type RefusedOut } from '#src/adapters/eval/out-dir.ts';
import { RecallFiles, appendResume, latestRun, openRun, resumable, writeRunFile, yamlOf, RUN_FILES, type Differs, type Resumable, type RunFolder, type RunParams } from '#src/adapters/eval/run-files.ts';
import { cutsIn, hashesOf, pickedCuts } from '#src/adapters/eval/cut-source.ts';
import { replayOfCut } from '#src/adapters/eval/cut-replay.ts';
import { Labeller, LABELLER } from '#src/adapters/experiment/labeller.ts';
import { recallMarkdown, recallRow } from '#src/eval/agent/recall-report.ts';
import { runRecall, type RecallParams, type RecallRun } from '#src/eval/agent/recall-run.ts';
import type { Cut } from '#src/eval/agent/recall-types.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import type { HarnessChoice } from '#src/ports/harness.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import { TOOL_CALL_LIMIT } from '#src/eval/agent/tool-loop.ts';
import { realRecallWorld } from './eval-real.ts';
import { choiceOf, RECALL_USAGE, recallOptionsOf, type RecallOptions } from './eval-arguments.ts';
import type { RecallWorld } from './eval-world.ts';

const SLOTS = countOf(4);
const SUBJECT_TIMEOUT = uncheckedMilliseconds(10 * 60_000);

interface Chosen {
    readonly options: RecallOptions;
    readonly subject: HarnessChoice;
    readonly judge: HarnessChoice;
    readonly out: ReturnType<typeof checkedOut> & { readonly kind: 'allowed' };
    readonly root: Text;
}

const say = (world: RecallWorld, line: string): void => { world.print(textOf(line)); };

const stampOf = (world: RecallWorld, options: RecallOptions): Text => must(parseText(`${new Date(world.clock.now()).toISOString().replaceAll(/\D/gu, '').slice(0, 14)}-s${options.seed}${options.smoke ? '-smoke' : ''}`));

function refusal(world: RecallWorld, refused: RefusedOut): number {
    say(world, `tab-recap: 2 - --out ${refused.out} is inside the ${refused.place}: choose a folder outside the transcripts, the plugin state and the repository`);
    return 2;
}

function chosenOf(argv: readonly string[], world: RecallWorld): Chosen | number {
    const options = recallOptionsOf(argv);
    if ('problem' in options) {
        say(world, `tab-recap: 2 - ${options.problem}\n${RECALL_USAGE}`);
        return 2;
    }
    const [subject, judge] = [choiceOf(options.subject, null), choiceOf(options.judge ?? '', LABELLER)];
    if (subject === null || judge === null) {
        say(world, `tab-recap: 2 - --subject and --judge take <model>:<effort>\n${RECALL_USAGE}`);
        return 2;
    }
    const root = must(parseText(options.root ?? join(world.home, '.claude', 'projects')));
    const out = checkedOut(must(parseFsPath(resolve(options.out))), { transcripts: must(parseFsPath(root)), state: world.state, repository: world.repository });
    return out.kind === 'refused' ? refusal(world, out) : { options, subject, judge, out, root };
}

const CUT_IDS = 'cut_ids';

function parametersOf(chosen: Chosen, cuts: readonly Cut[]): RunParams {
    const { options } = chosen;
    return {
        root: chosen.root, days: options.days, cuts: options.cuts, questions: options.questions, repeats: options.repeats, subject: `${chosen.subject.model}:${chosen.subject.effort}`,
        judge: `${chosen.judge.model}:${chosen.judge.effort}`, seed: options.seed, merge_turns: options.mergeTurns, smoke: options.smoke, [CUT_IDS]: cuts.map((cut) => cut.id),
    };
}

const differing = (verdict: Differs): string => (verdict.param === CUT_IDS
    ? `the transcripts give other cuts than the run holds: the run has ${verdict.recorded}, this command has ${verdict.wanted}`
    : `the parameter ${verdict.param} differs: the run has ${verdict.recorded}, this command has ${verdict.wanted}`);

function mixed(world: RecallWorld, folder: RunFolder, verdict: Resumable): number | null {
    if (verdict.kind === 'same') return null;
    const why = verdict.kind === 'unrecorded' ? 'it recorded no parameters' : differing(verdict);
    say(world, `tab-recap: 2 - --resume: the newest run ${folder.id} is not this run: ${why}. Repeat its parameters, or run without --resume`);
    return 2;
}

function provenance(world: RecallWorld, folder: RunFolder, argv: readonly string[], chosen: Chosen, cuts: readonly Cut[]): void {
    const { options } = chosen;
    const sources = hashesOf(cuts);
    writeRunFile(folder, RUN_FILES.run, yamlOf({
        id: folder.id, kind: 'recall', commit: world.commit, command: `bun bin/recall-eval.ts ${argv.join(' ')}`, started: new Date(world.clock.now()).toISOString(),
        models: { labeller: `${LABELLER.model}:${LABELLER.effort}`, subject: `${chosen.subject.model}:${chosen.subject.effort}`, judge: `${chosen.judge.model}:${chosen.judge.effort}`, writer: world.writerIn(must(parseDirectory(folder.scratch))).backend },
        params: parametersOf(chosen, cuts), seed: options.seed, smoke: options.smoke, cuts: cuts.length, questions: options.questions, repeats: options.repeats, merge_turns: options.mergeTurns, arms: ['A', 'B', 'C'], tool_call_limit: TOOL_CALL_LIMIT, restore_bytes: HOOK_LIMITS.contextBytes,
        corpus_sha256: createHash('sha256').update(sources.map((each) => each.sha256).join('\n')).digest('hex'), sources,
    }));
}

function replayFor(world: RecallWorld, folder: RunFolder, options: RecallOptions): (cut: Cut) => Promise<readonly Fact[]> {
    return replayOfCut({
        scratch: folder.scratch, writerIn: world.writerIn, enumeratorIn: world.enumeratorIn, ...(world.pipeline === undefined ? {} : { pipeline: world.pipeline }), mergeTurns: must(parsePositiveCount(options.mergeTurns)),
        language: world.language, repos: world.repos, mint: world.mint, log: world.log,
    });
}

function paramsOf(options: RecallOptions): RecallParams {
    return { seed: countOf(options.seed), questions: countOf(options.questions), repeats: countOf(options.repeats), slots: SLOTS };
}

function finish(world: RecallWorld, folder: RunFolder, run: RecallRun): void {
    writeRunFile(folder, RUN_FILES.reportText, recallMarkdown(run));
    writeRunFile(folder, RUN_FILES.reportData, textOf(`${JSON.stringify(recallRow(run), null, 2)}\n`));
    say(world, `${recallMarkdown(run)}\nrun folder: ${folder.dir}`);
}

export async function recallEvalCommand(argv: readonly string[], world: RecallWorld): Promise<number> {
    const chosen = chosenOf(argv, world);
    if (typeof chosen === 'number') return chosen;
    const { options } = chosen;
    const cuts = pickedCuts(cutsIn(chosen.root, countOf(options.days)), countOf(options.cuts), countOf(options.seed));
    if (cuts.length === 0) {
        say(world, `tab-recap: 3 - no compaction cut in the transcripts of the last ${options.days} days under ${chosen.root}`);
        return 3;
    }
    const previous = options.resume ? latestRun(chosen.out.out) : null;
    const refusedResume = previous === null ? null : mixed(world, previous, resumable(previous, parametersOf(chosen, cuts)));
    if (refusedResume !== null) return refusedResume;
    const folder = previous ?? openRun(chosen.out.out, stampOf(world, options));
    if (previous === null) provenance(world, folder, argv, chosen, cuts);
    else appendResume(folder, { at: new Date(world.clock.now()).toISOString(), commit: world.commit, command: `bun bin/recall-eval.ts ${argv.join(' ')}` });
    const labeller = new Labeller(world.runtime, SLOTS, world.log);
    const judge = new Labeller(world.runtime, SLOTS, world.log, chosen.judge);
    const port = new LibraryHarnessPort(world.runtime, LIBRARY_IDS.claude, SUBJECT_TIMEOUT, undefined, world.acknowledgement);
    const run = await runRecall(cuts, paramsOf(options), {
        labeller, judge, subject: { port, settings: chosen.subject }, replay: replayFor(world, folder, options), journal: new RecallFiles(folder), clock: world.clock, log: world.log,
    });
    finish(world, folder, run);
    return 0;
}

if (import.meta.main) {
    process.exitCode = await recallEvalCommand(process.argv.slice(2), await realRecallWorld());
}
