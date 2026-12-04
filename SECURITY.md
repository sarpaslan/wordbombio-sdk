# Security

## Reporting a vulnerability

Report it privately through GitHub: open the repository's Security tab and choose "Report a vulnerability", or go straight to https://github.com/sarpaslan/wordbombio-sdk/security/advisories/new. Don't open a public issue, and don't share details anywhere else until a fix is out.

Include:

- the package version (`npm ls @wordbombio/sdk`) and Node version
- what an attacker can do, and what they need first
- steps or code that show it

This covers the package: its code, its CLI and MCP server, and how it handles keys and tokens. If the package led you to a problem in the Word Bomb servers or website, report that the same way. Never test against other players' accounts, applications or data.

You'll get a reply in the advisory. Fixes ship as a new release, and the advisory is published once the release is out.

## Supported versions

Only the latest release gets fixes. Upgrade to it before reporting.

## A leaked key

An application key works like a password for that application. If one leaks, whether it was committed to git, pasted in an issue, or shown in a log or screenshot:

1. Open the application in the Applications tab at https://wordbomb.io/bots and reset its key. The old key stops logging in right away.
2. Put the new key in your `.env` and restart your application.

Deleting the commit or the message isn't enough, because copies stay in git history, forks and caches. Reset the key first.

A leaked key isn't a vulnerability in the package, so there's nothing to report.
