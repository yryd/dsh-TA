# Release

This package is plain JavaScript. A release is a versioned npm package and a matching Git tag.

## 1. Prepare

```bash
npm ci
npm test
npm run check
npm pack --dry-run
```

`npm run check` verifies:

- package metadata and license
- `dsh.bundle` / web client manifest
- required public files
- no local absolute paths in shipped documentation or configuration

## 2. Version and changelog

1. Update `package.json` `version`.
2. Add the same version to `CHANGELOG.md`.
3. Commit the changes.

Use semantic versioning:

- `0.x.y` while the public surface is still moving
- `x.y.z` once the settings/config surface is stable

## 3. Tag and publish

```bash
git tag v0.1.0
git push origin v0.1.0
```

`.github/workflows/publish.yml` runs on `v*` tags:

1. checks that the tag equals `package.json.version`
2. skips a version already present on npm
3. installs dependencies, runs tests and release checks
4. publishes with npm trusted publishing (OIDC)

Prereleases such as `0.2.0-beta.1` publish under the `next` dist-tag. Stable
versions publish under `latest`.

No `NPM_TOKEN` is stored in the repository. Configure the npm package's
trusted publisher for this GitHub repository and workflow before the first
release. The package should also declare its `repository` URL so npm can link
the provenance to the source repository.

## 4. After publish

Verify:

```bash
npm view dsh-ta@0.1.0 version
```

Install the published version in a clean DSH profile:

```bash
dsh plugin --profile <profile> add dsh-ta
```

Then open **Settings → Ta** and confirm the panel can read and save the config.

## Rollback

Never republish the same version. If a release is broken:

```bash
npm deprecate dsh-ta@0.1.0 "use 0.1.1"
```

Publish a fixed patch version instead.
