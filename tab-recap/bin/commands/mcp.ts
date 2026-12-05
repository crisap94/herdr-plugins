import { installMcp, relayScriptPath, uninstallMcp, type McpResult } from '#src/adapters/agent/install.ts';
import { settingGetter, stateDirectory } from '#src/daemon/config.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';

const WORD = 'mcp';
const SWITCH = 'TAB_RECAP_AGENT_TOOLS';
const NEEDS_SWITCH = 'install';
const SLOT_FILE = new URL('../../src/daemon/slots/agent.ts', import.meta.url);
const OK = 0;
const REFUSED = 1;
const USAGE = 2;
const NOT_COVERED = 3;

const ACTIONS: Readonly<Record<string, (stateDir: FsPath) => McpResult>> = {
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
    console.error('tab-recap: 2 — usage: tab-recap mcp install|uninstall');
    return USAGE;
}

function report(word: string, result: McpResult): number {
    if (result.kind === 'refused') {
        console.error(`tab-recap: 1 — mcp ${word}: ${result.why}: ${result.detail}`);
        return REFUSED;
    }
    console.log(`tab-recap: mcp ${word}: ${result.changed === YES ? 'done' : 'nothing to change'} (${relayScriptPath(stateFolder())})`);
    return OK;
}

export async function run(args: readonly string[]): Promise<number> {
    const [word, ...rest] = args;
    const action = word === undefined || !Object.hasOwn(ACTIONS, word) ? undefined : ACTIONS[word];
    if (word === undefined || action === undefined || rest.length > 0) return usage();
    if (word === NEEDS_SWITCH && !(await switchedOn())) {
        console.error(`tab-recap: 3 — ${WORD}: not available`);
        return NOT_COVERED;
    }
    return report(word, action(stateFolder()));
}
