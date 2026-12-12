import { homedir } from 'node:os';
import { catalogFor } from '#src/i18n/index.ts';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { fallbackReason } from '#src/wire/api/index.ts';
import type { ApiAnswer, ApiClient, SettingsJson, SettingsSavedJson } from '#src/wire/api/index.ts';
import { connect, locationsOf, systemConnectIo } from '../../bin/api/connect.ts';
import type { Connection } from '../../bin/api/connect.ts';
import { rawSettingsFrom } from '#src/daemon/desktop-settings-model.ts';
import type { SettingGet } from '#src/daemon/settings.ts';
import { countOf, type Count } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { parseText, textOf, type EnvironmentName, type Text } from '@stateforge-labs/session-ledger';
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
import { FIELDS } from '#src/recap/application/setup-state.ts';
import type { Draft, FieldId, Locks } from '#src/recap/application/setup-state.ts';
import type { Effect, SaveEffect, Setup, TestEffect } from '#src/recap/application/setup-keys.ts';
import { coloured } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import { BACKEND_IDS, environmentName, harnessLabels } from '@stateforge-labs/session-ledger';
import { setupFooterLine, setupLines } from '#src/recap/render/setup.ts';
import { isUnknown } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { join } from 'node:path';
import { createRuntime } from '@stateforge-labs/harness-adapters/runtime';
import { stripVTControlCharacters } from 'node:util';
import type { Style } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import type { PaneIo } from '#src/pane/pane-io.ts';

const GUTTER = 2;
const SAVE_TIMEOUT_MS = 5000;
const CLOSING_KEYS: ReadonlySet<string> = new Set(['\u001b', '\u0003']);
const TITLE = 'tab-recap:setup';
const NO_VERSION = '0.0.0';

export type Connecting = () => Promise<Connection | null>;

export interface SettingsLink {
    readonly client: ApiClient;
    readonly listed: SettingsJson;
}
const TINY: RecapRequest = {
    language: must(parseText('en')), previousLanguage: must(parseText('en')),
    input: {
        scope: { id: must(parseText('test')), now: must(parseInstant(Date.now())), zone: must(parseText('UTC')) },
        agents: [{ id: must(parseText('a1')), kind: must(parseAgentKind('test')), label: must(parseText('')), key: must(parsePaneId('test')), source: 'transcript', cwd: null, repo: null, branch: null, files: [] }],
        tasks: [], ledgers: [{ task: null, facts: [] }], notes: [],
        transcripts: [{ agent: must(parseText('a1')), entries: [{ role: 'user', text: textOf('say hello') }] }],
    },
};

export async function linkOf(connecting: Connecting): Promise<SettingsLink | null> {
    const connection = await connecting();
    if (connection === null || fallbackReason(null, connection.health, 'settings', codeVersion() ?? NO_VERSION) !== null) {
        return null;
    }
    const listed = await connection.client.call<SettingsJson>('settings.get', {});
    return listed.kind === 'ok' ? { client: connection.client, listed: listed.body } : null;
}

function locksFromLink(listed: SettingsJson): Locks {
    const locks: Partial<Record<FieldId, EnvironmentName>> = {};
    for (const setting of listed.results) {
        const field = FIELDS.find((each) => each === (setting.id.startsWith('model.') ? 'model' : setting.id));
        if (field !== undefined && setting.isLocked && locks[field] === undefined) {
            locks[field] = environmentName(textOf(setting.env));
        }
    }
    return locks;
}

function settingsFromLink(config: Config, listed: SettingsJson): Pick<Draft, 'backend' | 'models'> {
    const local = config.loadSettings();
    const harness = listed.results.find((each) => each.id === 'harness')?.value;
    const models = Object.fromEntries(BACKEND_IDS.map((id) => [id, textOf(listed.results.find((each) => each.id === `model.${id}`)?.value ?? local.models[id])]));
    return { backend: BACKEND_IDS.find((id) => id === harness) ?? (harness === 'auto' ? 'auto' : local.backend), models: { ...local.models, ...models } };
}

function patchOf(values: ReadonlyMap<EnvironmentName, Text>, listed: SettingsJson): ReadonlyMap<Text, Text> | null {
    const pairs = [...values].map(([env, value]) => ({ id: listed.results.find((each) => each.env === env)?.id, value }));
    return pairs.every((pair) => pair.id !== undefined) ? new Map(pairs.flatMap((pair) => (pair.id === undefined ? [] : [[textOf(pair.id), pair.value] as const]))) : null;
}

class SetupPane {
    private readonly style: Style;
    private readonly reset: string;
    private readonly tab: string;
    private readonly fleet: HerdrFleetPorts;
    private state: Setup;

    private readonly io: PaneIo;
    private readonly config: Config;
    private readonly link: SettingsLink | null;
    private saving = false;

    constructor(io: PaneIo, config: Config, link: SettingsLink | null) {
        this.io = io;
        this.config = config;
        this.link = link;
        this.fleet = new HerdrFleetPorts(textOf(config.stateDirectory()));
        this.style = styleFor(io.out);
        this.reset = this.style === coloured ? RESET_SGR : '';
        this.tab = io.env['TAB_RECAP_TAB'] ?? '';
        const get: SettingGet = link === null ? settingGetOf(config) : (name) => { const found = link.listed.results.find((each) => each.env === name); return found === undefined ? undefined : textOf(found.value); };
        this.state = initial(
            draftFrom(link === null ? config.loadSettings() : settingsFromLink(config, link.listed), rawSettingsFrom(get)),
            link === null ? locksOf(environmentOf(io.env)) : locksFromLink(link.listed),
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

    private readonly catalog = (): ReturnType<typeof catalogFor> => catalogFor(this.messages().locale);

    draw = (): void => {
        const [columns, rows] = this.size();
        const width = Math.max(10, columns - GUTTER);
        const lines = setupLines(this.state, this.catalog(), countOf(width), this.style);
        const room = Math.max(3, rows) - 1;
        const focus = Math.max(0, lines.findIndex((line) => stripVTControlCharacters(line).startsWith('▸')));
        const scroll = Math.max(0, Math.min(focus - Math.floor(room / 3), lines.length - room));
        const shown: string[] = lines.slice(scroll, scroll + room);
        while (shown.length < room) {
            shown.push('');
        }
        shown.push(setupFooterLine(this.state, this.catalog(), countOf(width), this.style));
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

    private failureOf(answer: ApiAnswer<SettingsSavedJson>): Text | null {
        if (answer.kind === 'down') {
            return this.catalog().setup.daemonSilent;
        }
        if (answer.kind === 'refused') {
            return textOf(answer.body.message);
        }
        const { rejected } = answer.body;
        return rejected.length === 0 ? null : textOf(rejected.map((each) => `${each.id} ${each.why}`).join(', '));
    }

    private async saveOver(effect: SaveEffect, link: SettingsLink): Promise<void> {
        this.saving = true;
        const body = patchOf(effect.values, link.listed);
        const answer = body === null ? null : await link.client.call<SettingsSavedJson>('settings.update', {}, { body: Object.fromEntries(body), timeoutMs: SAVE_TIMEOUT_MS });
        this.saving = false;
        const failure = answer === null ? this.catalog().setup.settingUnknown : this.failureOf(answer);
        if (answer !== null && answer.kind === 'down' && answer.why === 'no-daemon') {
            this.save(effect);
        } else {
            this.state = saved(this.state, failure, failure === null ? effect.language : 'kept');
        }
        this.draw();
    }

    private perform(effect: Effect): void {
        if (effect.kind === 'close') {
            this.io.exit(0);
        }
        if (effect.kind === 'save') {
            if (this.link === null) {
                this.save(effect);
            } else {
                void this.saveOver(effect, this.link);
            }
        } else {
            void this.runTest(effect);
        }
    }

    onKey(key: Text): void {
        if (this.saving) {
            if (CLOSING_KEYS.has(key)) {
                this.io.exit(0);
            }
            return;
        }
        const stepped = step(this.state, key);
        this.state = stepped.state;
        stepped.effects.forEach((effect) => { this.perform(effect); });
        this.draw();
    }
}

export function runSetup(io: PaneIo, config: Config, connecting: Connecting = () => connect(systemConnectIo(locationsOf(io.env, homedir())))): void {
    io.out.write(`${SCREEN_ON}${TITLE_OSC}${TITLE}${BEL}`);
    io.process.on('exit', () => { io.out.write(SCREEN_OFF); });
    io.process.on('SIGTERM', () => { io.exit(0); });
    io.process.on('SIGINT', () => { io.exit(0); });
    io.process.on('uncaughtException', (error) => { io.err.write(`${String(error)}\n`); io.exit(1); });
    void begin(io, config, connecting);
}

async function begin(io: PaneIo, config: Config, connecting: Connecting): Promise<void> {
    const pane = new SetupPane(io, config, await linkOf(connecting));
    io.out.on('resize', pane.draw);
    if (io.input.isTTY) {
        io.input.setRawMode(true);
        io.input.setEncoding('utf8');
        io.input.on('data', (key) => { pane.onKey(textOf(String(key))); });
    }
    pane.draw();
    void pane.available();
}
