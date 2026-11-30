import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Role } from '#src/wire/view/protocol.ts';

export type Launch = { readonly kind: 'compact'; readonly tab: ScopeId } | { readonly kind: 'configure'; readonly tab: ScopeId; readonly role: Role };
