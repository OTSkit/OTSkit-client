# Security Policy

This policy covers `@otskit/client`. `@otskit/core`, which reads and writes the proofs, has
[its own](https://github.com/OTSkit/OTSkit-core/blob/main/SECURITY.md); the other OTSkit
packages follow the
[organization policy](https://github.com/OTSkit/.github/blob/main/SECURITY.md).

## Reporting a vulnerability

Report it privately through GitHub:

https://github.com/OTSkit/OTSkit-client/security/advisories/new

If you cannot use GitHub, write to the contact address in the
[organization policy](https://github.com/OTSkit/.github/blob/main/SECURITY.md).

Do not open a public issue, pull request or discussion for a suspected vulnerability.

Please include the version or commit of `@otskit/client`, the runtime (Node.js or browser and
its version), the call you made and its options, what you expected and what happened, and a
minimal example if you have one. Do not send confidential documents or `.ots` proofs that belong
to real customers: a reduced or synthetic proof is enough.

A reasonable suspicion is enough to report. You do not need to rate the severity first.

## Supported versions

Security fixes ship in the latest published version only. Once 2.0.0 is published, that means
the latest 2.x release; 0.x versions receive no further fixes, and 1.0.0 to 1.0.4 were published
by mistake and were never supported.

Reports about older versions are still welcome, so that affected users can be told.

## What counts as a vulnerability

`@otskit/client` treats every `.ots` proof and every answer of a calendar or a block explorer as
untrusted. A report is in scope when a proof or a server answer alone:

- makes `verify()` answer `verified` for a proof that does not commit to the block the explorers
  report, or for another document than the one whose hash was given
- makes `stamp()` or `upgrade()` return a proof for another digest than the one they were given
- makes the client open a connection to a private, loopback or otherwise reserved address, or
  follow a redirect, without the option that allows it
- makes the client send the digest of your document anywhere else than to the configured
  calendars, or write it to the logger
- costs time, memory or requests far out of proportion to the documented limits
- runs arbitrary code or pollutes `Object.prototype`

A well-founded suspicion about the integrity of the official npm package or of its release
process is also in scope.

## Where the guarantee ends

These are the responsibility of the application that uses the library, or of the servers it
talks to. Report bugs in them as public issues:

- **What `verified` means.** The client checks a proof against the block that the explorers
  report. It does not check proof of work, confirmations or membership in the best chain: two
  explorers that lie together, or the one explorer you configure with `esploraUrl`, are believed.
- **Calendars and explorers.** Their availability and honesty, and what they do with the digests
  they receive.
- **Your own network.** An address that is public and also routed inside your organisation, and
  everything reachable once `allowPrivateCalendars` or `allowPrivateEsplora` is set.
- **Presence is not verification.** `upgrade()` reporting `complete` says a Bitcoin attestation
  is present, not that it was verified.
- **Process access.** Existing code execution, patched prototypes or globals, a replaced
  `fetch`, and a logger or signal of your own that misbehaves.

If you are unsure which component is at fault, report it privately and we will route it.

## What happens next

- We acknowledge your report within 7 days. If you hear nothing, use the other channel.
- We confirm the impact with you and coordinate privately with `@otskit/core` and dependent
  packages when they are affected.
- There is no fixed deadline for a fix; it depends on the impact. We disclose the
  vulnerability when a fixed version is published, and no later than 90 days after your report
  unless we agree otherwise with you.
- Fixes are announced as a
  [GitHub Security Advisory](https://github.com/OTSkit/OTSkit-client/security/advisories)
  with the affected and fixed versions, and credit to you if you want it.
