import { systemPaneIo } from '#src/pane/pane-io.ts';
import { systemConfig } from '#src/daemon/config.ts';
import { runCompact } from './run-compact.ts';

runCompact(systemPaneIo, systemConfig());
