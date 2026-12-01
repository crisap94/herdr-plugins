import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const processes: unknown = require('child_process');
