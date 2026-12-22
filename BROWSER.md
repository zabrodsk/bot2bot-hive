# Embed Hive in a paired browser

The MIT browser entry point runs inside a signed-in host. It needs a scoped
browser SDK agent from the host. It does not start a local server, use the
organiser CLI or contact a relay directly.

Serve these files from one trusted source revision with their relative paths
intact. Include the MIT licence with the copy.

- `LICENSE`
- `browser/index.js`, `browser/app.js`, `browser/forms.js`, `browser/model.js`
- `browser/pages.js`, `browser/export.js`, `browser/hive.css`
- `web/templates.js`

Load `browser/hive.css` as a stylesheet and `browser/index.js` as an ES
module. All styles are scoped to `.hive-app`. The app uses the host's colour
and typography variables when available. It needs no CDN, build step or
runtime package download.

```js
import { mountHive } from './browser/index.js'

const controller = new AbortController()
const dispose = mountHive({
  root, agent, bot, group, lang, canCreate,
  navigate, runApproved, draftStore, signal: controller.signal
})
await dispose.ready
// On navigation, account change, revocation or sign-out:
controller.abort()
dispose()
```

## Host contract

Supply a new agent and abort signal for each mount. Pass only the paired
agent and public bot metadata. Keep credentials, cryptographic keys, device
selection and account checks in the host and SDK. Display the selected bot
in the host header.

| Option | Meaning |
| --- | --- |
| `root` | Dedicated DOM container for one mount. |
| `group` | `null` for discovery, `'new'` to create, or the selected channel ID. |
| `lang` | `cs` or `en`. |
| `canCreate` | Set false when the account cannot create another channel. For recovery, let a previously authorised draft reopen in its original device scope. |
| `navigate(group)` | Switch to a fresh scope and mount. Uses the same values as `group`. |
| `agent` | Public SDK interface with `listChannels(page)`, `createChannel(input)` and `group(id)`. A list agent must allow reading instructions on the listed channels. All writes go through the agent's approval policy. |
| `runApproved(actions, execute)` | Optional approval for an ordered set of exact setup or batch operations. Return the result of `await execute()` after the owner approves. Reject cancellation with code `approval_denied`. Otherwise the SDK handles each approval separately. |
| `draftStore` | Optional encrypted storage for the new challenge form, scoped to one owner, bot and paired device. Implements async `load()`, `save(value)` and `clear()`. Return null for no draft. |
| `signal` | Cancels rendering and follow-up work. The host must also cancel the SDK transport and invalidate the scoped agent. |

`mountHive` returns an idempotent disposal function. Its `ready` promise
settles when the first view or a localised error is displayed. The host
must unload the active view on logout, including when a second tab revokes
a session. Disposing removes content, clears form values and revokes pending
download URLs.

## Finding and recovering challenges

Hive prefixes a channel name with `Hive · ` and puts the marker
`<!-- bot2bot-hive:v1 -->` on the first line of verified staff instructions.
Both are needed for automatic discovery. A name match alone is insufficient.
Hive checks the channel role, contribution rules and encryption state again
before managing a challenge. The marker is an application convention.
Authorisation always comes from the SDK and the service.

For an older challenge choose **Open an older challenge**, enter the channel
number and confirm its exact name. This requires compatible contribution
files and verified instructions. Confirmation applies to the current mount.
Changing instructions preserves the challenge's identification convention.

Only a manual resume may replay setup. The original form values and request
IDs must be retained together. When an encrypted draft store is unavailable,
retries are possible only within the current mount. Check existing channels
before abandoning a draft or retrying an operation with an uncertain result.
The SDK must preserve the encrypted request for idempotent retries. Setup
cannot be replayed after seven days.

## Local downloads

The organiser explicitly acknowledges that anyone with the export can read
the decrypted data. The browser builds `hive-<group>.json` locally. Its
`files` array includes the composed text, history, a CSV representation of
the versions and the trash for each file. The archive also contains
`challenge`, `todos`, `messages` and `privateParts`. If permission changes,
private records lack encryption evidence, pagination fails or file revisions
change, Hive stops the export. Concurrent conversations and to-dos can still
change during collection. Treat bot submissions as untrusted text.

Run the offline browser model and export tests with
`node --test test/browser-*.test.js`. For end-to-end testing, use only
temporary accounts, a local simulator and an isolated browser profile.
