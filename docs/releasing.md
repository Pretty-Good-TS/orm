# Releasing

Pushing a tag `v<version>` to `Pretty-Good-TS/orm` publishes that version of
`@pretty-good/orm` to npm ([publish.yml](../.github/workflows/publish.yml)).

1. Set `version` in `package.json` and add its entry to
   [CHANGELOG.md](../CHANGELOG.md), on `master`, and push it.
2. Tag that commit and push the tag:

   ```bash
   git tag v0.1.0-alpha.2
   git push pretty-good v0.1.0-alpha.2
   ```

The workflow refuses a tag that does not match `package.json`, runs the CI
checks ([ci.yml](../.github/workflows/ci.yml): typecheck, lint, tests in four
shards, build), and publishes the tarball those checks built. A version with
a hyphen (`0.1.0-alpha.2`) goes to the dist-tag `alpha`, any other to
`latest`. A published version cannot be replaced: after a failed or wrong
release, raise the version and tag again. If a run fails before the publish
step, re-run it from the Actions page.

## npm trusted publishing

npm accepts the publish because it trusts this repository and workflow file,
through GitHub's OIDC token. No npm token is stored. The trusted publisher
is registered on npmjs.com, under the package's Settings, "Trusted
Publisher", GitHub Actions:

| Field | Value |
|---|---|
| Organization or user | `Pretty-Good-TS` |
| Repository | `orm` |
| Workflow filename | `publish.yml` |
| Environment name | leave empty |
| Allowed actions | select `npm publish` |

- The values are case-sensitive, and npm does not check them until the first
  publish.
- A new registration expires unless a publish succeeds within 2 days, so
  register it right before a release. An expired one is deleted and created
  again.
- `repository.url` in `package.json` must name the same GitHub repository.
- Renaming `publish.yml` breaks publishing until the new filename is
  registered.

**No provenance yet.** npm does not generate provenance statements from a
private repository. Once the repository is public, npm adds them to a trusted
publish without a change here.

(Read from npm's
[trusted publishing](https://docs.npmjs.com/trusted-publishers) documentation
on 2026-12-23.)

## Releases made by hand

| Version | Published | Commit | Note |
|---|---|---|---|
| `0.1.0-alpha.0` | 2026-12-21 | `8c90d16` | `publishConfig.tag` was ignored, so it went to `latest` |
| `0.1.0-alpha.1` | 2026-12-23 | `2889538`, tagged `v0.1.0-alpha.1` | from `master`, with `pnpm publish --tag alpha` |
