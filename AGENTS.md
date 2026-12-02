# Repository Guidelines

## Project Structure & Module Organization

This directory is currently empty and has no Git metadata, source code, tests, or assets. Treat the structure below as a starting convention when adding the first implementation:

- `src/`: application code, grouped by feature or responsibility.
- `tests/`: automated tests mirroring the source layout.
- `docs/`: architecture, setup instructions, and contributor documentation.
- `assets/`: static files used by the application or documentation.

Create directories only when needed. Update this guide when the actual structure is established.

## Build, Test, and Development Commands

No build system, package manifest, or runnable commands exist yet. When introducing tooling, document exact installation, local development, build, test, and lint commands in `README.md`. Specify required runtime versions and working directories. Verify each command before documenting it; commands such as `npm test` are not currently available.

## Coding Style & Naming Conventions

Follow the selected language’s standard conventions and configure its formatter and linter with the first implementation. Keep indentation consistent within each file. Use descriptive names, small modules, and test filenames that correspond to the code they exercise. Commit formatting configuration so contributors can reproduce checks locally.

## Testing Guidelines

No testing framework or coverage threshold is configured. Introduce an appropriate framework alongside executable code. Cover expected behavior, error handling, and meaningful boundary cases. Keep tests deterministic and document any external dependencies or credentials required for integration tests.

## Commit & Pull Request Guidelines

No Git history is available to establish existing commit conventions. Use concise, imperative commit subjects, such as `Add project setup instructions`. Keep changes focused.

Pull requests should explain the problem, resulting behavior, and validation performed. Link relevant issues and include screenshots for visible UI changes. Identify checks that could not be run and explain why.

## Security & Configuration

Keep credentials and local configuration out of version control. Provide placeholder values in example configuration files and document required environment variables when they are introduced.
