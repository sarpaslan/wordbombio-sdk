# Contributing

Bug fixes and small improvements are welcome as pull requests. For a new feature, open an issue first: the package can only do what the Word Bomb servers allow applications to do, so many features need a server change before they can land here.

## Setup

You need Node 22.16 or newer. The package itself runs on 22.12, but its tests and build load the player store, which needs 22.16.

```sh
git clone https://github.com/sarpaslan/wordbombio-sdk.git
cd wordbombio-sdk
npm ci
```

- `src/` is the package. `src/index.ts` is the public entry, and `src/cli.ts` is the `wordbomb` CLI.
- `examples/` import `@wordbombio/sdk` the way a user's code does. `tsconfig.json` maps that name to `src/index.ts` and `tsx` follows the mapping, so examples run against your working copy without a build.
- `AGENTS.md` is the full reference that coding agents read to use the package. `README.md` is the overview for people.

## Running code

Put the key of an application you own in a `.env` file at the repo root. It's gitignored.

```sh
WORDBOMB_KEY=wbb_...
```

Then run an example, the CLI or the MCP server from source:

```sh
npm run example examples/simple.ts
npx tsx src/cli.ts whoami
npm run mcp
```

Test with an application made for testing, not one players rely on, and in rooms you created. The acceptable use rules in [AGENTS.md](./AGENTS.md#acceptable-use) apply to tests too.

### The local target

`WORDBOMB_TARGET=local`, or `target: "local"` in `WordBomb.connect`, points the game server at `localhost` (`http://localhost:2567`) and client uploads at a modes Worker on the same machine (`http://127.0.0.1:8791`). It keeps every other service (social, player and ws2) on production:

```sh
WORDBOMB_KEY=wbb_...
WORDBOMB_TARGET=local
```

It only works when a Word Bomb game server, and for `bot.mode` the modes Worker too, runs on your own machine, so it's for maintainers testing package changes together with game server changes. Everyone else tests against `prod`, the default.

## Rules

Reviews check these.

- No code comments. Name things so the code reads on its own.
- ASCII hyphens only, in code and docs. No en or em dashes.
- No `as any`. Narrow the type instead.
- No secrets in the repo: no keys, tokens or `.env` contents, not even in examples. Examples read the key from the environment.
- Keep `AGENTS.md` in sync with every public API or event change, in the same pull request. Agents learn the package from it, so a change it doesn't describe doesn't exist for them.
- Add a line to `CHANGELOG.md` under `## Unreleased` (start that section at the top if it isn't there) for anything users would notice.
- Open an issue before adding a runtime dependency.
- Commit messages are one short subject line that says what changed.

## Checks

Run these before opening a pull request. CI runs them too, on Node 22 and 24.

```sh
npm run typecheck
npm run build
npm pack --dry-run
```

`typecheck` covers `src/`, `examples/` and `tsup.config.ts` without writing anything. `build` writes `dist-next/` and swaps it into `dist/` when it is complete, so a linked game never sees half of it. `npm pack --dry-run` lists what would be published.

## Releases

Maintainers release by setting `version` in `package.json`, renaming `## Unreleased` in `CHANGELOG.md` to `## <version> - <date>`, committing, and pushing a `v<version>` tag. The release workflow runs the checks, publishes to npm with provenance, and creates the GitHub release from that changelog entry. `npm publish` from a laptop fails on purpose, because provenance needs CI.
