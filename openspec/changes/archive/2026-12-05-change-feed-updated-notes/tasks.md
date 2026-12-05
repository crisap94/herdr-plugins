## 1. Feed

- [x] 1.1 `changeOf` separates a new fact from an updated one; `feed.ts` words the updated item.
- [x] 1.2 A test holds the scenario in `tab-recap/test/hooks/change-feed.test.ts`.
- [x] 1.3 The plugin gates pass (`bash gates/run.sh lint` from `tab-recap/`; the hook and agent tests run on the changed files).

## 2. Archive

- [x] 2.1 Run `openspec archive change-feed-updated-notes` in the same merge request.
