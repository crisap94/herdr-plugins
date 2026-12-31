import { AGENT_HARNESSES, installMcp, parseAgentHarness, relayScriptPath, uninstallMcp, type AgentHarness, type McpResult } from '#src/adapters/agent/install.ts';
import { settingGetter, stateDirectory } from '#src/daemon/config.ts';
import { must, parseText } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';

const WORD = 'mcp';
const SWITCH = 'TAB_RECAP_AGENT_TOOLS';
const OFF_OK = 'uninstall';
const HARNESS_FLAG = '--harness';
const SLOT_FILE = new URL('../../src/daemon/slots/agent.ts', import.meta.url);
const OK = 0;
const REFUSED = 1;
const USAGE = 2;
const NOT_COVERED = 3;

const ACTIONS: Readonly<Record<string, (stateDir: FsPath, harness: AgentHarness) => McpResult>> = {
    install: installMcp,
    uninstall: uninstallMcp,
};

function stateFolder(): FsPath {
    return must(parseFsPath(stateDirectory()));
}

async function switchedOn(): Promise<boolean> {
    const value = settingGetter()(SWITCH);
    if (value === 'on' || value === 'off') return value === 'on';
    try {
        const loaded: unknown = await import(SLOT_FILE.href);
        return typeof loaded === 'object' && loaded !== null && 'defaultOn' in loaded && loaded.defaultOn === 'on';
    } catch {
        return false;
    }
}

function usage(): number {
    console.error(`tab-recap: 2 — usage: tab-recap mcp install|uninstall [--harness ${AGENT_HARNESSES.join('|')}]`);
    return USAGE;
}

const HARNESS_PREFIX = `${HARNESS_FLAG}=`;

function parseHarness(rest: readonly string[]): AgentHarness | null {
    if (rest.length === 0) return AGENT_HARNESSES[0];
    if (rest.length === 1 && rest[0] !== undefined && rest[0].startsWith(HARNESS_PREFIX)) {
        return parseAgentHarness(must(parseText(rest[0].slice(HARNESS_PREFIX.length))));
    }
    if (rest.length === 2 && rest[0] === HARNESS_FLAG && rest[1] !== undefined) {
        return parseAgentHarness(must(parseText(rest[1])));
    }
    return null;
}

function report(word: string, harness: AgentHarness, result: McpResult): number {
    if (result.kind === 'refused') {
        console.error(`tab-recap: 1 — mcp ${word}: ${result.why}: ${result.detail}`);
        return REFUSED;
    }
    console.log(`tab-recap: mcp ${word}: ${result.changed === YES ? 'done' : 'nothing to change'} (${relayScriptPath(stateFolder(), harness)})`);
    return OK;
}

export async function run(args: readonly string[]): Promise<number> {
    const [word, ...rest] = args;
    if (word !== OFF_OK && !(await switchedOn())) {
        console.error(`tab-recap: 3 — ${WORD}: not available`);
        return NOT_COVERED;
    }
    const action = word === undefined || !Object.hasOwn(ACTIONS, word) ? undefined : ACTIONS[word];
    const harness = parseHarness(rest);
    if (word === undefined || action === undefined || harness === null) return usage();
    return report(word, harness, action(stateFolder(), harness));
}
