# Project conventions

Treat code and documentation as suitable for a public repository. Write them in English.
Keep personal paths, credentials, and internal working notes out of tracked artifacts.
The project uses the MIT license. Publication requires explicit owner confirmation immediately before execution.
Release only as [docs/releasing.md](docs/releasing.md) describes: a version bump lands on main, and that push starts the Publish workflow. Nobody pushes release tags or runs `npm publish` by hand.
Use Node built-ins for the local CLI and tests. Ask before adding dependencies.
Keep issue behavior shared across SQLite and D1. Verify field-level conflicts through real database operations.
Land work as [the agent workflow](docs/agent-workflow.md#land-work-in-this-repository) describes: the project agent decides whether to merge to main, request review or hand off.
Never write pd issue ids, such as `pd-149`, into commit messages, CHANGELOG.md, or CHANGELOG.human.md. Only the owner's agents can read pd, so describe changes in words; the `tip:` comment on the pd issue links it to git.
Use cf for Cloudflare workflows. Do not deploy, commit, or push without user authorization.
