# Changelog

## 0.2.0

- Added `foreground` and `idle` for interactive Windows sessions. The first caller in line waits for 10 seconds without input before acquiring the lock.
- Added `wait` and `queue` on Windows, macOS and Linux. A waiting ticket can time out or be cancelled. An acquired lock still requires its own release ID.
- Made `take` yield to visible queued callers. It remains a single immediate attempt.
- Added local CLI history and statistics, including separate counts for user activity and queue contention. Logging is on by default. Set `DESKTOP_TURN_LOG=0` to disable new writes.
- Added a five-agent terminal demo and tests for queue order, interruptions, activity checks and logging.

The lock directory, record format, roles and release IDs are compatible with 0.1.1. Finish open turns and update all callers together. Earlier versions ignore waiting tickets.

## 0.1.1

- Included the MIT license in the standalone script and the repository.
- Added read-only `doctor` reports for the directory, configuration source, record validity and age.
- Added `--help --pretty` while keeping the default machine-readable command interface.
- Added isolated Node.js and PowerShell integration examples, bilingual setup instructions and interruption guidance.
- Added a sustained contention test covering 800 attempts across eight processes, with an independent overlap check.
- Recheck denied reads and briefly retry transient Windows directory errors during handoff. Normal contention still returns immediately. Persistent permission failures still block access.

The default data directory, on-disk marker, role derivation and release rules are unchanged from 0.1.0. No migration is required between these two versions.

## 0.1.0 · Initial standalone version

- Introduced shared per-user storage, manual and generated roles, JSON error codes and isolated concurrency tests.
- Kept the runtime in one Node.js file without third-party dependencies.
