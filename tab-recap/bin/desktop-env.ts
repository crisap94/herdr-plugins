import { dirname, join } from 'node:path';
import { stateDirectory } from '#src/daemon/config.ts';

const filled = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);
const given = filled(process.env['TAB_RECAP_STATE']);
export const ROOT: string = filled(process.env['TAB_RECAP_ROOT']) ?? (given === null ? stateDirectory() : dirname(given));
export const DESKTOP_STATE: string = given ?? join(ROOT, 'desktop');
process.env['TAB_RECAP_STATE'] = ROOT;
process.env['TAB_RECAP_GUI_DIR'] = DESKTOP_STATE;
