## ADDED Requirements

### Requirement: The hook's restore fits what the agent shows whole

The restore the hook listener returns on `SessionStart` with `source` `compact` SHALL be at most 9 000 bytes. When the session's
notes do not fit, the oldest Now and Next notes SHALL go first, then the oldest Done, Links and closed notes, then the oldest needs,
decisions and rules; the goal SHALL never go. The text SHALL end with a line counting the notes left out. A ledger that has notes
SHALL never give an empty restore because it is large.

#### Scenario: A long session's restore

- **WHEN** a lane's session has open needs whose texts together are larger than 9 000 bytes and the agent compacts
- **THEN** the hook's context SHALL be at most 9 000 bytes, hold the newest needs and end with "older notes left out"

#### Scenario: Needs alone overflow the budget

- **WHEN** the restore of a goal and sixty needs is fitted to a budget smaller than the needs
- **THEN** the text SHALL hold the goal and the newest need, not the oldest need, and count the rest as left out

### Requirement: A handoff never drops a need to fit

The handoff's fitting SHALL drop only Now, Next, Done, Links and closed notes, and SHALL answer too large when what is left does not
fit; the 9 000-byte budget and the dropping of needs, decisions and rules SHALL apply to the restore alone.

#### Scenario: A handoff of more needs than its budget

- **WHEN** the handoff groups of sixty needs are fitted to a budget smaller than the needs
- **THEN** the fitting SHALL answer too large
