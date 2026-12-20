# Helmwart Homebrew tap

```bash
brew tap kodymike/helmwart
brew trust kodymike/helmwart
brew install helmwart
helmwart --version
```

The `brew trust` line is not optional. Homebrew 6 refuses to load a formula
from a third-party tap until you say you trust it — without it `brew install`
stops with *"Refusing to load formula … from untrusted tap"*. It is asked once
per tap.

`helmwart` is design-time threat modeling for agentic-AI systems, in your CI. It
reads a real agent config — MCP, n8n, LangGraph, CrewAI and more — and reports
its threat model against OWASP Agentic Top 10, MAESTRO and MITRE ATLAS,
including the lethal-trifecta reachability check.

## What this installs

A single self-contained native binary, matched to your architecture. No Node
runtime is required. The formula fetches the same platform tarball npm serves,
so there is one set of bytes behind both install routes.

The macOS binaries are signed with a Developer ID and notarised by Apple.

## npm works too

```bash
npm i -g helmwart
```

Same binary, same version. Use whichever fits your machine.

## This file is generated

`Formula/helmwart.rb` is produced by `scripts/update-formula.mjs` in this
repository. Do not edit it by hand: four URLs and four SHA-256 values change
every release, and a hash somebody retyped is a hash nobody can trust.

The workflow `.github/workflows/update-formula.yml` runs every three hours. If
npm has a newer `helmwart`, it:

1. downloads the four platform tarballs from npm and checks each one against
   the registry's sha512, the binary's `.sha256` file and the release
   `manifest.json` (which must record the macOS binaries as signed and
   notarised);
2. rewrites the formula with the tarballs' SHA-256;
3. runs `ruby -c`, `brew style`, `brew audit --strict --online`,
   `brew install` and `brew test`;
4. commits `helmwart <version>` to `main` with the workflow's own token.

It never moves the formula to an older version and does nothing when the
formula is current. To update at once, run the workflow from the Actions tab,
or `gh workflow run update-formula.yml -R KodyMike/homebrew-helmwart`.

To run it by hand: `node scripts/update-formula.mjs [--version X.Y.Z]`.
