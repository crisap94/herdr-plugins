import { textOf } from '@stateforge-labs/session-ledger';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { ColumnView } from '#src/ports/daemon-commands.ts';
import { answerOf } from '../errors.ts';
import { fail, json } from '../middleware/errors.ts';
import { tabParam } from '../middleware/path.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

const stateOf = (view: ColumnView): RouteAnswer => json(200, textOf(JSON.stringify({ tab: view.tab, isColumnHidden: view.isColumnHidden === YES, text: view.text })));

const toggle: RouteHandler = async (request, context) => {
    const tab = tabParam(request);
    if (tab === null) { return fail('unknown-tab'); }
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.toggleColumn(tab), stateOf);
};

const toggleAll: RouteHandler = async (_request, context) => {
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.toggleColumn('all'), stateOf);
};

export const columnsRoutes: GroupRoutes = { group: 'columns', handlers: { 'columns.toggle': toggle, 'columns.toggleAll': toggleAll }, legacy: [] };
