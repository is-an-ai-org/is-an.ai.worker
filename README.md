# is-an.ai API

The API runs on AWS Lambda behind API Gateway in `ap-northeast-2`.
The repository name is historical; it is not a Cloudflare Worker deployment.

| Component | Implementation |
|---|---|
| API | `src/lambda.ts` → Hono, Lambda `is-an-ai-api` |
| Users, domains, OAuth state | DynamoDB (`src/adapters/aws.ts`) |
| Site uploads | S3 presigned URLs |
| Site serving | CloudFront + Lambda@Edge (`hosting-lambda/`, `us-east-1`) |
| Secrets | AWS Secrets Manager |
| DNS changes | `is-an-ai-org/is-an.ai` → GitHub Actions → PowerDNS |

## Build and test

```sh
npm ci
npm run typecheck
npm test
```

Tests use synthetic Lambda events and mocked AWS/GitHub clients. They do not
read production credentials or modify cloud resources.

`npm run build` creates `dist/api-lambda.zip` and `dist/hosting-lambda.zip`.
Dependencies are bundled in the ZIPs.

## Deployment

For an API code update, use an authenticated AWS CLI session for the intended account:

```sh
npm run deploy
```

This updates the API function code only. It does not update Lambda environment
variables, Secrets Manager, Lambda@Edge versions, or CloudFront associations.

Account tiers are stored on items in the existing DynamoDB users table. Before
replacing a deployment that grants an account a higher limit in code, set that
account's tier to `pro` on its existing DynamoDB item. The
[account tier API](API.md#account-tier-api) uses its own key,
`account_tier_admin_key` in Terraform.

Infrastructure is defined in `infra/`, and its Terraform state is in the private
S3 bucket `is-an-ai-terraform-state`. Use credentials for that account:

```sh
eval "$(aws configure export-credentials --format env)"
npm run build
cd infra
terraform init
terraform plan
```

`terraform.tfvars` is not in Git. Its values are in the API Lambda's environment
variables and the `is-an-ai/app-secrets` secret. Do not start from an empty
state; it does not adopt the running resources.

A full apply also uploads the Lambda packages in `dist/`, including the
Lambda@Edge functions that serve every site. Use `-target` for a change that
should not deploy them.

GitHub organization settings belong in the API Lambda environment. GitHub App
credentials and JWT keys must belong to the current deployment. See
[the organization migration guide](docs/ORG-MIGRATION.md).

The `drizzle/` files describe the former D1 schema and are retained as historical
reference. They are not used by the AWS runtime. The separate `hosting-worker`
repository is also the former Cloudflare implementation.
