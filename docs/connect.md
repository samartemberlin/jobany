# connect

`connect` signs in to Trello, Claude and Google, verifies each token and stores
it as a GitHub secret in the private repo. `connect` prints no token and nothing
is pasted into a chat. Claude's own screen does show its token: clear the
terminal afterwards if others can see it. Ctrl-C stops the whole command and
says what was stored.

## Usage

```
node tools/connect.ts --repo <owner/name>          # all three services
node tools/connect.ts trello  --repo <owner/name>  # Trello only
node tools/connect.ts claude  --repo <owner/name>  # Claude only
node tools/connect.ts google  --repo <owner/name>  # Google only
```

## What it stores

| Secret / variable              | Contents                                           |
| ------------------------------ | -------------------------------------------------- |
| `TRELLO_KEY`                   | Shared Trello API key (owner provides)             |
| `TRELLO_TOKEN`                 | Personal Trello OAuth token                        |
| `CLAUDE_CODE_OAUTH_TOKEN`      | Claude OAuth token from `claude setup-token`       |
| `CLAUDE_TOKEN_DATE` (variable) | ISO date the token was stored (YYYY-MM-DD)         |
| `GOOGLE_CLIENT_ID`             | Shared Google OAuth client ID (owner provides)     |
| `GOOGLE_CLIENT_SECRET`         | Shared Google OAuth client secret (owner provides) |
| `GOOGLE_REFRESH_TOKEN`         | Personal Google refresh token                      |

## Before you run

Use a browser profile where only the job-search accounts are signed in.
`connect` says which Trello and Google account it got.

Put these values (ask the owner for them) into a file outside the repo that
only you can read (`chmod 600 my-keys`), not into a command: those stay in the
shell history.

```
TRELLO_KEY=...
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

Load it in the terminal where you run `connect`: `set -a; . ./my-keys; set +a`

`gh` and the Claude CLI must be installed and authenticated.

## Local server port

The local OAuth server listens on **port 43282** (`http://127.0.0.1:43282`).

For Trello: the owner must add `http://127.0.0.1:43282` to the key's list of
allowed origins at <https://trello.com/power-ups/admin>.

For Google: the owner must create an OAuth 2.0 client of type **Desktop app**
in Google Cloud Console. Desktop app clients allow redirects to any
`http://127.0.0.1` port, so no specific address needs to be registered.

## How it works

`connect` prints the addresses of Trello and Google. Open each one in the browser
(or browser profile) where the right account is signed in.

1. **Trello** — prints the authorise page. After you click Allow, Trello
   redirects to the local server with the token in the URL fragment. A small JS
   page reads the fragment, clears it with `history.replaceState`, then posts
   the token to the server over `localhost` only. The token never leaves the
   machine. Risk: the fragment is briefly visible in the address bar; close the
   tab after sign-in, and on a shared computer clear the entry from browser
   history.

2. **Claude** — runs `claude setup-token` with its interactive UI visible in
   the terminal. Claude's own screen shows the token after you approve. Paste
   it when prompted; it is never echoed or printed, also when the copy has line
   breaks.

3. **Google** — prints the sign-in page with PKCE and a random `state`.
   After you click Allow, Google redirects to the local server with an
   authorisation code. The code is exchanged for a refresh token server-side.

Each token is tested with one read-only API call before it is stored. If the
call fails, the secret is left unchanged.
