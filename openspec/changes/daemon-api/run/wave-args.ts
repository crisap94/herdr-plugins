// Checks that one wave of packages.json can start, and prints the Workflow args for run/api-wave.js.
// Usage, from the repository root: bun openspec/changes/daemon-api/run/wave-args.ts <wave> [--release R1|R2]
// Exit 0 with the args JSON on stdout when the wave is ready. Exit 1 with the reasons on stderr when it is not.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface Pkg {
    readonly id: string;
    readonly title: string;
    readonly branch: string;
    readonly dependsOn: readonly string[];
    readonly landsAfter: readonly string[];
    readonly size: { readonly class: string };
    readonly needsOpusJudge: { readonly value: boolean; readonly reason: string };
}

interface Plan {
    readonly maxBuilders: number;
    readonly order: readonly (readonly string[])[];
    readonly waveNames: readonly string[];
    readonly releaseGates: readonly { readonly name: string; readonly before: readonly string[] }[];
    readonly packages: readonly Pkg[];
}

const PLAN = 'openspec/changes/daemon-api/packages.json';
const LOCK = join(process.env.HOME ?? '', '.cache/herdr-plugins/test-host.lock');

// Files that exist on main only after the queue and the docs merge request have merged.
const BASE_MARKERS: readonly (readonly [string, string])[] = [
    ['tab-recap/src/adapters/hooks/agent-route.ts', 'join/agent-recap-tools is not merged'],
    ['tab-recap/src/adapters/db/schema/025-feed-cursor.ts', 'join/change-feed is not merged'],
    [PLAN, 'the docs merge request of openspec/changes/daemon-api is not merged'],
];

const git = (repo: string, ...args: string[]): { ok: boolean; out: string } => {
    const run = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
    return { ok: run.exitCode === 0, out: run.stdout.toString().trim() };
};

const onMain = (repo: string, path: string): boolean => git(repo, 'cat-file', '-e', `origin/main:${path}`).ok;

// A package is merged when its branch tip is in main, or main has its merge commit (GitLab may delete the branch).
const merged = (repo: string, pkg: Pkg): boolean => {
    const tip = git(repo, 'rev-parse', '--verify', '--quiet', `origin/${pkg.branch}`);
    if (tip.ok && git(repo, 'merge-base', '--is-ancestor', tip.out, 'origin/main').ok) {
        return true;
    }
    return git(repo, 'log', 'origin/main', '--merges', '--format=%s', `--grep=Merge branch '${pkg.branch}'`).out !== '';
};

function main(): number {
    const [waveArg, flag, gate] = process.argv.slice(2);
    const wave = Number(waveArg);
    const repo = resolve('.');
    if (!Number.isInteger(wave) || !existsSync(join(repo, '.git'))) {
        console.error('usage: from the repository root, bun openspec/changes/daemon-api/run/wave-args.ts <wave> [--release R1|R2]');
        return 1;
    }
    git(repo, 'fetch', '--quiet', 'origin');
    const plan = (JSON.parse(git(repo, 'show', `origin/main:${PLAN}`).out || readFileSync(join(repo, PLAN), 'utf8')) as Plan);
    const ids = plan.order[wave];
    if (ids === undefined) {
        console.error(`there is no wave ${wave}; the plan has ${plan.order.length}`);
        return 1;
    }
    const byId = new Map(plan.packages.map((each) => [each.id, each]));
    const reasons: string[] = BASE_MARKERS.filter(([path]) => !onMain(repo, path)).map(([, why]) => why);
    const wavePkgs = ids.map((id) => byId.get(id)).filter((each): each is Pkg => each !== undefined);
    for (const pkg of wavePkgs) {
        for (const dep of pkg.dependsOn) {
            const need = byId.get(dep);
            if (need === undefined || !merged(repo, need)) {
                reasons.push(`${pkg.id} needs ${dep} merged on main`);
            }
        }
        if (merged(repo, pkg)) {
            reasons.push(`${pkg.id} is already merged`);
        }
        for (const release of plan.releaseGates) {
            if (release.before.includes(pkg.id) && !(flag === '--release' && gate === release.name)) {
                reasons.push(`${pkg.id} waits for release ${release.name}; pass --release ${release.name} after it ships`);
            }
        }
    }
    if (reasons.length > 0) {
        console.error(`wave ${wave} (${plan.waveNames[wave]}) is not ready:\n- ${[...new Set(reasons)].join('\n- ')}`);
        return 1;
    }
    const args = {
        wave,
        waveName: plan.waveNames[wave],
        repo,
        worktreeRoot: resolve(repo, '..'),
        lock: LOCK,
        maxBuilders: plan.maxBuilders,
        packages: wavePkgs.map((each) => ({
            id: each.id,
            title: each.title,
            branch: each.branch,
            size: each.size.class,
            landsAfter: each.landsAfter,
            judge: each.needsOpusJudge.value,
            judgeReason: each.needsOpusJudge.reason,
        })),
    };
    console.log(JSON.stringify(args, null, 2));
    console.error(`wave ${wave} (${plan.waveNames[wave]}) is ready: ${ids.join(', ')}`);
    return 0;
}

process.exit(main());
