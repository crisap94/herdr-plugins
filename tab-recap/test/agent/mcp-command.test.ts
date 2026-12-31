import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { AGENT_HARNESSES, antigravityMcpPath, opencodeMcpPath, registeredCommandOf, relayCommandOf, swapMcpCommands, type CommandFailed, type McpCommands, type RegisteredAnswer } from '#src/adapters/agent/install.ts';
import { renderRelayScript } from '#src/adapters/agent/relay-script.ts';
import { apiSocketPath } from '#src/wire/paths.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { runCli } from '#test/support/cli-in-process.ts';

interface FakeClaude extends McpCommands {
    readonly calls: string[];
    registeredNow: boolean;
    command: Text;
    unreachable: boolean;
}

const failure = (): CommandFailed => ({ kind: 'failed', detail: textOf('claude did not run: not found') });

function fakeClaude(): FakeClaude {
    const calls: string[] = [];
    const claude: FakeClaude = {
        calls,
        registeredNow: false,
        command: textOf(''),
        unreachable: false,
        registered: (): RegisteredAnswer => {
            calls.push('get');
            return claude.unreachable ? failure() : { kind: 'known', registered: claude.registeredNow ? YES : NO, command: claude.command };
        },
        add: (script) => {
            calls.push(`add ${script}`);
            if (claude.unreachable) return failure();
            claude.registeredNow = true;
            claude.command = relayCommandOf(script);
            return { kind: 'ok' };
        },
        remove: () => {
            calls.push('remove');
            if (claude.unreachable) return failure();
            claude.registeredNow = false;
            claude.command = textOf('');
            return { kind: 'ok' };
        },
    };
    return claude;
}

async function mcp(args: readonly string[], state: string, key = 'on'): Promise<{ status: number; out: string; err: string }> {
    const done = await runCli(['mcp', ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: state, HERDR_PLUGIN_CONFIG_DIR: state, TAB_RECAP_STATE: state, TAB_RECAP_LOCALE: 'en', TAB_RECAP_AGENT_TOOLS: key } });
    return { status: done.status, out: done.stdout, err: done.stderr };
}

async function inWorld(body: (state: string, claude: FakeClaude) => Promise<void>): Promise<void> {
    const state = mkdtempSync(join(tmpdir(), 'tab-recap-mcp-'));
    const claude = fakeClaude();
    const restore = swapMcpCommands(claude);
    try {
        await body(state, claude);
    } finally {
        restore();
        rmSync(state, { recursive: true, force: true });
    }
}

test('install writes the relay 0600 in the state folder, registers it once and is idempotent', async () => {
    await inWorld(async (state, claude) => {
        const script = join(state, 'agent-mcp-claude.mjs');
        const first = await mcp(['install'], state);
        assert.equal(first.status, 0, first.err);
        assert.match(first.out, /mcp install: done/);
        assert.equal(statSync(script).mode & 0o777, 0o600);
        assert.equal(readFileSync(script, 'utf8'), renderRelayScript(fsPathOf(apiSocketPath(state)), 'claude'));
        assert.deepEqual(claude.calls, ['get', `add ${script}`]);
        const second = await mcp(['install'], state);
        assert.equal(second.status, 0, second.err);
        assert.match(second.out, /mcp install: nothing to change/);
        assert.deepEqual(claude.calls, ['get', `add ${script}`, 'get']);
    });
});

test('install over a stale relay file rewrites it without registering twice', async () => {
    await inWorld(async (state, claude) => {
        await mcp(['install'], state);
        rmSync(join(state, 'agent-mcp-claude.mjs'));
        const again = await mcp(['install'], state);
        assert.match(again.out, /mcp install: done/);
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), true);
        assert.equal(claude.calls.filter((call) => call.startsWith('add')).length, 1);
    });
});

test('uninstall removes the registration and the relay file, and a second uninstall changes nothing', async () => {
    await inWorld(async (state, claude) => {
        await mcp(['install'], state);
        const first = await mcp(['uninstall'], state);
        assert.equal(first.status, 0, first.err);
        assert.match(first.out, /mcp uninstall: done/);
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), false);
        assert.equal(claude.registeredNow, false);
        assert.ok(claude.calls.includes('remove'));
        const second = await mcp(['uninstall'], state);
        assert.equal(second.status, 0, second.err);
        assert.match(second.out, /mcp uninstall: nothing to change/);
        assert.equal(claude.calls.filter((call) => call === 'remove').length, 1);
    });
});

test('with claude not reachable install exits 1 and says why; uninstall still deletes the relay file and exits 1', async () => {
    await inWorld(async (state, claude) => {
        claude.unreachable = true;
        const installed = await mcp(['install'], state);
        assert.equal(installed.status, 1);
        assert.match(installed.err, /^tab-recap: 1 — mcp install: claude-failed: claude did not run/);
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), true);
        const removed = await mcp(['uninstall'], state);
        assert.equal(removed.status, 1);
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), false);
    });
});

test('a missing or unknown action, or extra words, exit 2 with the usage line', async () => {
    await inWorld(async (state, claude) => {
        for (const args of [[], ['frobnicate'], ['install', '--harness', 'unknown'], ['install', '--harness'], ['install', '--harness=unknown']]) {
            const done = await mcp(args, state);
            assert.equal(done.status, 2, args.join(' '));
            assert.equal(done.err, `tab-recap: 2 — usage: tab-recap mcp install|uninstall [--harness ${AGENT_HARNESSES.join('|')}]\n`);
        }
        assert.deepEqual(claude.calls, []);
    });
});

test('with TAB_RECAP_AGENT_TOOLS off the command exits 3 and touches nothing', async () => {
    await inWorld(async (state, claude) => {
        const done = await mcp(['install'], state, 'off');
        assert.equal(done.status, 3);
        assert.equal(done.err, 'tab-recap: 3 — mcp: not available\n');
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), false);
        assert.deepEqual(claude.calls, []);
    });
});

test('uninstall works with TAB_RECAP_AGENT_TOOLS off: it removes the registration and the relay file', async () => {
    await inWorld(async (state, claude) => {
        await mcp(['install'], state);
        const done = await mcp(['uninstall'], state, 'off');
        assert.equal(done.status, 0, done.err);
        assert.match(done.out, /mcp uninstall: done/);
        assert.equal(existsSync(join(state, 'agent-mcp-claude.mjs')), false);
        assert.equal(claude.registeredNow, false);
        assert.ok(claude.calls.includes('remove'));
    });
});

test('install registers again, remove then add, when claude shows another command than the one it would write', async () => {
    await inWorld(async (state, claude) => {
        const script = join(state, 'agent-mcp-claude.mjs');
        claude.registeredNow = true;
        claude.command = textOf('bun /elsewhere/agent-mcp-claude.mjs');
        const first = await mcp(['install'], state);
        assert.equal(first.status, 0, first.err);
        assert.match(first.out, /mcp install: done/);
        assert.deepEqual(claude.calls, ['get', 'remove', `add ${script}`]);
        assert.equal(claude.command, `bun ${script}`);
        const second = await mcp(['install'], state);
        assert.match(second.out, /mcp install: nothing to change/);
        assert.deepEqual(claude.calls, ['get', 'remove', `add ${script}`, 'get']);
    });
});

test('install and uninstall work across every registered MCP harness and preserve sibling JSON entries', async () => {
    await inWorld(async (state, claude) => {
        const ocPath = opencodeMcpPath(fsPathOf(state));
        const agPath = antigravityMcpPath(fsPathOf(state));
        mkdirSync(dirname(ocPath), { recursive: true });
        mkdirSync(dirname(agPath), { recursive: true });
        writeFileSync(ocPath, JSON.stringify({ theme: 'dark', mcp: { other: { type: 'local', command: ['echo'], enabled: true } } }));
        writeFileSync(agPath, JSON.stringify({ mcpServers: { other: { command: 'echo', args: [], env: {}, disabled: false } } }));
        for (const harness of AGENT_HARNESSES) {
            const script = join(state, `agent-mcp-${harness}.mjs`);
            const done = await mcp(['install', '--harness', harness], state);
            assert.equal(done.status, 0, `${harness}: ${done.err}`);
            assert.equal(existsSync(script), true, harness);
            assert.equal(statSync(script).mode & 0o777, 0o600, harness);
            assert.equal(readFileSync(script, 'utf8'), renderRelayScript(fsPathOf(apiSocketPath(state)), harness), harness);
            const again = await mcp(['install', '--harness', harness], state);
            assert.match(again.out, /nothing to change/, harness);
            const removed = await mcp(['uninstall', '--harness', harness], state, 'off');
            assert.equal(removed.status, 0, `${harness}: ${removed.err}`);
            assert.equal(existsSync(script), false, harness);
        }
        assert.ok(claude.calls.includes('remove'));
        assert.deepEqual(JSON.parse(readFileSync(ocPath, 'utf8')), { theme: 'dark', mcp: { other: { type: 'local', command: ['echo'], enabled: true } } });
        assert.deepEqual(JSON.parse(readFileSync(agPath, 'utf8')), { mcpServers: { other: { command: 'echo', args: [], env: {}, disabled: false } } });
    });
});

test('json MCP install preserves dotfiles symlinks and file mode, supports --harness=, and malformed uninstall keeps the relay', async () => {
    await inWorld(async (state) => {
        const ocPath = opencodeMcpPath(fsPathOf(state));
        const realTarget = join(state, 'dotfiles-opencode.json');
        const script = join(state, 'agent-mcp-opencode.mjs');
        mkdirSync(dirname(ocPath), { recursive: true });
        writeFileSync(realTarget, JSON.stringify({ theme: 'light' }), { mode: 0o644 });
        symlinkSync(realTarget, ocPath);
        const installed = await mcp(['install', '--harness=opencode'], state);
        assert.equal(installed.status, 0, installed.err);
        assert.equal(lstatSync(ocPath).isSymbolicLink(), true);
        assert.equal(statSync(realTarget).mode & 0o777, 0o644);
        assert.equal(JSON.parse(readFileSync(realTarget, 'utf8')).theme, 'light');
        assert.ok(JSON.parse(readFileSync(realTarget, 'utf8')).mcp['tab-recap']);
        writeFileSync(realTarget, '{malformed');
        const refused = await mcp(['uninstall', '--harness=opencode'], state, 'off');
        assert.equal(refused.status, 1);
        assert.match(refused.err, /malformed/u);
        assert.equal(existsSync(script), true);
    });
});

test('the command claude shows for the server is read from its Command and Args lines', () => {
    const shown = textOf('tab-recap:\n  Scope: User config\n  Status: Connected\n  Type: stdio\n  Command: bun\n  Args: /state/agent-mcp.mjs\n  Environment:\n');
    assert.equal(registeredCommandOf(shown), 'bun /state/agent-mcp.mjs');
    assert.equal(registeredCommandOf(textOf('No MCP server found')), '');
});
