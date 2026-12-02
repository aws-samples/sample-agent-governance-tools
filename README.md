# Agora: Agent Governance Tools

[English](README.md) | [한국어](README.ko.md)

Agora is a sample governance portal for registering, approving, deploying, and
managing access to AI agents, Model Context Protocol (MCP) tools, and skills using
Amazon Bedrock AgentCore. It demonstrates how builders can share agent assets,
review registrations, and control tool access through a common portal.

This repository, `sample-agent-governance-tools`, is intended for builders
evaluating agent governance in non-production environments.

> This is sample code, for non-production usage. You should work with your security and legal teams to meet your organizational security, regulatory and compliance requirements before deployment.

## What you can explore

| Capability | Sample behavior |
| --- | --- |
| Asset catalog | Register and discover MCP tools, agents, and skills with owner contact information and source versions. |
| Registration review | Review assets in an administrator approval queue; configure registration policies and duplicate reviews. |
| Agent Initializr | Generate agent source with pinned dependencies and verify its provenance for eligible automatic registration approval. |
| Build and deployment | Deploy MCP tools to AWS Lambda with AgentCore Gateway targets, and agents to AgentCore Runtime. |
| Tool access control | Combine agent-level tool approvals with user or group access grants. |
| Playground | Interact with agents and inspect execution logs. |
| Administration and audit | Inspect deployment status, compare tool configurations, and review invocation audit records. |

## Architecture

The default deployment Region is `us-east-1`. The portal uses Amazon ECS Express
Gateway Services for the web application and API. Registry, source storage,
identity, Runtime, and Gateway resources are configured in the same Region.

| Component | Implementation and responsibility |
| --- | --- |
| Web portal and backend for frontend (BFF) | Next.js 16; user and administrator views, Cognito sign-in, and server-side sessions in DynamoDB. |
| Application API | FastAPI; catalog, registration review, identity, deployment, playground, and monitoring operations. |
| Catalog and source storage | AWS Agent Registry, Amazon DynamoDB, and Amazon S3; asset metadata and versioned source snapshots. |
| Build and deployment | AWS CodeBuild, Amazon ECR, and job-specific IAM roles; build artifacts for Lambda and AgentCore Runtime. |
| Agent execution | AgentCore Runtime; agents invoke Amazon Bedrock models and access tools through AgentCore Gateway. |
| Tool authorization | Gateway REQUEST interceptor, an identity ledger in DynamoDB, and a Cedar policy engine. |
| Runtime authorization | A separate Lambda function with an IAM-authenticated Function URL. |

A typical flow is:

1. Sign in and register an asset or generate an agent with Initializr.
2. Finalize its source snapshot and evaluate the registration policy.
3. Review the registration when administrator approval is required.
4. Build and deploy the MCP tool or agent.
5. Configure the agent's tool approvals and the caller's access grants.
6. Invoke the agent in the Playground and inspect execution and audit records.

See the [architecture guide](docs/architecture.md) for component paths and data flows.

## Getting started

### Prerequisites

| Requirement | Purpose |
| --- | --- |
| Python 3.12 and [uv](https://docs.astral.sh/uv/) | API development environment used by the Quickstart. |
| Node.js 22 and npm | Web portal and infrastructure tooling. |
| AWS CDK CLI v2 | Infrastructure synthesis and deployment. |
| Docker with its daemon running | Portal image builds and the Python asset bundling fallback. |
| AWS credentials for the target environment | Resource lookups, deployment, and application access to AWS services. |
| Access to AWS Agent Registry and the required AgentCore and Bedrock services | Catalog, runtime, gateway, and model operations in the target account and Region. |

**Local execution also uses AWS resources.** Both the API and web BFF need AWS
credentials; the BFF stores authentication sessions in DynamoDB. Prepare the
resources and configuration before starting either process.

### Setup sequence

1. Follow [QUICKSTART.md](QUICKSTART.md) for dependency installation, lint, builds,
   tests, CDK synthesis, and local startup commands.
2. Follow the [deployment prerequisites](docs/bootstrap-prerequisites.md) to
   configure foundation resources, Registry, Cognito, and stack dependencies.
3. Fill in [api/.env.example](api/.env.example) and
   [web/.env.example](web/.env.example) through the local configuration files
   described in the Quickstart. Keep credentials and local configuration out of Git.
4. Configure matching portal/API origins, Cognito callback and logout URLs, and
   source-bucket CORS settings.
5. Start the API and web portal using the Quickstart. Their default local ports
   are `9100` and `3000`, respectively.

The application CDK entry point is `infra/bin/agora.ts`. The hosted portal uses
the separate `infra/bin/portal-express.ts` entry point. Specify the intended stage
explicitly, such as `-c stage=dev`; the CDK stage default is `prod`.

The detailed setup and operations guides currently use Korean. This README and
[README.ko.md](README.ko.md) provide matching English and Korean overviews.

## Governance and security behavior

### Registration policies

Administrators manage these settings at `/admin/settings`:

| Setting | Default | Scope |
| --- | --- | --- |
| Automatic duplicate review | ON | Checks for similar assets; does not itself change approval status. |
| Automatic MCP registration approval | OFF | New MCP registrations with owner contact information. |
| Automatic Initializr agent approval | ON | New generated agents that match verified source provenance and pass deployment validation, with owner contact information. |

Sources that do not meet automatic approval conditions and redeployments use the
administrator approval queue. Registration approval and tool invocation
permissions are managed separately. See [registration approval](docs/mcp-registration-approval.md).

### Tool authorization

| Check | Question |
| --- | --- |
| Agent tool approval | Is this agent approved to invoke this tool and version? |
| Caller access grant | Is this user or group allowed to invoke this asset operation? |

The Gateway REQUEST interceptor evaluates agent approvals and caller grants
against the identity ledger. Missing required approvals or grants result in a
denied invocation. Cedar evaluates the rewritten request after the interceptor;
its shared policies enumerate tool names, while the ledger holds agent-specific
authorization decisions.

The default Gateway configuration is `ENFORCE` with the REQUEST interceptor
enabled. `LOG_ONLY` is for policy observation. Tool authorization enforcement
requires both `ENFORCE` and the interceptor. Runtime authorization requests use
SigV4 with an `AWS_IAM` Function URL.

## Repository structure

```text
api/          FastAPI backend, Python dependencies, and API tests
web/          Next.js portal, BFF, user views, and administrator console
infra/        AWS CDK applications and infrastructure validation scripts
docs/         Architecture, configuration, operations, and design decisions
tests/        Cross-component test scenarios
```

API domains live in `api/src/agora/domains/`; shared contracts and dependency
assembly live in `api/src/agora/shared/`.

## Documentation

The guides below currently use Korean unless marked otherwise.

| Guide | Contents |
| --- | --- |
| [Quickstart](QUICKSTART.md) | Installation, build, lint, tests, synthesis, and local startup. |
| [Deployment prerequisites](docs/bootstrap-prerequisites.md) | First installation, required inputs, authentication, and endpoint configuration. |
| [Architecture](docs/architecture.md) | Components, registration and execution flows, and retention settings. |
| [Infrastructure](infra/README.md) | CDK stacks, Gateway configuration, and Runtime authorization. |
| [Dependencies](docs/dependencies.md) | Project dependencies. |
| [Registration approval](docs/mcp-registration-approval.md) | Registration settings and recovery. |
| [Build operations](docs/build-operations.md) | Build lifecycle, recovery, retention, and cleanup. |
| [Source snapshot design](docs/adr/0035-version-bound-source-snapshots.md) | Source versioning and integrity checks. |
| [Runtime authorization permissions](docs/runtime-authorization-permissions.md) | Authorization function roles and permissions. |
| [Contributing (English)](CONTRIBUTING.md) | Development contributions and security reporting. |

## Costs and cleanup

Deploying and using this sample incurs AWS charges. Cost depends on ECS Express,
AgentCore Runtime and Gateway, Bedrock model invocation, CodeBuild, ECR, S3,
DynamoDB, CloudWatch, and other provisioned resources. Model choice, execution
time, storage, usage, and Region affect the total. Consult [AWS pricing](https://aws.amazon.com/pricing/).

To clean up, first delete user-created agents and MCP assets through the portal
and confirm that their jobs have finished. Then remove the portal and application
stacks in reverse dependency order. Retained resources, Object Lock-protected
objects, images, and logs may remain after stack deletion and continue to incur
charges. Follow the [build operations guide](docs/build-operations.md) and each
resource's retention settings to complete cleanup.

## Contributing and security reports

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security vulnerabilities through the
[AWS vulnerability reporting process](https://aws.amazon.com/security/vulnerability-reporting/).
Do not disclose them in public issues or pull requests.

## License

This sample is licensed under [MIT No Attribution (MIT-0)](LICENSE).
Third-party components retain their own licenses; see
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
