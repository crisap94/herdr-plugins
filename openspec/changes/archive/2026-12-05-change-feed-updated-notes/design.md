# Design: new and updated in the change feed

The decision lives in `changeOf` in `tab-recap/src/recap/application/change-feed.ts`. It compares the cursor with `firstAt` first,
then with `lastAt`. The words come from `tab-recap/src/recap/domain/feed.ts`, which has one more item kind, `updated`.

`firstAt` is the time the fact was born. The writer sets `lastAt` on a rewording, so `lastAt` alone cannot tell a new fact from an old one.

A fact added with a past `at` has a `firstAt` before the cursor. The feed tells it as updated. The agent still sees it.

No built-in replaces this code: it is a comparison of two instants.
