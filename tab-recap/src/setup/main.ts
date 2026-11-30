import { systemPaneIo } from '#src/pane/pane-io.ts';
import { systemConfig } from '#src/daemon/config.ts';
import { runSetup } from './run-setup.ts';

runSetup(systemPaneIo, systemConfig());
