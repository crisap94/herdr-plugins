import { chmodSync } from 'node:fs';

export const lock = (path: string): void => {
    chmodSync(path, 0o600);
    process.env['TAB_RECAP_STATE'] = path;
};
