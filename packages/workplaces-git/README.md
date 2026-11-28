# @stateforge-labs/workplaces-git

The git workplaces of a session, read with `isomorphic-git` and never written: its repository, its branch, the web base of its origin remote, and the reads of a worktree (branch, ahead count, last commit, changed paths).

The package is private and never published. `GitWorkplaces` implements the `Workplaces` port of `@stateforge-labs/session-ledger`; tab-recap and claude-code both import it, so a repository, a branch and a web link read the same for either host.

`@stateforge-labs/workplaces-git/testkit` holds the scratch folders and the repositories the tests build.
