import { catalogFor } from '#src/i18n/index.ts';
import { countOf, type Count } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parseInstant } from '@stateforge-labs/session-ledger';
import { parseAgentKind, parsePaneId, uncheckedAgentKind, parseTabId } from '#src/recap/domain/ids.ts';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { setValues } from '#src/adapters/os/config/file.ts';
import { notReadyLine, openCliStore } from '#src/daemon/cli-store.ts';
import { modelListsNow } from '#src/daemon/model-lists.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import { styleFor } from '#src/adapters/os/terminal-style.ts';
import { BEL, FRAME_END, FRAME_HOME, LINE_END, RESET_SGR, SCREEN_OFF, SCREEN_ON, TITLE_OSC } from '#src/adapters/os/tui.ts';
import type { RecapRequest } from '@stateforge-labs/session-ledger';
import { availableIn, intersect, summarizerFor } from '#src/daemon/backends.ts';
import { environmentOf, localeFrom, settingGetOf, parseSettingsFile, type Config } from '#src/daemon/config.ts';
import { requestRewrites } from '#src/recap/application/setup-changes.ts';
import { messagesFor } from '#src/i18n/index.ts';
import { draftFrom, initial, locksOf, saved, step, tested, withAvailable } from '#src/recap/application/setup-keys.ts';
import type { Effect, SaveEffect, Setup, TestEffect } from '#src/recap/application/setup-keys.ts';
import { coloured } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import { harnessLabels } from '@stateforge-labs/session-ledger';
import { setupFooterLine, setupLines } from '#src/recap/render/setup.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { join } from 'node:path';
import { createRuntime } from '@stateforge-labs/harness-adapters/runtime';
import { stripVTControlCharacters } from 'node:util';
import type { Style } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import type { PaneIo } from '#src/pane/pane-io.ts';

const GUTTER = 2;
const TITLE = 'tab-recap:setup';
const TINY: RecapRequest = {
    language: must(parseText('en')), previousLanguage: must(parseText('en')),
    input: {
        scope: { id: must(parseText('test')), now: must(parseInstant(Date.now())), zone: must(parseText('UTC')) },
        agents: [{ id: must(parseText('a1')), kind: must(parseAgentKind('test')), label: must(parseText('')), key: must(parsePaneId('test')), source: 'transcript', cwd: null, repo: null, branch: null, files: [] }],
        tasks: [], ledgers: [{ task: null, facts: [] }], notes: [],
        transcripts: [{ agent: must(parseText('a1')), entries: [{ role: 'user', text: textOf('say hello') }] }],
    },
};


class SetupPane {
    private readonly style: Style;
    private readonly reset: string;
    private readonly tab: string;
    private readonly fleet: HerdrFleetPorts;
    private state: Setup;

    private readonly io: PaneIo;
    private readonly config: Config;

    constructor(io: PaneIo, config: Config) {
        this.io = io;
        this.config = config;
        this.fleet = new HerdrFleetPorts(textOf(config.stateDirectory()));
        this.style = styleFor(io.out);
        this.reset = this.style === coloured ? RESET_SGR : '';
        this.tab = io.env['TAB_RECAP_TAB'] ?? '';
        const get = settingGetOf(config);
        const settings = config.loadSettings();
        this.state = initial(
            draftFrom(settings, { locale: get('TAB_RECAP_LOCALE'), recapLanguage: get('TAB_RECAP_RECAP_LANG'), screenAgents: get('TAB_RECAP_SCREEN_AGENTS'), gitNote: get('TAB_RECAP_GIT_NOTE'), telemetryTags: get('TAB_RECAP_TELEMETRY_TAGS'), effort: get('TAB_RECAP_EFFORT'), compactTarget: get('TAB_RECAP_COMPACT_TARGET'), compactHint: get('TAB_RECAP_COMPACT_HINT'), contextWindow: get('TAB_RECAP_CONTEXT_WINDOW'), compactBy: get('TAB_RECAP_COMPACT_BY'), compactModel: get('TAB_RECAP_COMPACT_MODEL'), compactEffort: get('TAB_RECAP_COMPACT_EFFORT'), judgeBy: get('TAB_RECAP_JUDGE_BY'), judgeModel: get('TAB_RECAP_JUDGE_MODEL'), judgeEffort: get('TAB_RECAP_JUDGE_EFFORT'), curateBy: get('TAB_RECAP_CURATE_BY'), curateModel: get('TAB_RECAP_CURATE_MODEL'), curateEffort: get('TAB_RECAP_CURATE_EFFORT'), autocompact: get('TAB_RECAP_AUTOCOMPACT'), autocompactAt: get('TAB_RECAP_AUTOCOMPACT_AT'), autocompactStyle: get('TAB_RECAP_AUTOCOMPACT_STYLE'), autocompactMissed: get('TAB_RECAP_AUTOCOMPACT_MISSED_FACTS'), decideBy: get('TAB_RECAP_AUTOCOMPACT_BY'), decideModel: get('TAB_RECAP_AUTOCOMPACT_MODEL'), decideEffort: get('TAB_RECAP_AUTOCOMPACT_EFFORT'), herdrEvents: get('TAB_RECAP_HERDR_EVENTS'), compactNote: get('TAB_RECAP_COMPACT_NOTE') }),
            locksOf(environmentOf(io.env)),
            modelListsNow(fsPathOf(config.stateDirectory()), io.env),
        );
    }

    private messages(): ReturnType<typeof messagesFor> {
        return messagesFor(localeFrom(textOf(this.state.draft.locale), environmentOf(this.io.env)));
    }

    private size(): readonly [Count, Count] {
        const { out } = this.io;
        try {
            const [columns, rows] = out.getWindowSize();
            return [countOf(columns), countOf(rows)];
        } catch {
            return [countOf(out.columns || 40), countOf(out.rows || 24)];
        }
    }

    draw = (): void => {
        const [columns, rows] = this.size();
        const width = Math.max(10, columns - GUTTER);
        const catalog = catalogFor(this.messages().locale);
        const lines = setupLines(this.state, catalog, countOf(width), this.style);
        const room = Math.max(3, rows) - 1;
        const focus = Math.max(0, lines.findIndex((line) => stripVTControlCharacters(line).startsWith('▸')));
        const scroll = Math.max(0, Math.min(focus - Math.floor(room / 3), lines.length - room));
        const shown: string[] = lines.slice(scroll, scroll + room);
        while (shown.length < room) {
            shown.push('');
        }
        shown.push(setupFooterLine(this.state, catalog, countOf(width), this.style));
        this.io.out.write(`${FRAME_HOME}${shown.map((line) => ` ${line}${this.reset}${LINE_END}`).join('\r\n')}${FRAME_END}`);
    };

    async available(): Promise<void> {
        const found = intersect(await this.fleet.available(), await new PathHarnessDirectory(AUTO_PATH_KINDS).available());
        this.state = withAvailable(this.state, isUnknown(found) ? [] : found.ids);
        this.draw();
    }

    private async runTest(effect: TestEffect): Promise<void> {
        const { draft, available: ids } = effect;
        const summarizer = summarizerFor({ ...this.config.loadSettings(), backend: draft.backend, models: harnessLabels((id) => textOf(draft.models[id])), effort: draft.effort }, availableIn(ids.map(uncheckedAgentKind)), must(parseDirectory(join(this.config.stateDirectory(), 'summarizer'))), createRuntime());
        const began = Date.now();
        try {
            const written = await summarizer.write(TINY);
            this.state = tested(this.state, written.kind === 'written'
                ? { kind: 'ok', seconds: countOf((Date.now() - began) / 1000), costUsd: written.costUsd }
                : { kind: 'failed', why: textOf(saying(written.why)) });
        } catch (error) {
            this.state = tested(this.state, { kind: 'failed', why: textOf(error instanceof Error ? error.message : String(error)) });
        }
        this.draw();
    }

    private save(effect: SaveEffect): void {
        const { values, language } = effect;
        try {
            setValues(fsPathOf(join(this.config.configDirectory(), 'config.env')), values, parseSettingsFile);
            if (language === 'changed') {
                const store = openCliStore(this.config);
                if (store.kind !== 'ready') {
                    throw new Error(notReadyLine(store, this.messages()));
                }
                requestRewrites(this.tab === '' ? null : must(parseTabId(this.tab)), store);
            }
            this.state = saved(this.state, null, language);
        } catch (error) {
            this.state = saved(this.state, textOf(error instanceof Error ? error.message : String(error)), 'kept');
        }
    }

    private perform(effect: Effect): void {
        if (effect.kind === 'close') {
            this.io.exit(0);
        }
        if (effect.kind === 'save') {
            this.save(effect);
        } else {
            void this.runTest(effect);
        }
    }

    onKey(key: Text): void {
        const stepped = step(this.state, key);
        this.state = stepped.state;
        stepped.effects.forEach((effect) => { this.perform(effect); });
        this.draw();
    }
}

export function runSetup(io: PaneIo, config: Config): void {
    const pane = new SetupPane(io, config);
    io.out.write(`${SCREEN_ON}${TITLE_OSC}${TITLE}${BEL}`);
    io.process.on('exit', () => { io.out.write(SCREEN_OFF); });
    io.process.on('SIGTERM', () => { io.exit(0); });
    io.process.on('SIGINT', () => { io.exit(0); });
    io.process.on('uncaughtException', (error) => { io.err.write(`${String(error)}\n`); io.exit(1); });
    io.out.on('resize', pane.draw);
    if (io.input.isTTY) {
        io.input.setRawMode(true);
        io.input.setEncoding('utf8');
        io.input.on('data', (key) => { pane.onKey(textOf(String(key))); });
    }
    pane.draw();
    void pane.available();
}
