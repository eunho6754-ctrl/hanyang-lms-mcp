# Dependencies

This bundle includes @cloudflare/workers-oauth-provider, @modelcontextprotocol/sdk, Zod, and their bundled dependencies. Versions are locked in package-lock.json. License notices are preserved in the generated bundle; license files are included in third-party-licenses/.

Source code is supplied in src/. The bundled deployment file is dist/worker.js. No real school credential, user data, or access token is included.

Tests use generated synthetic OAuth credentials. No real LMS network request is made during local tests.

Version 1.2.0 additionally bundles unpdf (including its serverless PDF.js build), fflate, fast-xml-parser and their runtime dependencies. Their license notices are included. Miniflare/esbuild are local development tools, not Worker runtime imports.

Version 1.4.0 adds htmlparser2 12.0.0 to parse school-issued signed LTI forms without executing HTML or scripts. Added package licenses are included in third-party-licenses/. Both npm and pnpm lockfiles record the dependencies.
