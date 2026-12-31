import { join } from 'node:path';
import { must, parseText, type Text } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import { HOOK_EVENTS, HOOK_LIMITS } from '#src/wire/hooks/contract.ts';
import { userHome, type HarnessSettings } from './settings.ts';

export const OPENCODE_PLUGIN_ID = 'tab-recap-hooks';
export const OPENCODE_PLUGIN_FILENAME = 'tab-recap-hooks.js';

export const opencodePluginPath = (home: FsPath = userHome()): FsPath =>
    must(parseFsPath(join(home, '.config', 'opencode', 'plugins', OPENCODE_PLUGIN_FILENAME)));

export function opencodeSettings(path: FsPath = opencodePluginPath()): HarnessSettings {
    const events = HOOK_EVENTS.opencode;
    return {
        harness: 'opencode',
        path,
        events,
        preCompactScript: 'library',
        transport: 'opencode-plugin',
        add: (document) => document,
        remove: (document) => document,
    };
}

export function renderOpencodeHookPlugin(socketPath: FsPath): Text {
    const events = JSON.stringify(HOOK_EVENTS.opencode);
    const socket = JSON.stringify(socketPath);
    const timeoutMs = String(HOOK_LIMITS.shimMs);
    const lines = [
        "import { request } from 'node:http';",
        `const PLUGIN_ID = ${JSON.stringify(OPENCODE_PLUGIN_ID)};`,
        `const SOCKET_PATH = ${socket};`,
        `const TIMEOUT_MS = ${timeoutMs};`,
        `const EVENTS = ${events};`,
        'const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);',
        'function post(event, payload) {',
        '    return new Promise((resolve) => {',
        '        const fields = isObject(payload) ? { ...payload } : {};',
        '        if (typeof fields.sessionID === "string") fields.session_id = fields.sessionID;',
        '        const body = JSON.stringify({ ...fields, hook_event_name: event });',
        '        const req = request({',
        '            socketPath: SOCKET_PATH,',
        '            method: "POST",',
        '            path: "/hook/opencode",',
        '            headers: { host: "localhost", "content-type": "application/json", "content-length": Buffer.byteLength(body) },',
        '            timeout: TIMEOUT_MS,',
        '        }, (res) => {',
        '            const chunks = [];',
        '            res.on("data", (chunk) => chunks.push(chunk));',
        '            res.on("end", () => {',
        '                if (res.statusCode !== 200) { resolve({}); return; }',
        '                try {',
        '                    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
        '                    resolve(isObject(parsed) ? parsed : {});',
        '                } catch { resolve({}); }',
        '            });',
        '            res.on("error", () => resolve({}));',
        '        });',
        '        req.on("timeout", () => { req.destroy(); resolve({}); });',
        '        req.on("error", () => resolve({}));',
        '        req.end(body);',
        '    });',
        '}',
        'function splitHook(hook) {',
        '    const dot = hook.indexOf(".");',
        '    return { area: hook.slice(0, dot), name: hook.slice(dot + 1) };',
        '}',
        'export default {',
        '    id: PLUGIN_ID,',
        '    async setup(ctx) {',
        '        for (const hook of EVENTS) {',
        '            const { area, name } = splitHook(hook);',
        '            try {',
        '                ctx[area].hook(name, (input) => post(hook, input));',
        '            } catch {',
        '                continue;',
        '            }',
        '        }',
        '    },',
        '};',
        '',
    ];
    return must(parseText(lines.join('\n')));
}

export function isOwnedOpencodePlugin(text: Text, socketPath: FsPath): Presence {
    return text.includes(JSON.stringify(OPENCODE_PLUGIN_ID)) && text.includes(JSON.stringify(socketPath)) ? 'present' : 'absent';
}
