# Changelog

All notable changes to this package are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0-alpha.3] — 2026-12-25

### Changed

- The vault-backend contract is now re-exported from
  `@astra-lab-group/astra-dsh-vault` instead of being declared here, so the
  keyring and this package share one declaration of `VaultBackend`.

## [0.1.0-alpha.2] — 2026-12-18

### Changed

- Republished through the release workflow after the trusted publisher was
  bound, so the tarball carries a provenance attestation.

## [0.1.0-alpha.1] — 2026-12-18

### Added

- The first standalone release: the credential seam, split out of the
  `astra-harness` tree with the reference/key vocabulary, the record layer, the
  vault backend and the chained provider.
