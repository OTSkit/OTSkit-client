# Contributing to OpenTimestamps Client SDK

Thank you for your interest in contributing! This guide will help you get started.

## Code of Conduct

Be respectful, inclusive, and professional in all interactions.

## How to Contribute

### Reporting Bugs

A suspected vulnerability is not a bug report: do not open an issue for it, follow the [security policy](https://github.com/OTSkit/OTSkit-client/blob/main/SECURITY.md).

1. Check if the bug already exists in [Issues](https://github.com/OTSkit/OTSkit-client/issues)
2. Include:
   - Clear description
   - Steps to reproduce
   - Expected vs actual behavior
   - Environment details (Node version, OS, etc.)

### Suggesting Features

1. Open an issue with the `enhancement` label
2. Describe the feature and use case
3. Discuss implementation approach

### Pull Requests

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Make your changes
4. Add tests for new functionality
5. Ensure all tests pass: `npm test`
6. Run linter: `npm run lint`
7. Commit with conventional commits format
8. Push and create PR

## Development Setup

Use Node.js 24.15+ (24.x LTS recommended) to install development dependencies and build the SDK. The development toolchain supports Node.js `^22.22.2 || >=24.15`.

The published SDK supports Node.js 22.12+, the same as `@otskit/core`. CI runs the tests on Node.js 22, 24 and 26 and loads the built package with `import` and with `require()` on Node.js 22.12.0, the lowest version accepted.

```bash
# Clone repository
git clone https://github.com/OTSkit/OTSkit-client.git
cd OTSkit-client

# Install dependencies
npm install

# Run tests
npm test

# Run tests in watch mode
npm run test:watch

# Mutation testing: breaks the code on purpose and reports what no test notices (~2 min)
npm run mutation

# The client against the public calendars and block explorers (not part of `npm test`; stamps one
# random digest). Set OTS_PYTHON_BIN to the `ots` of opentimestamps-client to also check that the
# reference client reads what this one writes. CI runs it once a week (.github/workflows/live.yml).
npm run live:check

# Build
npm run build
```

## Commit Message Format

Use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <description>

[optional body]

[optional footer]
```

**Types:**

- `feat`: New feature
- `fix`: Bug fix
- `docs`: Documentation changes
- `test`: Test additions/changes
- `refactor`: Code refactoring
- `perf`: Performance improvements
- `chore`: Build process or tooling changes

**Examples:**

```
feat(client): add custom calendar support
fix(retry): correct exponential backoff calculation
docs(readme): add browser usage example
test(circuit-breaker): add concurrent request tests
```

## Testing

- Write tests for all new features
- Keep `npm run coverage` passing: its floors (in `vitest.config.ts`) sit just under what is measured
- A test never leaves the machine: a request without a handler, or a name that is not `localhost`, fails it
- Use descriptive test names
- Test both success and error paths
- Assert what the code did (the proof's contents, the requests sent, the error and its data), not only that something came back or something was thrown; lint and `expect.requireAssertions` reject tests that cannot fail
- No test waits on the real clock or asks a real DNS server

## Code Style

- Follow existing code style
- Use TypeScript strict mode
- Add JSDoc comments for public APIs
- Keep functions focused and testable

## Release Process

Releases are automated via semantic-release:

1. Merge PR to `main`
2. CI runs tests and builds
3. semantic-release analyzes commits
4. Version bumped, changelog updated, npm published

## Questions?

Open an issue or discussion on GitHub.
