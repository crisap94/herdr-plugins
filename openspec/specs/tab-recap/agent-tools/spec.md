# tab-recap/agent-tools Specification

## Purpose

The coding agent of a lane reads the ledger of its own session on demand and proposes closing or adding facts; tab-recap's own
review job judges each proposal and applies only what it accepts.

## Requirements

### Requirement: A call speaks for the caller's own session only

A call to the agent tools SHALL be resolved to one followed session from the relay's environment and herdr's board, and SHALL
NOT accept any session, tab, scope or task from the model. A fact of another session SHALL answer exactly as an unknown fact.

#### Scenario: Two sessions in two panes

- **WHEN** the agent in pane A asks for a fact id that belongs to the session in pane B
- **THEN** the answer SHALL be the same as for an id that does not exist

#### Scenario: A nested agent in the same pane

- **WHEN** a call carries pane A and a session id that pane A never held
- **THEN** it SHALL be refused `session-mismatch`

### Requirement: The agent proposes, it never writes

A close or an add from the agent SHALL become a proposal that changes no fact until the proposal review accepts it; an
accepted proposal SHALL pass the ledger's gates before it is applied, and a gate's refusal SHALL be a rejected verdict.

#### Scenario: A rejected close

- **WHEN** the review rejects a proposal to close a need
- **THEN** the need SHALL stay open and the agent SHALL get the reason

#### Scenario: Convincing in a second round

- **WHEN** the review asks for evidence and the agent replies to that proposal with it, and the review accepts
- **THEN** the fact SHALL be closed with the proposed reason, and a fourth round of one chain SHALL be refused
