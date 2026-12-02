# Local integration and browser tests

These tests run application routers with synthetic data and in-memory AWS service adapters.
`LocalEnvironment` blocks AWS SDK client construction. Browser checks use a fixture session and
forward BFF requests to the local test API; they do not require Cognito or AWS credentials.
Test identity headers are confined to this local fixture.

Install the API and web development dependencies described in
[QUICKSTART.md](../../QUICKSTART.md).

From the repository root, using the API development environment:

```sh
PYTHONPATH=api/src:tests/e2e api/.venv/bin/python -m pytest tests/e2e -q
NEXT_DIST_DIR=.next-minimal npm --prefix web run build
```

For the browser checks, start these two processes in separate terminals:

```sh
PYTHONPATH=api/src AGORA_ROLE=local AGORA_STAGE=dev AGORA_TABLE_NAME=fixture AGORA_BUCKET_NAME=fixture AGORA_AUTH_MODE=test api/.venv/bin/python tests/e2e/local_api.py
```

```sh
cd web
NEXT_DIST_DIR=.next-minimal npm run start -- --hostname 127.0.0.1 --port 18788
```

Run `node tests/e2e/browser.mjs` from the repository root with an installed Playwright module.
When it is installed outside the repository, set `AGORA_PLAYWRIGHT_MODULE` to its absolute package directory.
The default Chrome executable is `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`;
set `AGORA_CHROME_PATH` for a different installation. The test creates a temporary browser profile.

Results and screenshots go to `/tmp/agora-minimal-e2e` (override with `AGORA_E2E_OUTPUT`).
Both servers bind to loopback, on ports 18787 and 18788. Stop them after testing.

The tests cover registration state transitions, approval and rejection, owner-contact checks,
role-based access, automatic approval settings, Initializr source receipts, inventory and
deployment status, and Korean/English rendering. Results describe this local fixture environment.
