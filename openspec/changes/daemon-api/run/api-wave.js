export const meta = {
  name: 'daemon-api-wave',
  description: 'Build one wave of the daemon-api work packages: scout, build, review, fix, judge. Never pushes.',
  whenToUse: 'After run/wave-args.ts says a wave of openspec/changes/daemon-api/packages.json is ready. Pass its JSON as args.',
  phases: [
    { title: 'Scout', detail: 'haiku: the package inputs still exist on main' },
    { title: 'Build', detail: 'sonnet high: one worktree per package, gates, commit', model: 'sonnet' },
    { title: 'Review', detail: 'sonnet high: the diff against the package', model: 'sonnet' },
    { title: 'Fix', detail: 'sonnet high: blockers and should-fix, up to 2 rounds', model: 'sonnet' },
    { title: 'Judge', detail: 'opus: pre-landing check where needsOpusJudge is true', model: 'opus' },
  ],
}

// args: the JSON that run/wave-args.ts prints.
// { wave, waveName, repo, worktreeRoot, lock, maxBuilders, packages: [{ id, title, branch, size, landsAfter, judge, judgeReason }] }
if (!args || !Array.isArray(args.packages) || args.packages.length === 0) {
  throw new Error('pass the JSON of run/wave-args.ts as args')
}

const MAX_FIX_ROUNDS = 2
const PLAN = 'openspec/changes/daemon-api/packages.json'

// At most maxBuilders code-writing agents at once: gates and installs are heavy on this machine.
function limiter(size) {
  let active = 0
  const queue = []
  const next = () => {
    if (active >= size || queue.length === 0) return
    active += 1
    const { run, resolve, reject } = queue.shift()
    run().then(resolve, reject).finally(() => { active -= 1; next() })
  }
  return (run) => new Promise((resolve, reject) => { queue.push({ run, resolve, reject }); next() })
}
const builderSlot = limiter(args.maxBuilders || 3)

const worktreeOf = (pkg) => `${args.worktreeRoot}/API-${pkg.id.replace(/^API-/, '')}`

// Shared text first, so the prompts of one wave share a cache prefix.
const RULES = `You work on one work package of the OpenSpec change daemon-api in the herdr-plugins repository (the tab-recap plugin).
The plan is ${PLAN} (find your package by its id) and openspec/changes/daemon-api/packages.md (seams S1 to S7, file ownership, house rules). The design is design.md and api/main.tsp in the same folder.

Hard rules. Obey every one:
- Never read ~/.config/herdr/plugins/config/, config.env or api.json. Reading the code that handles them is allowed.
- Never touch /home/crisap94/Projects/homelab/herdr-plugins, the main checkout. Work only in your package's worktree.
- Never stop, start or restart a tab-recap daemon, herdr-app or herdr-core. Never type into an agent's pane.
- Never push. Never open a merge request. Never merge.
- Run gates only with the commands in the "gates" field of ${PLAN}, with TEST_HOST_LOCK=${args.lock}, so that the gates of all worktrees run one at a time. Run no other test suite. Run one test file with "bun test <file>" only when you need it.
- Change only the files in your package's owns.create and owns.modify. Never change a file in mustNotTouch.
- No identifier may contain the words summary, sidebar, panel, offset or worker.
- Paths in ${PLAN} are relative to tab-recap/ unless they start with desktop/, packages/, docs/, ci/ or openspec/.`

const pkgLine = (pkg) => `Your package: ${pkg.id} (${pkg.title}). Branch: ${pkg.branch}. Worktree: ${worktreeOf(pkg)}. Repository to run git from first: ${args.repo}.`

const SCOUT = {
  type: 'object',
  properties: {
    ready: { type: 'boolean' },
    missing: { type: 'array', items: { type: 'string' }, description: 'inputs.read or owns.modify paths, or seams, not on origin/main' },
    unexpected: { type: 'array', items: { type: 'string' }, description: 'owns.create paths that already exist on origin/main' },
    notes: { type: 'string' },
  },
  required: ['ready', 'missing', 'unexpected', 'notes'],
}

const BUILD = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'blocked'] },
    head: { type: 'string', description: 'the commit sha at the tip of the branch' },
    changedFiles: { type: 'array', items: { type: 'string' } },
    gates: {
      type: 'object',
      properties: {
        lint: { type: 'string', enum: ['pass', 'fail', 'not-run'] },
        test: { type: 'string', enum: ['pass', 'fail', 'not-run'] },
        other: { type: 'string', description: 'session-ledger and openspec gates, if they apply' },
      },
      required: ['lint', 'test', 'other'],
    },
    acceptance: { type: 'array', items: { type: 'object', properties: { check: { type: 'string' }, result: { type: 'string', enum: ['pass', 'fail', 'not-run'] } }, required: ['check', 'result'] } },
    outsideOwns: { type: 'array', items: { type: 'string' }, description: 'changed files that are not in owns' },
    deviations: { type: 'array', items: { type: 'string' }, description: 'every place the work differs from the brief, and why' },
    blockers: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'head', 'changedFiles', 'gates', 'acceptance', 'outsideOwns', 'deviations', 'blockers'],
}

const FINDINGS = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['approve', 'changes', 'land', 'hold'] },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { type: 'string', enum: ['blocker', 'should-fix', 'nit'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          issue: { type: 'string' },
          fix: { type: 'string' },
        },
        required: ['severity', 'file', 'issue', 'fix'],
      },
    },
  },
  required: ['verdict', 'findings'],
}

const scoutPrompt = (pkg) => `${RULES}

${pkgLine(pkg)}

Task: check, read-only, that your package can start on today's main. Do not create the worktree. Do not edit anything.
1. Run "git -C ${args.repo} fetch --quiet origin".
2. Read your package in "git -C ${args.repo} show origin/main:${PLAN}".
3. For each path in inputs.read and owns.modify, check that it exists on origin/main ("git -C ${args.repo} cat-file -e origin/main:<path>"). Expand brace patterns such as {a,b}.ts. Ignore the section names after a path.
4. For each path in owns.create, check that it does not exist on origin/main yet.
5. For each seam in inputs.seams, check that its file exists on origin/main and exports the names it lists.
Return ready=true only when nothing is missing and nothing is unexpected.`

const buildPrompt = (pkg) => `${RULES}

${pkgLine(pkg)}

Task: build your package.
1. Run "git -C ${args.repo} fetch --quiet origin". When ${worktreeOf(pkg)} does not exist, run "git -C ${args.repo} worktree add -b ${pkg.branch} ${worktreeOf(pkg)} origin/main". When it exists, continue on its branch (this is a rerun).
2. In ${worktreeOf(pkg)}, run "bun install --frozen-lockfile".
3. Read your package in ${PLAN}: brief, inputs, owns, mustNotTouch, outputs, handoff, acceptance and reviewFocus. Read every inputs.read entry and the seams it names in packages.md. Then follow the brief.
4. Write the code and the tests that the acceptance lines name. Keep the house rules in tab-recap/CLAUDE.md: the layering, the domain value types, sum-typed results, and in-process end-to-end tests on fakes.
5. Run each acceptance check. Then run the plugin gate from "gates". Also run the session-ledger gate when you changed packages/session-ledger, and the openspec gate when you changed openspec/. Fix the code until every gate passes.
6. Run "git diff --name-only origin/main...HEAD" and list every file that is not in owns as outsideOwns. Move such a change out, unless the brief asks for it.
7. Commit on ${pkg.branch} in the commitStyle of ${PLAN}. Do not push.
Stop when the gates pass and the work is committed, or when you are blocked. When blocked, say exactly what blocks you.`

const fixPrompt = (pkg, findings, source) => `${RULES}

${pkgLine(pkg)}

Task: apply the findings of the ${source} to your package, in ${worktreeOf(pkg)} on ${pkg.branch}. The worktree already exists, so do not create it again.
Fix every blocker and every should-fix. Fix a nit only when it is one line. When a finding is wrong, do not apply it: give the reason in deviations.
Then run the gates again as in step 5 of the build (the plugin gate, plus the session-ledger and openspec gates when they apply), check outsideOwns, and commit. Do not push.

Findings:
${JSON.stringify(findings, null, 2)}`

const reviewPrompt = (pkg, build) => `${RULES}

${pkgLine(pkg)}

Task: review the package diff, read-only. Do not edit files and do not run gates (the builder ran them). Read with "git -C ${worktreeOf(pkg)} diff origin/main...${pkg.branch}" and with the files in the worktree.
Check against your package in ${PLAN} and packages.md:
1. The diff does what the brief says, and nothing more. Every outputs entry exists with the names it lists.
2. Each changed file is in owns.create or owns.modify, and no file is in mustNotTouch.
3. Each acceptance line has a test or a check that really asserts it, not only one that runs.
4. Each seam signature matches packages.md exactly: names, value types, sum-typed results.
5. The house rules: layering (src/wire/ imports only src/wire/ and node modules, and only adapters write files), domain value types instead of raw boolean, number or string in src/, no banned words, no change to the design's meaning (status codes, error words, event topics, settings shape).
6. Every point in reviewFocus.
Verify each finding in the code before you report it. Report only real problems, most severe first. verdict is "approve" when nothing is a blocker or a should-fix.

The builder reported:
${JSON.stringify({ deviations: build.deviations, outsideOwns: build.outsideOwns, gates: build.gates }, null, 2)}`

const judgePrompt = (pkg) => `${RULES}

${pkgLine(pkg)}

Task: an adversarial pre-landing check, read-only. The plan marks this package as needing it: ${pkg.judgeReason}
Read the diff with "git -C ${worktreeOf(pkg)} diff origin/main...${pkg.branch}" and the code around it. Try to find how this change breaks a running install: stored rows and migrations, a rollback to the release before it, the daemon start, stop, restart or self-roll, two daemons at once, a typing path into a lane, a client and a daemon of different versions, or the down-daemon fallbacks. Verify each claim in the code. Report only what you can show.
verdict is "land" when nothing is a blocker or a should-fix, otherwise "hold".`

const isOpen = (result) => result && result.findings.some((f) => f.severity !== 'nit')

async function reviewAndFix(pkg, build) {
  let current = build
  let review = await agent(reviewPrompt(pkg, current), { label: `${pkg.id}:review`, phase: 'Review', schema: FINDINGS, model: 'sonnet', effort: 'high' })
  let rounds = 0
  while (isOpen(review) && rounds < MAX_FIX_ROUNDS && current.status === 'done') {
    rounds += 1
    current = await builderSlot(() => agent(fixPrompt(pkg, review.findings, 'review'), { label: `${pkg.id}:fix ${rounds}`, phase: 'Fix', schema: BUILD, model: 'sonnet', effort: 'high' })) || current
    review = await agent(reviewPrompt(pkg, current), { label: `${pkg.id}:review ${rounds + 1}`, phase: 'Review', schema: FINDINGS, model: 'sonnet', effort: 'high' })
  }
  return { build: current, review, rounds }
}

async function judgeAndFix(pkg, build) {
  let judged = await agent(judgePrompt(pkg), { label: `${pkg.id}:judge`, phase: 'Judge', schema: FINDINGS, model: 'opus', effort: 'high' })
  let current = build
  if (isOpen(judged) && current.status === 'done') {
    current = await builderSlot(() => agent(fixPrompt(pkg, judged.findings, 'Opus judge'), { label: `${pkg.id}:fix judge`, phase: 'Fix', schema: BUILD, model: 'sonnet', effort: 'high' })) || current
    judged = await agent(judgePrompt(pkg), { label: `${pkg.id}:judge 2`, phase: 'Judge', schema: FINDINGS, model: 'opus', effort: 'high' })
  }
  return { build: current, judged }
}

log(`Wave ${args.wave} (${args.waveName}): ${args.packages.map((p) => p.id).join(', ')}. At most ${args.maxBuilders || 3} builders at once.`)

const results = await pipeline(
  args.packages,
  (pkg) => agent(scoutPrompt(pkg), { label: `${pkg.id}:scout`, phase: 'Scout', schema: SCOUT, model: 'haiku', effort: 'low' }),
  async (scout, pkg) => {
    if (!scout || !scout.ready) {
      log(`${pkg.id} stopped at the scout: ${scout ? [...scout.missing, ...scout.unexpected].join(', ') : 'no answer'}`)
      return { id: pkg.id, status: 'blocked-scout', scout }
    }
    const build = await builderSlot(() => agent(buildPrompt(pkg), { label: `${pkg.id}:build`, phase: 'Build', schema: BUILD, model: 'sonnet', effort: 'high' }))
    if (!build || build.status !== 'done') {
      log(`${pkg.id} is blocked in the build`)
      return { id: pkg.id, status: 'blocked-build', build }
    }
    return { id: pkg.id, status: 'built', build }
  },
  async (state, pkg) => {
    if (state.status !== 'built') return state
    const reviewed = await reviewAndFix(pkg, state.build)
    return { ...state, ...reviewed }
  },
  async (state, pkg) => {
    if (state.status !== 'built') return state
    const judged = pkg.judge ? await judgeAndFix(pkg, state.build) : { build: state.build, judged: null }
    const gatesPass = judged.build.gates.lint === 'pass' && judged.build.gates.test === 'pass'
    const ready = gatesPass && !isOpen(state.review) && !isOpen(judged.judged)
    log(`${pkg.id}: ${ready ? 'ready for a merge request' : 'needs attention'}`)
    return {
      id: pkg.id,
      branch: pkg.branch,
      worktree: worktreeOf(pkg),
      landsAfter: pkg.landsAfter,
      status: ready ? 'ready-for-mr' : 'needs-attention',
      head: judged.build.head,
      gates: judged.build.gates,
      fixRounds: state.rounds,
      deviations: judged.build.deviations,
      openFindings: [
        ...(state.review ? state.review.findings : []),
        ...(judged.judged ? judged.judged.findings.map((f) => ({ ...f, source: 'judge' })) : []),
      ],
    }
  },
)

return { wave: args.wave, waveName: args.waveName, results: results.map((r, i) => r || { id: args.packages[i].id, status: 'failed' }) }
