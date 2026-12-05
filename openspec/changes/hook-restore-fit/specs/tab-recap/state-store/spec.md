## ADDED Requirements

### Requirement: The store is the owner's alone

The database file, its write-ahead files and its upgrade backups SHALL be readable and writable by their owner only (mode 0600),
in a folder only the owner can enter (0700). When the daemon starts it SHALL set its state folder to 0700 if it is not. A
read-only open SHALL change no mode.

#### Scenario: The daemon starts on a folder others can read

- **WHEN** the daemon opens its state in a folder at 0755
- **THEN** the folder SHALL be 0700, and the store and any write-ahead file 0600

#### Scenario: An upgrade backup

- **WHEN** the store is upgraded and a backup is taken
- **THEN** the backup SHALL be 0600 whatever the umask
