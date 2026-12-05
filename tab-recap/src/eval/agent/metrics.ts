import { countOf, parseProbability, type Count, type Probability, type Text } from '@stateforge-labs/session-ledger';
import { drawsOf } from '#src/experiment/seeded.ts';
import { present, type Flag } from '#src/experiment/stats.ts';
import { ARM_IDS, type ArmId, type Grade, type RecallScore } from './recall-types.ts';

export const Z95 = 1.96;
export const GAIN_BAR = 0.1;
const EPSILON = 1e-9;
export const RESAMPLES: Count = countOf(2000);

const SCORE: Readonly<Record<Grade, number>> = { full: 1, half: 0.5, none: 0, abstain: 0 };

export interface Shift {
    readonly gain: Probability;
    readonly loss: Probability;
}

export interface Paired {
    readonly items: Count;
    readonly mean: Shift;
    readonly low: Shift;
    readonly high: Shift;
}

export interface ArmRate {
    readonly arm: ArmId;
    readonly answers: Count;
    readonly mean: Probability | null;
    readonly confidentWrong: Probability | null;
    readonly abstained: Probability | null;
}

export interface RecallTally {
    readonly arms: readonly ArmRate[];
    readonly cOverB: Paired | null;
    readonly bOverA: Paired | null;
}

export function wilsonLower(successes: Count, total: Count): Probability | null {
    if (total === 0) return null;
    const p = successes / total;
    const centre = p + (Z95 * Z95) / (2 * total);
    const margin = Z95 * Math.sqrt((p * (1 - p)) / total + (Z95 * Z95) / (4 * total * total));
    return parseProbability(Math.max(0, (centre - margin) / (1 + (Z95 * Z95) / total)));
}

export function ratioOf(part: Count, whole: Count): Probability | null {
    return whole === 0 ? null : parseProbability(part / whole);
}

function perItem(scores: readonly RecallScore[], arm: ArmId): ReadonlyMap<Text, Probability> {
    const sums = new Map<Text, { total: number; n: number }>();
    for (const score of scores.filter((each) => each.arm === arm)) {
        const held = sums.get(score.item) ?? { total: 0, n: 0 };
        sums.set(score.item, { total: held.total + SCORE[score.grade], n: held.n + 1 });
    }
    return new Map([...sums].map(([item, held]) => [item, present(parseProbability(held.total / held.n))]));
}

export function pairedGain(scores: readonly RecallScore[], over: ArmId, under: ArmId, seed: Count, resamples: Count = RESAMPLES): Paired | null {
    const [high, base] = [perItem(scores, over), perItem(scores, under)];
    const deltas = [...high].flatMap(([item, value]) => (base.has(item) ? [value - (base.get(item) ?? 0)] : []));
    if (deltas.length === 0) return null;
    const draw = drawsOf(seed);
    const drawn: number[] = [];
    for (let round = 0; round < resamples; round += 1) {
        let total = 0;
        for (let at = 0; at < deltas.length; at += 1) total += deltas[Math.floor(draw() * deltas.length)] ?? 0;
        drawn.push(total / deltas.length);
    }
    const means = Float64Array.from(drawn).toSorted();
    const mean = deltas.reduce((sum, value) => sum + value, 0) / deltas.length;
    const [lo, hi] = [means[Math.floor(0.025 * resamples)] ?? mean, means[Math.min(resamples - 1, Math.ceil(0.975 * resamples) - 1)] ?? mean];
    return {
        items: countOf(deltas.length),
        mean: { gain: present(parseProbability(Math.max(0, mean))), loss: present(parseProbability(Math.max(0, -mean))) },
        low: { gain: present(parseProbability(Math.max(0, lo))), loss: present(parseProbability(Math.max(0, -lo))) },
        high: { gain: present(parseProbability(Math.max(0, hi))), loss: present(parseProbability(Math.max(0, -hi))) },
    };
}

function rateOf(scores: readonly RecallScore[], arm: ArmId): ArmRate {
    const own = scores.filter((score) => score.arm === arm);
    const answers = countOf(own.length);
    return {
        arm,
        answers,
        mean: own.length === 0 ? null : parseProbability(own.reduce((sum, score) => sum + SCORE[score.grade], 0) / own.length),
        confidentWrong: ratioOf(countOf(own.filter((score) => score.confidentWrong === 'yes').length), answers),
        abstained: ratioOf(countOf(own.filter((score) => score.grade === 'abstain').length), answers),
    };
}

export const recallTally = (scores: readonly RecallScore[], seed: Count, resamples: Count = RESAMPLES): RecallTally => ({
    arms: ARM_IDS.map((arm) => rateOf(scores, arm)),
    cOverB: pairedGain(scores, 'C', 'B', seed, resamples),
    bOverA: pairedGain(scores, 'B', 'A', seed, resamples),
});

export function gainsEnough(paired: Paired | null): Flag {
    return paired !== null && paired.mean.gain >= GAIN_BAR - EPSILON && paired.low.gain > 0 ? 'yes' : 'no';
}
