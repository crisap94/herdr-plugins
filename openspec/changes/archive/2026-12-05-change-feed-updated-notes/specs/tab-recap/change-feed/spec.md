## MODIFIED Requirements

### Requirement: A prompt submit answers what changed, or nothing

On a prompt submit of a followed Claude lane with `TAB_RECAP_HOOKS_FEED` on, the answer SHALL hold two things.
The first is the verdicts of the session's proposals decided since its cursor. The second is the facts of its tasks closed, added or
updated since then, each with its short id. The answer SHALL be empty when there is nothing. The cursor SHALL move to the time of the answer. A session no lane follows SHALL get nothing.

#### Scenario: Nothing changed

- **WHEN** a session's prompt is submitted twice with no change to its facts between them
- **THEN** both answers SHALL be empty

#### Scenario: The writer closed and added

- **WHEN** a writer run closes a need and adds another between two prompts
- **THEN** the second prompt's answer SHALL name both with short ids and the third prompt's answer SHALL be empty

#### Scenario: The operator answered a need

- **WHEN** the operator answers a need from the column between two prompts
- **THEN** the second prompt's answer SHALL name the need as closed (answered)

#### Scenario: A verdict

- **WHEN** the review decides a proposal of the session between two prompts
- **THEN** the second prompt's answer SHALL give its verdict and reason once, and SHALL NOT list again the fact the proposal applied

#### Scenario: A lane that is not followed

- **WHEN** a prompt arrives for a session no lane follows
- **THEN** the answer SHALL be empty

## ADDED Requirements

### Requirement: An old fact the writer changed is told as updated, not as new

A fact whose first time is after the cursor SHALL be told as new. An open fact whose first time is at or before the cursor, and whose
last change is after it, SHALL be told as updated. The feed SHALL NOT tell an updated fact as new.

#### Scenario: The writer reworded an old fact

- **WHEN** a writer run changes the text of a need that existed at the last prompt
- **THEN** the next prompt's answer SHALL name the need as updated and SHALL NOT name it as new
- **AND** the prompt after it SHALL get an empty answer
- **AND** the test `says an old fact the writer reworded after the last prompt is updated, not new` holds it
