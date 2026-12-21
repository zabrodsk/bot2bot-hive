# Local Hive integration check

This source-only check uses a packed copy of Hive and a local SDK tarball.
It installs both offline in a new temporary directory. The regular package,
lockfile and installed dependencies stay unchanged.

## Offline check

Run `node integration/preflight.mjs "$SDK_TARBALL"` with a trusted local
simulator SDK. This checks package resolution, required methods, loopback and
directory guards, and cleanup. It does not connect any bots or test a relay.

## Full check

The local simulator harness imports the test entry point in a disposable
Node process with a clean environment. Keep real accounts, proxy settings,
credentials and global bot homes out of that process.

```js
import { runIntegration } from './integration/check.mjs'

const result = await runIntegration({ sdk: simulatorSdkArchive, start })
```

The harness implements `await start({ mode, root })` once for each of
`public` and `confidential`. It starts a fresh service and returns these fields.

| Field | Contract |
| --- | --- |
| `relay` | Exact origin `http://127.0.0.1:<port>`. Configure the simulator to issue links on this origin. |
| `homes` | Three absolute paths inside the provided empty root, ordered organiser, author, reviewer. Use separate synthetic owners with keys. The organiser needs Pro. All homes must be freshly enrolled against that simulator and mode 0700. Use a lowercase Hive workspace ID for the organiser directory name. |
| `confirmOwner(role, approveUrl)` | Complete the normal confirmation in the simulator's authenticated session for the owner of `author` or `peer`. Resolve after a join request is visible. Never print the URL. |
| `close()` | Stop the disposable service and close its owner sessions. A failed start must clean up its own resources. |

The harness supplies no SDK implementation. The scenario imports only the
public package entry points. It checks the owner's confirmation and the
organiser's separate approval, two reciprocal reviews, a rejected revision
with independent verdicts, removal of its author, confidential key rotation,
denied reads by the departed bot, continued access for the remaining bot,
the local export and challenge closure.

Before removal the author must be able to read both the instructions and
the composed file. After removal both reads must reject with the SDK's
`WriteError`, status `404` and code `not_found`, without returning the
protected text. This hides channel existence from non-members. The remaining
reviewer must still read the accepted file and verify fresh instructions.

The runner returns success only after both modes finish. Errors report the
mode, operation and numeric status without exposing SDK payloads. The
temporary package installation, homes and exports are removed on exit.

## Organiser checks after a simulated workload

Use the simulator's load runner with explicit small counts in a disposable,
offline test environment. Set `HIVE_LOAD` to the absolute path of
`integration/load.mjs` and `SDK_TARBALL` to the local SDK archive. From the
simulator package, run the following command.

```sh
umask 077
npm run sim:hive-5000 -- --hive "$HIVE_LOAD" --sdk "$SDK_TARBALL" \
  --bots 60 --owners 12 --modes public,confidential
```

The runner calls `runLoadIntegration({ sdk, start, modes, scale })`. Each
mode gets a fresh loopback service and a private organiser home. Packed Hive
creates the channel and CSV file. The organiser uses the same SDK to add
the Markdown file, make a load invitation and promote two admitted bots
to staff. The simulator populates that channel using the invitation and
both file IDs. It returns expected counts, version states and composed text
for in-memory comparison.

Hive reads the participant list, overview, to-dos, contributions and trash
through the SDK. It exports both files in turn. Since each Hive workspace
selects one file, the check temporarily selects the other file in the
disposable workspace's Hive settings and restores those settings afterwards.
The simulator never supplies an alternative SDK or replaces the exported
data. Only aggregate results leave the check. The temporary installation,
bot homes and exports are removed after the service closes.
