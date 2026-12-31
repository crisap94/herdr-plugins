import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { xdgPaths } from '#src/adapters/os/config/paths-xdg.ts';
import { languageSettingOf, messagesFor, recapLanguageOfSetting, type LanguageSource, type Locale, type Messages } from '#src/i18n/index.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { ANY_KIND, DEFAULT_POLICY, screenKindsOf, type Policy } from '#src/recap/domain/policy.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { compactSettingOf, coverageSettingOf, curateSettingOf, deciderSettingOf, judgeSettingOf, keepDaysCountOf, reviewSettingOf, type JobReader } from '#src/recap/domain/job.ts';
import { policyFrom as autocompactPolicyFrom, tuningFrom } from '@stateforge-labs/session-ledger/compaction-timing';
import type { Sizing } from '#src/recap/domain/layout.ts';
import { closedLaneDaysOrDefault, parseClosedLaneDays, tabKeepCountOf } from '#src/recap/domain/retention.ts';
import { herdrEventsFrom } from '#src/recap/domain/herdr-events.ts';
import { parseHandoffRequests } from '#src/recap/domain/handoff-requests.ts';
import { compactNoteOf } from '#src/recap/domain/compact-note.ts';
import { telemetryTagsOf } from '#src/recap/domain/telemetry-tags.ts';
import { CLAUDE_POLICY_ACK_DEFAULT, CLAUDE_POLICY_ACKS, type ClaudePolicyAck } from '#src/recap/domain/claude-policy-ack.ts';
import { parseEndpointProtocol } from '#src/adapters/harness/endpoint.ts';
import { LIBRARY_IDS, ackEnvFor, type LibraryKey } from '#src/adapters/harness/library-constants.ts';
import { parseAgentKind, uncheckedAgentKind, uncheckedRatio, type HarnessKind } from '#src/recap/domain/ids.ts';
import {
    BACKEND_IDS, DEFAULT_PIPELINE, FULL_WRITER_VIEW, HINT_DEFAULT, KEEP_NEWEST_RANGE, NEXT_HOURS_RANGE, RECONCILE_EVERY,
    closeEvidenceOr, countOf, debounceOf, duration, effortOf, environmentName, err, harnessLabels, hintOf, jevFrom, keepNewestOf,
    modelOf, must, nextHoursOf, ok, parseBriefRetention, parseCloseEvidence, parseCount, parseCoverageBy, parseDirectory,
    parseDuration, parseIdleHold, parseNonEmptyText, parsePacing, parsePositiveCount, parseRepairMode, parseText, pipelineOf,
    prunedWriterView, repairModeOr, targetOf, textOf as uncheckedText, windowOf,
    type BackendChoice, type BackendId, type Count, type Directory, type EngineMode, type EnvironmentName, type NonEmptyText,
    type Pacing, type ParseFailure, type PositiveCount, type PrunedWriterView, type Result, type Text,
} from '@stateforge-labs/session-ledger';
import { handoff } from '#src/protocol/exchanges/handoff.ts';
import { type OptIn, type Setting } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { numberIn, type NumberRange } from '#src/recap/domain/number-in.ts';
import type { CompactionSettings, Glow, MemoryMode, Models, SettingGet, SettingName, SettingReader, Settings } from './settings.ts';
import { parseRecapHosts, type RecapHostName } from '#src/ports/recap-host.ts';
import { sessionShareOf } from '#src/ports/session-history.ts';
import { sessionScopesOf } from '#src/ports/session-scopes.ts';


export type SettingsFile = ReadonlyMap<EnvironmentName, Text>;

export const keyOf = (name: SettingName): EnvironmentName => environmentName(must(parseText(name)));

const LOCALE = keyOf('TAB_RECAP_LOCALE');
const RECAP_LANG = keyOf('TAB_RECAP_RECAP_LANG');
const POSIX_LOCALE = [keyOf('LC_ALL'), keyOf('LC_MESSAGES'), keyOf('LANG')];
const LOCALES: readonly Locale[] = ['en', 'es'];
const GLOWS: readonly Glow[] = ['auto', 'on', 'off'];
const NO_VALUE = must(parseText(''));
const HINT = must(parseCount(HINT_DEFAULT));

const positiveOr = (parsed: Result<PositiveCount, ParseFailure>, fallback: PositiveCount): PositiveCount => (parsed.kind === 'ok' ? parsed.value : fallback);
const countOr = (parsed: Result<Count, ParseFailure>, fallback: Count): Count => (parsed.kind === 'ok' ? parsed.value : fallback);
const directoryOr = (parsed: Result<Directory, ParseFailure>, fallback: Directory): Directory => (parsed.kind === 'ok' ? parsed.value : fallback);

export function parseSettingsFile(input: unknown): Result<SettingsFile, ParseFailure> {
    if (typeof input !== 'string') return err({ kind: 'not-a-string' });
    const values = new Map<EnvironmentName, Text>();
    for (const raw of input.split('\n')) {
        const line = raw.trim();
        const eq = line.indexOf('=');
        if (line.startsWith('#') || eq <= 0) continue;
        let value = line.slice(eq + 1).trim();
        const quote = value[0];
        if (value.length >= 2 && (quote === '"' || quote === "'") && value.endsWith(quote)) value = value.slice(1, -1);
        values.set(environmentName(must(parseText(line.slice(0, eq).trim()))), must(parseText(value)));
    }
    return ok(values);
}

const POSITIVE: NumberRange = { min: countOf(Number.MIN_VALUE), max: countOf(Number.MAX_VALUE) };
const KEEP_NEWEST_BOUNDS: NumberRange = { min: countOf(KEEP_NEWEST_RANGE.min), max: countOf(KEEP_NEWEST_RANGE.max) };
const NEXT_HOURS_BOUNDS: NumberRange = { min: countOf(NEXT_HOURS_RANGE.min), max: countOf(NEXT_HOURS_RANGE.max) };
const QUIET_BOUNDS: NumberRange = { min: countOf(10_000), max: countOf(600_000) };
const MAX_WAIT_BOUNDS: NumberRange = { min: countOf(60_000), max: countOf(3_600_000) };

export function localeFrom(setting: Text | undefined, env: SettingReader): Locale {
    const chosen = LOCALES.find((locale) => locale === setting);
    if (chosen !== undefined) return chosen;
    const posix = POSIX_LOCALE.map((key) => env(key)).find((value) => value !== undefined && value !== '') ?? '';
    return posix.toLowerCase().startsWith('es') ? 'es' : 'en';
}

export function backendFrom(raw: Text | undefined): BackendChoice {
    return BACKEND_IDS.find((id) => id === raw) ?? 'auto';
}

export function modelsFrom(read: SettingReader, choice: BackendChoice): Models {
    const modelFor = (id: BackendId): Text => {
        const model = modelOf(id);
        if (model === null) return NO_VALUE;
        const legacy = model.legacyEnv === null ? undefined : read(model.legacyEnv);
        const own = read(environmentName(must(parseText(`TAB_RECAP_MODEL_${id.toUpperCase()}`)))) ?? (legacy === '' ? undefined : legacy);
        return own ?? (choice === id ? read(keyOf('TAB_RECAP_MODEL')) : undefined) ?? NO_VALUE;
    };
    return harnessLabels(modelFor);
}

const sizingFrom = (get: SettingGet): Sizing => ({
    fraction: uncheckedRatio(Math.min(0.6, numberIn(get('TAB_RECAP_WIDTH'), POSITIVE) ?? 0.3)),
    minCols: countOf(numberIn(get('TAB_RECAP_MIN_COLS'), POSITIVE) ?? 36),
    maxCols: countOf(numberIn(get('TAB_RECAP_MAX_COLS'), POSITIVE) ?? 64),
});

const listOf = (raw: Text | undefined): readonly Text[] | undefined => raw?.split(',').flatMap((item) => (item.trim() === '' ? [] : [must(parseText(item.trim()))]));

const policyFrom = (get: SettingGet, screenAgents: readonly HarnessKind[]): Policy => ({
    ...DEFAULT_POLICY,
    kinds: [...new Set([...(listOf(get('TAB_RECAP_AGENTS')) ?? DEFAULT_POLICY.kinds), ...screenAgents.map((agent) => uncheckedText(agent))])],
    minTabCols: countOf(numberIn(get('TAB_RECAP_MIN_TAB_COLS'), POSITIVE) ?? DEFAULT_POLICY.minTabCols),
    giveUpFor: duration(numberIn(get('TAB_RECAP_GIVE_UP_MS'), POSITIVE) ?? DEFAULT_POLICY.giveUpFor),
    closeGrace: duration(numberIn(get('TAB_RECAP_CLOSE_GRACE_MS'), POSITIVE) ?? DEFAULT_POLICY.closeGrace),
    onlyTabs: listOf(get('TAB_RECAP_TABS')) ?? [],
});

const compactionFrom = (get: SettingGet): CompactionSettings => {
    const hint = hintOf(get('TAB_RECAP_COMPACT_HINT'));
    const window = parsePositiveCount(windowOf(get('TAB_RECAP_CONTEXT_WINDOW')));
    return { target: targetOf(get('TAB_RECAP_COMPACT_TARGET')), hint: hint === null ? null : countOr(parseCount(hint), HINT), window: window.kind === 'ok' ? window.value : null };
};

const writerViewFrom = (get: SettingGet): PrunedWriterView => prunedWriterView(
    keepNewestOf(numberIn(get('TAB_RECAP_WRITER_KEEP_NEWEST'), KEEP_NEWEST_BOUNDS, 'whole') ?? KEEP_NEWEST_RANGE.fallback),
    nextHoursOf(numberIn(get('TAB_RECAP_WRITER_NEXT_HOURS'), NEXT_HOURS_BOUNDS, 'whole') ?? NEXT_HOURS_RANGE.fallback),
);

const screenAgentsFrom = (get: SettingGet): readonly HarnessKind[] => screenKindsOf(get('TAB_RECAP_SCREEN_AGENTS')).flatMap((kind) => {
    const parsed = parseAgentKind(kind);
    return parsed.kind === 'ok' ? [parsed.value] : [];
});

const pacingOf = (get: SettingGet): Pacing => parsePacing(get('TAB_RECAP_RUN_PACING')?.trim().toLowerCase() === 'turn' ? 'turn' : 'smart', numberIn(get('TAB_RECAP_RUN_QUIET_MS'), QUIET_BOUNDS, 'whole') ?? 45_000, numberIn(get('TAB_RECAP_RUN_MAX_WAIT_MS'), MAX_WAIT_BOUNDS, 'whole') ?? 1_200_000);

const policyAckOf = (raw: Text | undefined): ClaudePolicyAck => CLAUDE_POLICY_ACKS.find((ack) => ack === raw?.trim().toLowerCase()) ?? CLAUDE_POLICY_ACK_DEFAULT;
const acksOf = (typed: SettingReader): Readonly<Record<LibraryKey, ClaudePolicyAck>> => ({
    claude: policyAckOf(typed(ackEnvFor(LIBRARY_IDS.claude))),
    codex: policyAckOf(typed(ackEnvFor(LIBRARY_IDS.codex))),
    opencode: policyAckOf(typed(ackEnvFor(LIBRARY_IDS.opencode))),
    antigravity: policyAckOf(typed(ackEnvFor(LIBRARY_IDS.antigravity))),
});
const reconcileEveryFrom = (get: SettingGet): PositiveCount => positiveOr(parsePositiveCount(Math.max(1, Math.floor(numberIn(get('TAB_RECAP_RECONCILE_EVERY'), POSITIVE) ?? RECONCILE_EVERY))), must(parsePositiveCount(RECONCILE_EVERY)));

const ENGINE_MODES: readonly EngineMode[] = ['local', 'remote'];
const engineModeFrom = (raw: Text | undefined): EngineMode => ENGINE_MODES.find((mode) => mode === raw?.trim().toLowerCase()) ?? 'local';
const MEMORY_MODES: readonly MemoryMode[] = ['on', 'off'];
const memoryModeFrom = (raw: Text | undefined): MemoryMode => MEMORY_MODES.find((mode) => mode === raw?.trim().toLowerCase()) ?? 'off';
const trimmedOf = (raw: Text | undefined): Text => must(parseText(raw?.trim() ?? ''));
const remoteFrom = (get: SettingGet): Pick<Settings, 'engine' | 'engineUrl' | 'endpointUrl' | 'endpointProtocol' | 'endpointKeyEnv' | 'memory' | 'redactPatterns' | 'hindsightUrl' | 'hindsightKeyEnv'> => ({
    engine: engineModeFrom(get('TAB_RECAP_ENGINE')),
    engineUrl: trimmedOf(get('TAB_RECAP_ENGINE_URL')),
    endpointUrl: trimmedOf(get('TAB_RECAP_ENDPOINT_URL')),
    endpointProtocol: parseEndpointProtocol(get('TAB_RECAP_ENDPOINT_PROTOCOL')),
    endpointKeyEnv: trimmedOf(get('TAB_RECAP_ENDPOINT_KEY_ENV')),
    memory: memoryModeFrom(get('TAB_RECAP_MEMORY')),
    redactPatterns: get('TAB_RECAP_REDACT_PATTERNS') ?? NO_VALUE,
    hindsightUrl: trimmedOf(get('TAB_RECAP_HINDSIGHT_URL')),
    hindsightKeyEnv: trimmedOf(get('TAB_RECAP_HINDSIGHT_KEY_ENV')),
});

const settingsFrom = (typed: SettingReader, env: SettingReader): Settings => {
    const get: SettingGet = (name) => typed(keyOf(name));
    const jobs: JobReader = (key) => typed(environmentName(uncheckedText(key)));
    const writerViewSettings = writerViewFrom(get);
    const screenAgents = screenAgentsFrom(get);
    const backend = backendFrom(get('TAB_RECAP_BACKEND'));
    const locale = localeFrom(get('TAB_RECAP_LOCALE'), env);
    const herdrEvents = herdrEventsFrom(get('TAB_RECAP_HERDR_EVENTS'));
    const recapLanguageSetting = get('TAB_RECAP_RECAP_LANG');
    return {
        locale,
        recapLanguage: must(parseText(recapLanguageOfSetting(recapLanguageSetting === undefined ? undefined : uncheckedText(recapLanguageSetting), locale))),
        backend,
        models: modelsFrom(typed, backend),
        customCommand: get('TAB_RECAP_CUSTOM_CMD') ?? NO_VALUE,
        effort: effortOf(get('TAB_RECAP_EFFORT')),
        pipeline: pipelineOf(get('TAB_RECAP_PIPELINE')) ?? DEFAULT_PIPELINE, writerCloseEvidence: closeEvidenceOr(parseCloseEvidence(get('TAB_RECAP_WRITER_CLOSE_EVIDENCE'))),
        ...(get('TAB_RECAP_WRITER_ANSWER')?.trim().toLowerCase() === 'schema' ? { writerAnswer: 'schema' } : {}),
        recapDebounce: debounceOf(get('TAB_RECAP_RUN_DEBOUNCE_MS')),
        pacing: pacingOf(get),
        reconcileEvery: reconcileEveryFrom(get),
        sizing: sizingFrom(get),
        policy: policyFrom(get, screenAgents),
        screenAgents,
        compaction: compactionFrom(get),
        brief: compactSettingOf(jobs),
        judge: judgeSettingOf(jobs),
        keepInputDays: keepDaysCountOf(get('TAB_RECAP_KEEP_INPUT_DAYS')),
        keepBrief: parseBriefRetention(get('TAB_RECAP_KEEP_BRIEF_DAYS')),
        curator: curateSettingOf(jobs), review: reviewSettingOf(jobs, curateSettingOf(jobs)), curatorRepair: repairModeOr(parseRepairMode(get('TAB_RECAP_CURATOR_REPAIR'))),
        autocompact: autocompactPolicyFrom((key) => typed(environmentName(uncheckedText(key)))),
        tuning: tuningFrom((key) => typed(environmentName(uncheckedText(key)))),
        decider: deciderSettingOf(jobs),
        coverage: parseCoverageBy(get('TAB_RECAP_AUTOCOMPACT_COVERAGE_BY')),
        coverageJob: coverageSettingOf(jobs, deciderSettingOf(jobs)),
        jev: jevFrom((key) => typed(environmentName(uncheckedText(key)))),
        keepDays: tabKeepCountOf(get('TAB_RECAP_KEEP_DAYS')),
        closedLaneDays: closedLaneDaysOrDefault(parseClosedLaneDays(get('TAB_RECAP_CLOSED_LANE_DAYS'))),
        glow: GLOWS.find((choice) => choice === get('TAB_RECAP_GLOW')) ?? 'auto',
        timeoutMs: must(parseDuration(numberIn(get('TAB_RECAP_TIMEOUT_MS'), POSITIVE) ?? 180_000)),
        herdrEvents,
        handoffRequests: parseHandoffRequests(get('TAB_RECAP_HANDOFF_REQUESTS'), herdrEvents),
        holdIdle: parseIdleHold(get('TAB_RECAP_AUTOCOMPACT_HOLD_IDLE')),
        compactNote: compactNoteOf(get('TAB_RECAP_COMPACT_NOTE')),
        writerView: get('TAB_RECAP_WRITER_PRUNE') === 'on' ? writerViewSettings : FULL_WRITER_VIEW,
        writerViewSettings,
        telemetryTags: telemetryTagsOf(get('TAB_RECAP_TELEMETRY_TAGS')),
        claudePolicyAck: policyAckOf(get('TAB_RECAP_CLAUDE_POLICY_ACK')),
        policyAcks: acksOf(typed),
        sessionShare: sessionShareOf(get('TAB_RECAP_SESSION_SHARE')),
        sessionScopes: sessionScopesOf(get('TAB_RECAP_SESSION_SCOPES')),
        ...remoteFrom(get),
    };
};

export interface Config {
    readonly configDirectory: () => Directory;
    readonly stateDirectory: () => Directory;
    readonly guiFrontend: () => Presence;
    readonly guiDirectory: () => Directory;
    readonly remoteGuiDirectory: () => NonEmptyText;
    readonly hostsSetting: (log: (line: Text) => void) => readonly RecapHostName[];
    readonly loadSettings: () => Settings;
    readonly settingReader: () => SettingReader;
    readonly recapLanguageSource: () => LanguageSource;
    readonly herdrEventsPresence: () => Presence;
    readonly switchOn: (setting: OptIn) => Setting;
    readonly screenWanted: (agent: HarnessKind) => Presence;
    readonly messagesOf: () => Messages;
}

export function configOf(env: SettingReader, home: FsPath): Config {
    const defaults = xdgPaths(home);
    const configDirectory = (): Directory => directoryOr(parseDirectory(env(keyOf('HERDR_PLUGIN_CONFIG_DIR'))), must(parseDirectory(defaults.configDir)));
    const stateDirectory = (): Directory => directoryOr(parseDirectory(env(keyOf('TAB_RECAP_STATE')) ?? env(keyOf('HERDR_PLUGIN_STATE_DIR'))), must(parseDirectory(defaults.stateDir)));
    const guiFrontend = (): Presence => (env(keyOf('TAB_RECAP_FRONTEND')) === 'gui' ? 'present' : 'absent');
    const guiDirectory = (): Directory => directoryOr(parseDirectory(env(keyOf('TAB_RECAP_GUI_DIR'))), guiFrontend() === 'present' ? stateDirectory() : must(parseDirectory(join(stateDirectory(), 'desktop'))));
    const remoteGuiDirectory = (): NonEmptyText => must(parseNonEmptyText(env(keyOf('TAB_RECAP_REMOTE_GUI_DIR'))?.trim() || '.local/state/herdr/plugins/tab-recap/desktop/gui'));
    const hostsSetting = (log: (line: Text) => void): readonly RecapHostName[] => {
        const raw = env(keyOf('TAB_RECAP_HOSTS'));
        const chosen = parseRecapHosts(raw);
        if (chosen.kind === 'ok') { if (guiFrontend() === 'present' && chosen.value.includes('terminal')) { log(must(parseText(`TAB_RECAP_FRONTEND=gui is deprecated and ignored: TAB_RECAP_HOSTS=${chosen.value.join(',')} is followed`))); } return chosen.value; }
        if (raw !== undefined) { log(must(parseText(`TAB_RECAP_HOSTS=${raw} is not terminal, desktop or terminal,desktop, so it is ignored`))); }
        if (guiFrontend() === 'present') { log(must(parseText('TAB_RECAP_FRONTEND=gui is deprecated: use TAB_RECAP_HOSTS=desktop'))); return ['desktop']; }
        return ['terminal'];
    };
    const readFile = (): SettingsFile => {
        try {
            const parsed = parseSettingsFile(readFileSync(join(configDirectory(), 'config.env'), 'utf8'));
            return parsed.kind === 'ok' ? parsed.value : new Map();
        } catch {
            return new Map();
        }
    };
    const readerOf = (file: SettingsFile): SettingReader => (key) => (key === LOCALE || key === RECAP_LANG ? file.get(key) ?? env(key) : env(key) ?? file.get(key));
    const settingReader = (): SettingReader => (key) => readerOf(readFile())(key);
    const recapLanguageSource = (): LanguageSource => {
        const file = readFile();
        const setting = file.get(RECAP_LANG) ?? env(RECAP_LANG);
        if (languageSettingOf(setting === undefined ? undefined : uncheckedText(setting)) !== 'ui') return file.has(RECAP_LANG) ? 'settings' : 'environment';
        const locale = file.get(LOCALE) ?? env(LOCALE);
        if (locale === 'en' || locale === 'es') return file.has(LOCALE) ? 'settings' : 'environment';
        return 'system';
    };
    const loadSettings = (): Settings => settingsFrom(readerOf(readFile()), env);
    const herdrEventsPresence = (): Presence => (loadSettings().herdrEvents === 'on' ? 'present' : 'absent');
    const switchOn = (setting: OptIn): Setting => ((setting === handoff.optIn ? loadSettings().handoffRequests === 'on' : herdrEventsFrom(settingReader()(environmentName(uncheckedText(setting)))) === 'on') ? 'on' : 'off');
    const screenWanted = (agent: HarnessKind): Presence => {
        const { screenAgents } = loadSettings();
        return screenAgents.includes(uncheckedAgentKind(ANY_KIND)) || screenAgents.includes(agent) ? 'present' : 'absent';
    };
    const messagesOf = (): Messages => messagesFor(loadSettings().locale);
    return { configDirectory, stateDirectory, guiFrontend, guiDirectory, remoteGuiDirectory, hostsSetting, loadSettings, settingReader, recapLanguageSource, herdrEventsPresence, switchOn, screenWanted, messagesOf };
}
