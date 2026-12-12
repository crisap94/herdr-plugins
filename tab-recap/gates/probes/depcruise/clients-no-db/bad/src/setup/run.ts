import { openStore } from '#src/adapters/db/store.ts';

export const probe = (): string => openStore();
