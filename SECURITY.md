# Security

Burl runs git on your computer with your credentials, so security problems matter. Thank you for reporting them carefully.

## Reporting a problem

Please **don't open a public issue**. Report it privately through GitHub instead:

1. Go to the [Security tab](https://github.com/vadimegorov13/burl/security) of this repository.
2. Choose **Report a vulnerability** ([direct link](https://github.com/vadimegorov13/burl/security/advisories/new)).
3. Say what the problem is, how to make it happen, which Burl version and system (macOS, Windows or Linux) it affects, and what someone could do with it.

Only the maintainer sees the report. You'll get an answer within a week, and we'll agree on when to make it public once a fix is out. You'll be credited in the advisory unless you'd rather not be.

## What counts

For example:

- Running commands or code that the user didn't ask for (through repository contents, file names, branch names, remote URLs, hooks Burl adds, or links).
- Passwords, tokens or passphrases leaking: the askpass relay between git and Burl's window, the keychain or credential store, logs, or update checks.
- Updates that could be replaced or tampered with.
- Reading or writing files outside the repository Burl was asked to work on.

Bugs in git itself, in your hosting service or in the system's web view are out of scope here; please report them to those projects. If you're unsure, report it anyway.

## Supported versions

Fixes go into the latest release. Burl updates itself, so please check you're on the newest version (Help › Check for Updates…) before reporting.
