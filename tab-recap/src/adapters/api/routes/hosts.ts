import { must, parseNonEmptyText, parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { HostChangeIn, HostView } from '#src/ports/daemon-commands.ts';
import { parseRecapHostName, type RecapHostName } from '#src/ports/recap-host.ts';
import { answerOf } from '../errors.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler, RouteRequest } from './types.ts';

const HOST = must(parseNonEmptyText('host'));

const hostJson = (view: HostView): Text => textOf(JSON.stringify({ id: view.id, url: `/api/v1/hosts/${view.id}/`, isOn: view.isOn === YES, state: view.state, socket: view.socket, daemon: view.daemon, text: view.text }));

function hostOf(request: RouteRequest): RecapHostName | null {
    const parsed = parseRecapHostName(request.params.get(HOST) ?? '');
    return parsed.kind === 'ok' ? parsed.value : null;
}

function flagOf(isOn: boolean | undefined): Flag | null {
    if (isOn === undefined) { return null; }
    return isOn ? YES : NO;
}

const list: RouteHandler = async (_request, context) => {
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.hosts(), (views) => json(200, textOf(`{"results":[${views.map(hostJson).join(',')}]}`)));
};

const get: RouteHandler = async (request, context) => {
    const host = hostOf(request);
    if (host === null) { return fail('unknown-host'); }
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.hosts(), (views): RouteAnswer => {
        const found = views.find((view) => view.id === host);
        return found === undefined ? fail('unknown-host') : json(200, hostJson(found));
    });
};

const update: RouteHandler = async (request, context) => {
    const host = hostOf(request);
    if (host === null) { return fail('unknown-host'); }
    if (context.commands === undefined) { return fail('unavailable'); }
    const body = validated('hosts.update', request.body);
    if (body.kind === 'refused') { return body.answer; }
    const change: HostChangeIn = { isOn: flagOf(body.value.isOn), socket: body.value.socket === undefined ? null : must(parseText(body.value.socket)) };
    return answerOf(await context.commands.changeHost(host, change), (view) => json(200, hostJson(view)));
};

export const hostsRoutes: GroupRoutes = { group: 'hosts', handlers: { 'hosts.list': list, 'hosts.get': get, 'hosts.update': update }, legacy: [] };
