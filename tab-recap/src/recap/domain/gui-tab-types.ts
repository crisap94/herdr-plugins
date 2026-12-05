import { err, ok, type Result } from '@stateforge-labs/session-ledger';
import type { Count } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import { isFields } from './fields.ts';
import { parseAgentKind, parsePaneId } from './ids.ts';
import { parseNonEmptyText, parseText } from '@stateforge-labs/session-ledger';
import type { HarnessKind, SessionKey, ScopeId } from './ids.ts';
import type { ParseFailure } from '@stateforge-labs/session-ledger';
import { isGuiGroup } from './gui-tab-parts.ts';
import type { GuiBreak, GuiCompaction, GuiContext, GuiCut, GuiFact, GuiGit, GuiGroup, GuiNote, GuiRegions, GuiSession, GuiStory, GuiTimelineRow, GuiVersions, GuiWeb, Flag, GuiLocale } from './gui-tab-parts.ts';
import type { NonEmptyText, Text } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';

export const GUI_TAB_VERSION = 2;
export const GUI_TAB_V1 = 1;

export type GuiWriting = 'writing' | 'resting';

export interface GuiSectionsV1 {
    readonly goal: Text;
    readonly now: readonly Text[];
    readonly needs: readonly Text[];
    readonly done: readonly Text[];
    readonly decisions: readonly Text[];
    readonly next: readonly Text[];
    readonly links: readonly Text[];
}

export interface GuiSections extends GuiSectionsV1 {
    readonly rules: readonly Text[];
}

export interface GuiTaskV1 {
    readonly id: NonEmptyText;
    readonly name: Text;
    readonly sections: GuiSectionsV1;
    readonly markdown: Text;
}

export interface GuiTask extends GuiTaskV1 {
    readonly sections: GuiSections;
    readonly facts: readonly GuiFact[];
    readonly regions: GuiRegions;
    readonly timeline: readonly GuiTimelineRow[];
    readonly story: GuiStory | null;
    readonly curating: Flag;
    readonly needsWaitedMs: readonly Count[];
}

export interface GuiLaneV1 {
    readonly pane: SessionKey;
    readonly agent: HarnessKind;
    readonly status: NonEmptyText;
    readonly title: Text | null;
    readonly cwd: Directory | null;
    readonly lastPrompt: Text | null;
    readonly branch: Text | null;
    readonly contextPercent: Count | null;
    readonly since: Instant | null;
}

export interface GuiLane extends GuiLaneV1 {
    readonly heading: Text;
    readonly fromScreen: Flag;
    readonly context: GuiContext | null;
    readonly compaction: GuiCompaction;
    readonly notes: readonly GuiNote[];
    readonly git: GuiGit | null;
    readonly web: GuiWeb | null;
    readonly machine?: Text | null;
}

export interface GuiTabV1 {
    readonly version: typeof GUI_TAB_V1;
    readonly tab: ScopeId;
    readonly name: NonEmptyText;
    readonly status: NonEmptyText;
    readonly at: Instant;
    readonly recapAt: Instant | null;
    readonly writing: GuiWriting;
    readonly error: Text | null;
    readonly lanes: readonly GuiLaneV1[];
    readonly tasks: readonly GuiTaskV1[];
}

export interface GuiTab extends Omit<GuiTabV1, 'version' | 'lanes' | 'tasks'> {
    readonly version: typeof GUI_TAB_VERSION;
    readonly lanes: readonly GuiLane[];
    readonly tasks: readonly GuiTask[];
    readonly locale: GuiLocale;
    readonly zone: Text;
    readonly compactHint: Count | null;
    readonly backend: Text | null;
    readonly versions: GuiVersions;
    readonly warnings: readonly Text[];
    readonly claudeRecaps: readonly Text[];
    readonly groups: readonly GuiGroup[];
    readonly breaks: readonly GuiBreak[];
    readonly session: GuiSession | null;
    readonly cuts: readonly GuiCut[];
}

export type GuiVersion = typeof GUI_TAB_V1 | typeof GUI_TAB_VERSION;

export function parseGuiVersion(input: unknown): Result<GuiVersion, ParseFailure> {
    const found = isFields(input) ? input['version'] : undefined;
    if (found === GUI_TAB_V1) { return ok(GUI_TAB_V1); }
    return found === GUI_TAB_VERSION ? ok(GUI_TAB_VERSION) : err({ kind: 'out-of-range' });
}

export function parseGuiWriting(input: unknown): Result<GuiWriting, ParseFailure> {
    return input === 'writing' || input === 'resting' ? ok(input) : err({ kind: 'out-of-range' });
}

const WRITINGS: ReadonlySet<unknown> = new Set(['writing', 'resting']);
const LOCALES: ReadonlySet<unknown> = new Set(['en', 'es']);

function isLaneCore(input: unknown): input is GuiLaneV1 {
    return isFields(input) && parsePaneId(input['pane']).kind === 'ok' && parseAgentKind(input['agent']).kind === 'ok' && parseNonEmptyText(input['status']).kind === 'ok'
        && (input['title'] === null || parseText(input['title']).kind === 'ok');
}

export function isGuiLane(input: unknown): input is GuiLane {
    return isLaneCore(input) && isFields(input) && parseText(input['heading']).kind === 'ok' && isFields(input['compaction']) && Array.isArray(input['notes'])
        && (input['machine'] === undefined || input['machine'] === null || parseText(input['machine']).kind === 'ok');
}

export function isGuiTask(input: unknown): input is GuiTask {
    return isFields(input) && parseNonEmptyText(input['id']).kind === 'ok' && parseText(input['name']).kind === 'ok' && parseText(input['markdown']).kind === 'ok'
        && isFields(input['sections']) && isFields(input['regions']) && Array.isArray(input['facts']) && Array.isArray(input['timeline']) && Array.isArray(input['needsWaitedMs']);
}

function hasTabHead(input: unknown): input is GuiTabV1 {
    return isFields(input) && parseNonEmptyText(input['tab']).kind === 'ok' && parseNonEmptyText(input['name']).kind === 'ok' && parseNonEmptyText(input['status']).kind === 'ok'
        && typeof input['at'] === 'number' && WRITINGS.has(input['writing']) && (input['recapAt'] === null || typeof input['recapAt'] === 'number')
        && (input['error'] === null || typeof input['error'] === 'string');
}

function hasTabBody(input: unknown): input is GuiTab {
    return isFields(input) && input['version'] === GUI_TAB_VERSION && LOCALES.has(input['locale']) && typeof input['zone'] === 'string' && isFields(input['versions'])
        && (input['session'] === null || isFields(input['session']))
        && [input['warnings'], input['claudeRecaps'], input['breaks'], input['cuts']].every((each) => Array.isArray(each) && each.every((item) => item !== undefined));
}

function hasTabParts(input: unknown): input is GuiTab {
    return isFields(input) && Array.isArray(input['lanes']) && input['lanes'].every(isGuiLane) && Array.isArray(input['tasks']) && input['tasks'].every(isGuiTask)
        && Array.isArray(input['groups']) && input['groups'].every(isGuiGroup);
}

export function parseGuiTab(input: unknown): Result<GuiTab, ParseFailure> {
    return hasTabHead(input) && hasTabBody(input) && hasTabParts(input) ? ok(input) : err({ kind: 'not-a-row' });
}
