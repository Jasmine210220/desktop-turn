# Changelog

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
