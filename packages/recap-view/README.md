# @stateforge-labs/recap-view

The view model of a recap: what a column, a bar or the modal shows, built from the session ledger.

Status: scaffold. The package is private, at version 0.0.0, and exports its TypeScript source; there is no build step. Every exported file is an empty module until the step that fills it.

| Export | File |
| --- | --- |
| `.` | `src/index.ts` |
| `./unstable/*` | `src/*`, until the view files have their final home |

## Install

Not on npm yet: the package is private until its 0.1.0 release. From 0.1.0 on:

```sh
bun add @stateforge-labs/recap-view
```

## Runtime

Bun only (>=1.4.4) in 0.1.x. Type-checking needs `@types/bun`.

## Published subpaths

- `@stateforge-labs/recap-view`

Test helpers (`testkit`) are not published. The `./unstable/*` subpaths are not published.

Checks, from this folder: `bun run typecheck` and `bun test`. `bun run lint` and `bun run test` call `gates/run.sh`, which arrives with the gate runners.

License: MIT, see [LICENSE](LICENSE).
