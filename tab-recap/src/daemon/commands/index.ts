import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { announcing } from './announce.ts';
import type { CommandDeps } from './deps.ts';
import { makeAnswerNeed } from './answer-need.ts';
import { makeChangeHost } from './change-host.ts';
import { makeClosedLanes } from './closed-lanes.ts';
import { makeCompact } from './compact.ts';
import { makeCurate } from './curate.ts';
import { makeHandoff } from './handoff.ts';
import { makeOpenSettingsEditor } from './open-settings-editor.ts';
import { makeOpenView } from './open-view.ts';
import { makePreviewCompaction } from './preview-compaction.ts';
import { makePreviewHandoff } from './preview-handoff.ts';
import { makeCompaction } from './read-compaction.ts';
import { makeDaemon } from './read-daemon.ts';
import { makeHandoffById } from './read-handoff.ts';
import { makeHosts } from './read-hosts.ts';
import { makeSettings } from './read-settings.ts';
import { makeRefresh } from './refresh.ts';
import { makeReplyToNeed } from './reply-to-need.ts';
import { makeRestart } from './restart.ts';
import { makeSaveSettings } from './save-settings.ts';
import { makeToggleColumn } from './toggle-column.ts';

export function daemonCommands(deps: CommandDeps): DaemonApiPort {
    return announcing({
        refresh: makeRefresh(deps),
        toggleColumn: makeToggleColumn(deps),
        compact: makeCompact(deps),
        curate: makeCurate(deps),
        handoff: makeHandoff(deps),
        answerNeed: makeAnswerNeed(deps),
        replyToNeed: makeReplyToNeed(deps),
        saveSettings: makeSaveSettings(deps),
        changeHost: makeChangeHost(deps),
        restart: makeRestart(deps),
        openView: makeOpenView(deps),
        openSettingsEditor: makeOpenSettingsEditor(deps),
        daemon: makeDaemon(deps),
        hosts: makeHosts(deps),
        settings: makeSettings(deps),
        compaction: makeCompaction(deps),
        handoffById: makeHandoffById(deps),
        closedLanes: makeClosedLanes(deps),
        previewCompaction: makePreviewCompaction(deps),
        previewHandoff: makePreviewHandoff(deps),
    }, deps.bus);
}
