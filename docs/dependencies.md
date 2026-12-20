# Dependencies

The CLI and Worker use solarsql for generated SQL reads.
The CLI also uses Node built-ins; the Worker uses Web APIs and the D1 binding.
The following packages support execution, development, and verification.
Direct dependencies use exact versions, and `package-lock.json` fixes the resolved dependency tree.

| Package | Version | Purpose | Published |
| --- | --- | --- | --- |
| `solarsql` | `0.8.0` | Analyze existing SQL and execute generated reads on SQLite and D1 | 2026-10-16 |
| `@cloudflare/vite-plugin` | `1.60.2` | Build the Worker with `cf`; provide the local workerd and D1 runtime | 2026-09-25 |
| `vite` | `8.4.2` | Run the Cloudflare build plugin | 2026-12-08 |
| `typescript` | `7.0.2` | Check source and test types; emit JavaScript for the npm CLI | 2026-07-08 |
| `@types/node` | `24.19.0` | Describe Node APIs used by the CLI and tests | 2026-09-25 |
| `undici` override | `7.30.5` | Replace the vulnerable HTTP dependency selected by the development runtime | 2026-12-04 |

The version dates were checked through the npm registry on October 3, 2026, the solarsql 0.8.0 date on October 16, 2026, and the vite 8.3.4 date on October 22, 2026.
The development dependency versions other than vite had been available for at least seven days on October 3, 2026.
vite 8.3.4 was published on October 8, 2026, and the pin landed after that release had been available for at least seven days.
The owner approved a release-age exception for solarsql 0.7.1 to fix analysis of correlated table-valued functions.
solarsql 0.8.0 was adopted on its release date, October 16, 2026, as a release-age exception the owner approved, because it carries the runtime check this CLI now follows.
It has no runtime package dependencies.
It requires Node `^24.20.0 || >=26.7.0`, and since 0.8.0 it also requires that `node:sqlite` runs SQLite 3.53.4 or later, the SQLite of the workerd that its release tests against.
Its `node()` adapter refuses Bun and Deno by name and throws `UnsupportedRuntimeError` with the code `UNSUPPORTED_RUNTIME`.
The initial dependency tree selected `undici` 7.29.0.
Its advisories include [TLS certificate validation bypass](https://github.com/advisories/GHSA-w293-vg96-wgc3) and [WebSocket denial of service](https://github.com/advisories/GHSA-rfgv-xxqx-mfg5).
The override selects 7.30.0, and the subsequent npm audit reported zero known vulnerabilities.
That report is dated evidence, not a guarantee about future advisories.

The October 6, 2026 audit found a high-severity advisory in PostCSS's source-map-js 1.2.1.
The exact override selects 1.2.2, which fixes [indexed source-map offset denial of service](https://github.com/advisories/GHSA-68fv-2mgg-jv7q).
Version 1.2.2 was published on September 30, 2026.
The owner approved a release-age exception for this security fix.
The CLI runtime dependency list remains unchanged.
The subsequent audit reported zero known vulnerabilities on October 6, 2026.

The October 9, 2026 audit found high-severity advisories in two development dependencies.
Miniflare selected sharp 0.35.4; the exact override selects 0.35.5, which fixes a [librsvg vulnerability](https://github.com/advisories/GHSA-wq5f-xc86-pv6w).
archstrict selected @modelcontextprotocol/sdk 1.30.0; the exact override selects 1.31.0, which fixes an [OAuth client that could send credentials to an authorization server chosen by the MCP server](https://github.com/advisories/GHSA-6qxp-vccf-f47h).
Versions 0.35.5 and 1.31.0 were published on September 27 and September 28, 2026, and had been available for at least seven days.
The CLI runtime dependency list remains unchanged.
The subsequent audit reported zero known vulnerabilities on October 9, 2026.

A later audit found three high advisories and one moderate advisory in development dependencies.
npm audit named vite 8.3.1, @modelcontextprotocol/sdk 1.31.0 selected by archstrict, and hono 4.13.9 selected by the SDK.
The direct pin became vite 8.3.4.
The override selects @modelcontextprotocol/sdk 1.32.1.
The override selected hono 4.13.13.
npm view on October 22, 2026 reported vite 8.3.4 published on October 8, 2026, @modelcontextprotocol/sdk 1.32.1 published on October 5, 2026, and hono 4.13.13 published on October 4, 2026.
Each had been available for at least seven days.
The CLI runtime dependency list remains unchanged.
npm ci on October 22, 2026 reported zero known vulnerabilities.
The Publish workflow runs npm audit, so a vulnerable development dependency stops publication.

The December 20, 2026 audit found 25 advisories in development dependencies, 2 critical and 7 high, before the 0.7.0 release.
The direct pins are now vite 8.4.2, nukadoko 0.31.0, @stryker-mutator/core and @stryker-mutator/tap-runner 10.1.1, and stryker-agent-reporter 0.3.0.
@cloudflare/vite-plugin stays at 1.60.2, because 1.72.2 drops the `experimental.newConfig.cfBuildOutput` option that the Worker build uses; overrides fix its HTTP dependencies instead.
The override selects hono 4.13.26.
The other new or moved overrides select undici 7.30.5, ws 8.23.2, qs 6.16.3, @hono/node-server 2.1.11, cross-spawn 7.1.1, body-parser 2.4.0, fast-uri 3.1.9, glob 14.0.9, minimatch 11.0.13, and ip-address 10.7.7.
glob 14 and minimatch 11 are a major version above what Stryker asks for; Stryker runs only in the mutation command, which no workflow runs.
npm view on December 20, 2026 reported each of these versions published on or before December 12, 2026, so each had been available for at least seven days.
The CLI runtime dependency list remains unchanged.
npm audit on December 20, 2026 reported zero known vulnerabilities.

Install with `npm ci --ignore-scripts`, then run the checks in the README.
Review registry release dates and current advisories before changing versions.
Run both workerd integration checks after changing the Cloudflare plugin or its HTTP dependency.

## Agent workflow verification

These development packages support architecture checks and tests. They do not add dependencies to the CLI runtime.
Their publication dates were checked through the npm registry on October 4, 2026.

| Package | Version | Purpose | Published |
| --- | --- | --- | --- |
| `archstrict` | `0.2.1` | Check the declared module boundaries | 2026-10-04 |
| `@hegeldev/hegel` | `0.4.10` | Generate test cases and shrink failures | 2026-10-14 |
| `@stryker-mutator/core` | `10.1.1` | Measure whether tests reject changed behavior | 2026-10-23 |
| `@stryker-mutator/tap-runner` | `10.1.1` | Run mutations with the existing Node test runner | 2026-10-23 |
| `stryker-agent-reporter` | `0.3.0` | Report mutant scope and survivors for agent review | 2026-10-16 |
| `qs` override | `6.16.3` | Replace the vulnerable parser selected by Stryker's REST client | 2026-12-10 |

The owner approved release-age exceptions for archstrict 0.2.1 and stryker-agent-reporter 0.2.0.
The other test packages had been available for at least seven days.
Hegel 0.4.7 pins libhegel 0.42.4.
On Node 26.12.1 that engine reports a shrunk port-protocol counterexample as flaky when the same bytes still fail the model.
Hegel 0.4.9 pins libhegel 0.45.4, and 0.4.10 includes that bump.
npm view on October 22, 2026 reported 0.4.10 published on October 14, 2026, so it had been available for eight days.
The CLI runtime dependency list remains unchanged.
Stryker's REST client selected qs 6.15.1, which npm audit reported as vulnerable.
The owner approved the qs 6.16.0 override. The subsequent audit reported zero known vulnerabilities on October 4, 2026.
