# ZynClick development

See [API operations](docs/operations.md) for readiness, lifecycle maintenance and release checks.
See [Campaign portfolio reporting](docs/campaign-portfolio.md) for reporting filters, pagination and export semantics.
See [Support conversations](docs/support-conversations.md) for reply behavior and database release steps.

For AWS deployment with the original UI and the Amplify-provided HTTPS URL, see [AWS Amplify setup](docs/aws-amplify-setup.md).

The API, Next.js workspace and shared types use npm workspaces. Use Node.js 22.19 or newer and install dependencies from the repository root.

```sh
npm ci
npm run build
npm run lint
npm test
npm run test:runtime
```

The runtime smoke test starts an isolated API process and checks health, logout and unauthenticated access. Run the build first. It does not require a live database.

## Local services

Configure `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET` and `COOKIE_SECRET` for the API. Generate the Prisma client with `npm run db:generate --workspace apps/api`. The API defaults to port 3000 and `npm run dev --workspace apps/web` starts the web workspace on port 3001. Run `npm run dev --workspace apps/api` separately. Set `API_UPSTREAM_URL` (or `API_INTERNAL_URL`) for the web app proxy to reach the API.

The AI engine runs from `apps/api/ai-engine` with its `requirements.txt` installed. Run `uvicorn main:app --host 127.0.0.1 --port 8100` there. Set `BACKEND_BASE_URL` and `REDIS_URL` for its dependencies.

Optional gRPC is disabled by default. Set `AI_ENGINE_GRPC_ENABLED=true` and `AI_ENGINE_GRPC_BIND` to the desired internal bind address. The Node `scoreBatchGrpc` helper reads `AI_ENGINE_GRPC_URL`. The existing ad-serving path uses its local optimizer. The listener defaults to loopback. Non-local binds require TLS and an internal key. Configure AI_GRPC_TLS_CERT and AI_GRPC_TLS_KEY on the server, AI_GRPC_CA_CERT on the Node client, and the same AI_INTERNAL_API_KEY on both.

## AI regression tests

From `apps/api/ai-engine`, run `python -m unittest test_ctr_results test_grpc_adapter test_ai_http -v` after installing the Python requirements. Tests use mocks for model state and do not need Redis or a GPU.

To regenerate the checked-in gRPC bindings after changing `apps/api/proto/deepctr.proto`, run the following from the repository root with `grpcio-tools==1.68.1` installed.

```sh
python -m grpc_tools.protoc -I apps/api/proto --python_out=apps/api/ai-engine --grpc_python_out=apps/api/ai-engine apps/api/proto/deepctr.proto
```

## Operations

For server-side conversion ingestion, reporting and support integrations, see the [TypeScript SDK](packages/sdk/README.md). Run its local API integration check with `npm run test:sdk:integration`.

See [Operations](docs/operations.md) for readiness, lifecycle jobs, proxy configuration and analytics.
