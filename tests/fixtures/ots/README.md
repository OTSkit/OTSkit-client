# Corpus of real `.ots` files

Timestamp files published as examples by the OpenTimestamps projects, copied without changes.
`tests/integration/corpus.test.ts` passes every one of them through the public client, and
`tests/live/live.test.ts` uses two of them against the public servers. They are test data only:
the npm package ships `dist` and nothing from this folder.

## Where the files come from

The same twenty files, the same `LICENSE` and the same `headers.json` as
`test/fixtures/ots/` of [OTSkit-core](https://github.com/OTSkit/OTSkit-core), copied on 2026-12-21.

| Folder                       | Repository                                                    | Commit                                     | Files                                                                    |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------ |
| `opentimestamps-client/`     | <https://github.com/opentimestamps/opentimestamps-client>     | `f3a9e92e4dcb89ed93396d71ec808b3290a438c4` | everything in `examples/`, `examples/sha1/` and `examples/invalid/` (17) |
| `java-opentimestamps/`       | <https://github.com/opentimestamps/java-opentimestamps>       | `81863915ea218354e9c84cae0c522b85d1dc9f91` | `examples/hello-world.txt.eth.ots`                                       |
| `javascript-opentimestamps/` | <https://github.com/opentimestamps/javascript-opentimestamps> | `c07ba8be0dae4e8721a84f32820abf7b2547a6ce` | `examples/osdsp.txt.ots` and `examples/ripemd160/README.md.ots`          |

## Licence

The three repositories are licensed under the GNU Lesser General Public License, version 3 or
later. `LICENSE` in this folder is the licence file of those repositories (the same file in the
three). It applies to the `.ots` files here, not to the rest of this repository, which is MIT.

## Where the expected values come from

Never from this library:

- The SHA-256 of each file, its file hash operation, its attestations and their block times are
  those python-opentimestamps (commit `8c3dc6fbdf6fcba054e78643e9df5eccd8c9fce4`) wrote into the
  `manifest.json` of OTSkit-core.
- `headers.json` holds the 80-byte Bitcoin block headers of the attested heights, fetched from
  <https://blockstream.info/api> on 2026-12-19, each one checked against its block hash.
- The status the client gives to each file follows from those facts and from the documented rules
  of `verify` (README, "Verifying a proof"); the table in the test is written by hand.
