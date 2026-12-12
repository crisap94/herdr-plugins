import { failureCauseOf, parseThrown, textOf, unknown, type Directory } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import type { ModalHost } from '#src/ports/modal.ts';
import { HerdrFleetPorts } from '#src/adapters/herdr/fleet.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';

type Opened = ReturnType<DaemonApiPort['openSettingsEditor']>;

export type ModalOf = (state: Directory) => ModalHost;

const herdrModal: ModalOf = (state) => new HerdrFleetPorts(textOf(state));

export const makeOpenSettingsEditorWith = (modalOf: ModalOf): CommandMaker<'openSettingsEditor'> => (deps: CommandDeps) => async (tab): Opened => {
    try {
        const opened = await modalOf(deps.daemon.deps.config.stateDirectory()).setup(tab);
        if (opened.kind === 'busy') { return { kind: 'refused', reason: 'setup-busy', detail: null }; }
        return opened.kind === 'opened' ? { kind: 'ok', value: { tab, isOpened: YES } } : opened;
    } catch (error) {
        return unknown({ why: 'unreachable', detail: failureCauseOf(parseThrown(error)) });
    }
};

export const makeOpenSettingsEditor: CommandMaker<'openSettingsEditor'> = makeOpenSettingsEditorWith(herdrModal);
