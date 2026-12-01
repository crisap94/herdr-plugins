import { join } from 'node:path';

export const entry = join(import.meta.dirname, 'src', 'daemon', 'launch.mjs');
