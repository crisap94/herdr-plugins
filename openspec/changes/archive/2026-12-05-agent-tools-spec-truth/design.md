# Design: the agent-tools spec follows the code

This change writes down what the code does. It adds no behaviour.

The sources of each requirement:

- The lane lookup: `tab-recap/src/adapters/agent/callers.ts`. The tests are in `tab-recap/test/agent/callers.test.ts`.
- The relay and the install command: `tab-recap/src/adapters/agent/relay-script.ts`, `install.ts` and `tab-recap/bin/commands/mcp.ts`.
- The limits and the wait: `AGENT_LIMITS` in `tab-recap/src/wire/agent/contract.ts`. The rules are in `tab-recap/src/recap/domain/proposal.ts` and `tab-recap/src/adapters/agent/proposals.ts`.
- The pending rows: `wireProposals` in `tab-recap/src/daemon/proposals.ts`.

The delta keeps the two requirements that exist and splits the long text into short requirements. Each has scenarios. A scenario names its test.

The numbers 3, 5, 20 and 45 s come from `AGENT_LIMITS`. A change to a number needs a change to the spec.

No hand-written code stays: this change has none.
