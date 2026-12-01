import { must, parseScopeId, textOf, type JobContract, type LegacyWriter as Writer, type RecapRequest, type Text, type Written } from '@stateforge-labs/session-ledger';
import { scopeKindOf, type ScopeBook } from '#src/ports/session-scopes.ts';

export function displayedRequest(request: RecapRequest, book: Pick<ScopeBook, 'active' | 'pinOf'>): RecapRequest {
    if (book.active() === 'inert') {
        return request;
    }
    const scope = must(parseScopeId(request.input.scope.id));
    const pin = scopeKindOf(scope) === 'session' ? book.pinOf(scope) : null;
    if (pin === null) {
        return request;
    }
    const { input } = request;
    return {
        ...request,
        input: {
            ...input,
            scope: { ...input.scope, id: textOf(pin.view) },
            agents: input.agents.map((agent) => Object.assign({}, agent, { key: pin.pane })),
            tasks: input.tasks.map((task) => Object.assign({}, task, { sessions: task.sessions.map(() => pin.pane) })),
        },
    };
}

export class DisplayedWriter implements Writer {
    readonly backend: Text;
    readonly contract: JobContract;
    private readonly inner: Writer;
    private readonly book: Pick<ScopeBook, 'active' | 'pinOf'>;

    constructor(inner: Writer, book: Pick<ScopeBook, 'active' | 'pinOf'>) {
        this.inner = inner;
        this.book = book;
        this.backend = inner.backend;
        this.contract = inner.contract;
    }

    write(request: RecapRequest): Promise<Written> {
        return this.inner.write(displayedRequest(request, this.book));
    }
}
