import type { ScopeId, SessionId, SessionKey } from '#src/recap/domain/ids.ts';

export interface PaneSessions {
    heldBy(view: ScopeId, pane: SessionKey): readonly SessionId[];
}
