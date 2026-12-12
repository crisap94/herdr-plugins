import { textOf } from '@stateforge-labs/session-ledger';
import type { DaemonView } from '#src/ports/daemon-commands.ts';
import { answerOf } from '../errors.ts';
import { fail, json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const bodyOf = (view: DaemonView): ReturnType<typeof textOf> => textOf(JSON.stringify({
    pid: view.pid, plugin: view.plugin, startedAt: view.startedAt, beatAt: view.beatAt, state: view.state, slots: view.slots,
}));

const get: RouteHandler = async (_request, context) => {
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.daemon(), (view) => json(200, bodyOf(view)));
};

const restart: RouteHandler = async (_request, context) => {
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.restart(), (view) => json(202, bodyOf(view)));
};

export const daemonRoutes: GroupRoutes = { group: 'daemon', handlers: { 'daemon.get': get, 'daemon.restart': restart }, legacy: [] };
