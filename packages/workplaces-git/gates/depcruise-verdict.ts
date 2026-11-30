import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Violation = {
  readonly rule: { readonly name: string; readonly severity: string };
  readonly from: string;
  readonly to: string;
};

type Cruise = {
  readonly modules: readonly { readonly source: string }[];
  readonly summary: { readonly violations: readonly Violation[] };
};

type CruiseOptions = { readonly ruleSet: unknown; readonly validate: boolean; readonly outputType: 'json' };

type DependencyCruiser = {
  readonly cruise: (paths: readonly string[], options: CruiseOptions) => Promise<{ readonly output: string }>;
};

const [mode = '', first = '', second = ''] = process.argv.slice(2);

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const describe = (violation: Violation): string => `${violation.rule.name}: ${violation.from} -> ${violation.to}`;

const withRule = (cruise: Cruise, group: string): readonly Violation[] =>
  cruise.summary.violations.filter((violation) => violation.rule.name.startsWith(group));

const tree = (file: string, expected: string): number => {
  const cruise: Cruise = JSON.parse(readFileSync(file, 'utf8'));
  const errors = cruise.summary.violations.filter((violation) => violation.rule.severity === 'error');
  for (const error of errors) say(`    ${describe(error)}`);
  const seen = cruise.modules.filter((module) => module.source.endsWith('.ts') && !module.source.startsWith('..') && !module.source.startsWith('node_modules/')).length;
  if (seen < Number(expected)) say(`    the cruise sees ${seen} .ts modules, the tree has ${expected}`);
  return errors.length > 0 || seen < Number(expected) ? 1 : 0;
};

const behaves = async (library: DependencyCruiser, ruleSet: unknown, base: string, rule: string, kind: 'bad' | 'good'): Promise<number> => {
  const fixture = join(base, rule, kind);
  if (!existsSync(fixture)) {
    say(`  FAIL  ${rule} - no ${kind} fixture`);
    return 1;
  }
  process.chdir(fixture);
  const result = await library.cruise(['src'], { ruleSet, validate: true, outputType: 'json' });
  const hits = withRule(JSON.parse(result.output) as Cruise, rule);
  const holds = kind === 'bad' ? hits.length > 0 : hits.length === 0;
  const shown = kind === 'bad' ? hits.slice(0, 1).map((hit) => `fires ${describe(hit)}`) : hits.map(describe);
  for (const line of shown) say(`    ${line}`);
  if (!holds && kind === 'bad') say(`    ${rule} does not fire on ${rule}/${kind}`);
  say(holds ? `  ok    ${rule}/${kind}` : `  FAIL  ${rule}/${kind} does not behave: a bad fixture must fire its rule, a good one must not`);
  return holds ? 0 : 1;
};

const fixtures = async (here: string, probes: string): Promise<number> => {
  const base = join(here, probes, 'depcruise');
  const rules = existsSync(base) ? readdirSync(base).toSorted().filter((name) => existsSync(join(base, name, 'bad')) || existsSync(join(base, name, 'good'))) : [];
  if (rules.length === 0) {
    say(`  FAIL  no depcruise probe under ${probes}/depcruise`);
    return 1;
  }
  const library = (await import(import.meta.resolve('dependency-cruiser'))) as DependencyCruiser;
  const config = (await import(join(here, '.dependency-cruiser.cjs'))) as { readonly default: unknown };
  let failed = 0;
  for (const rule of rules) {
    failed += await behaves(library, config.default, base, rule, 'bad');
    failed += await behaves(library, config.default, base, rule, 'good');
  }
  return failed;
};

if (mode === 'tree') {
  process.exitCode = tree(first, second);
} else if (mode === 'fixtures') {
  process.exitCode = await fixtures(first, second);
} else {
  say(`unknown mode: ${mode}`);
  process.exitCode = 3;
}
