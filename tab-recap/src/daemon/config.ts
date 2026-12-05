import { homedir } from 'node:os';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parseText, type NonEmptyText, type Result, type ParseFailure, type Text } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { HarnessKind } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { Messages, LanguageSource } from '#src/i18n/index.ts';
import { capabilityOf } from '#src/recap/domain/lane-tokens.ts';
import type { TokenValue } from '@stateforge-labs/herdr-sdk/pane-tokens';
import type { SettingGet, SettingName, SettingReader, Settings } from './settings.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { configOf, type Config, parseSettingsFile, localeFrom, backendFrom, modelsFrom, keyOf } from './config-of.ts';

export type { SettingsFile } from './config-of.ts';
export { BACKEND_IDS } from '@stateforge-labs/session-ledger';
export type { BackendChoice, BackendId } from '@stateforge-labs/session-ledger';
export type { CompactionSettings, Glow, Models, SettingGet, SettingReader, Settings } from './settings.ts';
export { parseSettingsFile, localeFrom, backendFrom, modelsFrom };

const textOf = (parsed: Result<Text, ParseFailure>): Text | undefined => (parsed.kind === 'ok' ? parsed.value : undefined);

export type { Config };

export const environmentOf = (env: Readonly<NodeJS.ProcessEnv>): SettingReader => (key) => {
    const value = env[key];
    return value === undefined || value === '' ? undefined : textOf(parseText(value));
};

export const environmentReader: SettingReader = environmentOf(process.env);

export const systemConfig = (): Config => configOf(environmentReader, fsPathOf(process.env['HOME'] ?? homedir()));

const system = systemConfig;

export const settingGetOf = (config: Config): SettingGet => {
    const read = config.settingReader();
    return (name: SettingName) => read(keyOf(name));
};

export const herdrEventsPresence = (): Presence => system().herdrEventsPresence();
export const advertisedCapability = (): TokenValue => capabilityOf(system().switchOn);
export const screenWanted = (agent: HarnessKind): Presence => system().screenWanted(agent);
export const configDirectory = (): Directory => system().configDirectory();
export const stateDirectory = (): Directory => system().stateDirectory();
export const guiFrontend = (): Presence => system().guiFrontend();
export const guiDirectory = (): Directory => system().guiDirectory();
export const remoteGuiDirectory = (): NonEmptyText => system().remoteGuiDirectory();
export const hostsSetting = (log: (line: Text) => void): readonly RecapHostName[] => system().hostsSetting(log);
export const messagesOf = (): Messages => system().messagesOf();
export const settingReader = (): SettingReader => system().settingReader();
export const recapLanguageSource = (): LanguageSource => system().recapLanguageSource();
export const loadSettings = (): Settings => system().loadSettings();

export const settingGetter = (): SettingGet => settingGetOf(system());
