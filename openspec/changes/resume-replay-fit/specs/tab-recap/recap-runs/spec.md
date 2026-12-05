## ADDED Requirements

### Requirement: A moved transcript keeps the furthest cursor of the session

A lane can hold a cursor for another transcript path of the same agent that is further than the cursor of the path it reads. Then the
reader SHALL start from the further cursor when the two files have the same bytes up to it. When the other file is gone, a Claude
transcript SHALL start from the further cursor if three things are true. The two base names are the same. The new file is at least as
long as the cursor. A line ends at the cursor. A daemon restart SHALL NOT stop the carry.

#### Scenario: Claude Code moves the transcript back after a resume

- **WHEN** a lane holds a cursor of 15 MB for path A and of 25 MB for path B of the same session
- **AND** path B is gone and path A now holds the whole transcript
- **THEN** the next run SHALL read path A from 25 MB, and SHALL NOT read the earlier turns again

#### Scenario: Another file

- **WHEN** the other file has other bytes before the cursor, or it is gone and its base name differs
- **THEN** the reader SHALL keep the cursor of the path it reads
