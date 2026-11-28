import type { BackendHarness, HarnessAsk, HarnessChoice } from '#src/ports/harness.ts';
import type { RecapRequest, Written } from '@stateforge-labs/session-ledger';
import type { LegacyWriter as Writer } from '@stateforge-labs/session-ledger';
import { isUnknown } from '@stateforge-labs/session-ledger';
import type { ScopeWords, Text } from '@stateforge-labs/session-ledger';
import type { JobAnswer } from '#src/recap/domain/job.ts';
import { writerAsk } from '@stateforge-labs/session-ledger';
import { unfencedText } from './prompts/recap-prompt.ts';
import { TAB_WORDS } from './prompts/scope-words.ts';
import { jobContractOf } from '@stateforge-labs/session-ledger';
import type { JobContract } from '@stateforge-labs/session-ledger';

export class RecapWriter implements Writer {
    readonly backend: Text;
    readonly contract: JobContract;
    private readonly harness: BackendHarness;
    private readonly settings: HarnessChoice;
    private readonly answer: JobAnswer;
    private readonly words: ScopeWords;

    constructor(harness: BackendHarness, settings: HarnessChoice, answer: JobAnswer = 'text', words: ScopeWords = TAB_WORDS) {
        this.harness = harness;
        this.settings = settings;
        this.answer = answer;
        this.words = words;
        this.backend = harness.label(settings);
        this.contract = jobContractOf(harness.id);
    }

    async write(request: RecapRequest): Promise<Written> {
        const asked: HarnessAsk = writerAsk(request, this.harness.limit, this.words);
        const call: HarnessAsk = this.answer === 'schema' && this.harness.structured === 'schema' ? { ...asked, answer: { kind: 'schema', schema: 'writer' } } : asked;
        const ran = await this.harness.run(call, this.settings);
        return isUnknown(ran) ? ran : { kind: 'written', text: unfencedText(ran.text), costUsd: ran.costUsd };
    }
}
