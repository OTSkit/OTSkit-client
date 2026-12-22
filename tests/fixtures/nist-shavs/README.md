# NIST test vectors for SHA-256

Response files of the Secure Hash Algorithm Validation System (SHAVS), for byte-oriented
implementations, copied without changes: 65 messages from 0 to 64 bytes and 64 of up to 6400
bytes. `tests/unit/sha256.test.ts` runs every one of them through the chunked SHA-256 of the
browser entry. They are test data only and are not in the npm package.

Source: <https://csrc.nist.gov/projects/cryptographic-algorithm-validation-program/secure-hashing>,
"SHA Test Vectors for Hashing Byte-Oriented Messages":
<https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/shs/shabytetestvectors.zip>

Acquired on 2026-12-22. SHA-256 of the archive:
`929ef80b7b3418aca026643f6f248815913b60e01741a44bba9e118067f4c9b8`.

NIST says these files "can be used to informally verify the correctness of secure hash algorithm
implementations". Passing them is not a FIPS validation.
