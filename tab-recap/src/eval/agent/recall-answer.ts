import { countOf, isUnknown, must, parseMilliseconds, textOf, usdOf, type Clock, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { HarnessChoice, HarnessPort } from '#src/ports/harness.ts';
import { saying } from '#src/recap/domain/saying.ts';
import type { ArmSetup } from './recall-arms.ts';
import type { ArmId, RecallAnswer } from './recall-types.ts';
import { loopOver, TOOL_CALL_LIMIT, type Looped } from './tool-loop.ts';

export interface Subject {
    readonly port: HarnessPort;
    readonly settings: HarnessChoice;
}

export interface Asked {
    readonly item: Text;
    readonly arm: ArmId;
    readonly repeat: Count;
}

async function lookedUp(subject: Subject, setup: ArmSetup): Promise<Looped> {
    const ask = (document: Text): ReturnType<HarnessPort['run']> => subject.port.run({ instructions: setup.instructions, input: document }, subject.settings);
    if (setup.tools !== null) return loopOver(ask, setup.tools, setup.first, TOOL_CALL_LIMIT);
    const ran = await ask(setup.first);
    return isUnknown(ran) ? { text: null, turns: [], costUsd: usdOf(0), unknown: saying(ran.why) } : { text: textOf(ran.text.trim()), turns: [], costUsd: ran.costUsd, unknown: null };
}

export async function answerOf(subject: Subject, setup: ArmSetup, asked: Asked, clock: Clock): Promise<RecallAnswer> {
    const began = clock.now();
    const looped = await lookedUp(subject, setup);
    return { ...asked, text: looped.text, calls: countOf(looped.turns.length), costUsd: looped.costUsd, tookMs: must(parseMilliseconds(Math.max(0, clock.now() - began))), unknown: looped.unknown };
}
