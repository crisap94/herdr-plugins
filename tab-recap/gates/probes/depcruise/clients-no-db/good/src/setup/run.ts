import { openCliStore } from '#src/daemon/cli-store.ts';

export const probe = (): string => openCliStore();
