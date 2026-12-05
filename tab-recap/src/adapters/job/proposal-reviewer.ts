import { causeOf, isUnknown, must, parseText, textOf, unknown, type Text } from '@stateforge-labs/session-ledger';
import type { HarnessChoice, HarnessPort } from '#src/ports/harness.ts';
import type { ReviewAnswer, Reviewers } from '#src/ports/proposal-review.ts';
import { REVIEW_INSTRUCTIONS } from './prompts/review-instructions.ts';
import { unfencedText } from './prompts/recap-prompt.ts';

export class HarnessReviewer implements Reviewers {
    readonly backend: Text;
    private readonly harness: HarnessPort;
    private readonly settings: HarnessChoice;

    constructor(harness: HarnessPort, settings: HarnessChoice) {
        this.harness = harness;
        this.settings = settings;
        this.backend = harness.label(settings);
    }

    async review(document: Text): Promise<ReviewAnswer> {
        const instructions = textOf(REVIEW_INSTRUCTIONS);
        if (this.harness.limit !== null && Buffer.byteLength(document) + Buffer.byteLength(instructions) > this.harness.limit) {
            return unknown({ why: 'unreadable', detail: causeOf(must(parseText(`the document is too long for ${this.harness.id}`))) });
        }
        const ran = await this.harness.run({ instructions, input: document }, this.settings);
        return isUnknown(ran) ? ran : { kind: 'reviewed', text: unfencedText(ran.text), costUsd: ran.costUsd };
    }
}
