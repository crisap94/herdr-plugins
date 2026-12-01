import { stateDirectory } from '#src/daemon/config.ts';
import { desktopRootsOf, type DesktopRoots } from './desktop-roots.ts';

export const DESKTOP_ROOTS: DesktopRoots = desktopRootsOf(process.env, stateDirectory);
process.env['TAB_RECAP_STATE'] = DESKTOP_ROOTS.root;
process.env['TAB_RECAP_GUI_DIR'] = DESKTOP_ROOTS.state;
