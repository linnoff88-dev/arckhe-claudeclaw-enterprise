#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { NetworkStack } from '../lib/network-stack.js';
import { StorageStack } from '../lib/storage-stack.js';
import { SecretsStack } from '../lib/secrets-stack.js';
import { DynamoStack } from '../lib/dynamo-stack.js';
import { IamStack } from '../lib/iam-stack.js';
import { GuardrailsStack } from '../lib/guardrails-stack.js';
import { ComputeStack } from '../lib/compute-stack.js';
import { ObservabilityStack } from '../lib/observability-stack.js';
import { MessagingStack } from '../lib/messaging-stack.js';
import { SecurityStack } from '../lib/security-stack.js';
import type { DeployTier } from '../lib/constants.js';

const app = new App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT ?? process.env.AWS_ACCOUNT_ID,
  region: process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? 'us-east-1',
};

// Tier is read from either DEPLOY_TIER (legacy) or the new CCE_TIER env.
const tier = Number(
  process.env.CCE_TIER ?? process.env.DEPLOY_TIER ?? '1',
) as DeployTier;
const stackPrefix = process.env.CDK_STACK_NAME ?? 'CCE';

const baseProps = { env, tier };

// Foundation: no inter-stack dependencies
const network = new NetworkStack(app, `${stackPrefix}-Network`, baseProps);
const storage = new StorageStack(app, `${stackPrefix}-Storage`, baseProps);
const guardrails = new GuardrailsStack(app, `${stackPrefix}-Guardrails`, baseProps);

// Depends on storage (for KMS keys)
const secrets = new SecretsStack(app, `${stackPrefix}-Secrets`, {
  ...baseProps,
  dataKey: storage.dataKey,
});
const dynamo = new DynamoStack(app, `${stackPrefix}-Dynamo`, {
  ...baseProps,
  dataKey: storage.dataKey,
});

// IAM with least-privilege grants from storage, secrets, and dynamo
const iam = new IamStack(app, `${stackPrefix}-Iam`, {
  ...baseProps,
  storage,
  secrets,
  dynamo,
});

// Compute consumes network (VPC + SGs), iam (task role), secrets (for env injection)
const compute = new ComputeStack(app, `${stackPrefix}-Compute`, {
  ...baseProps,
  vpc: network.vpc,
  albSecurityGroup: network.albSecurityGroup,
  fargateSecurityGroup: network.fargateSecurityGroup,
  taskRole: iam.taskRole,
  secrets,
  logsBucket: storage.logsBucket,
});

// Observability depends on storage (logsKey + logsBucket)
const observability = new ObservabilityStack(app, `${stackPrefix}-Observability`, {
  ...baseProps,
  logsKey: storage.logsKey,
  logsBucket: storage.logsBucket,
});

// Messaging depends on storage (configBucket for the EventBridge rule)
const messaging = new MessagingStack(app, `${stackPrefix}-Messaging`, {
  ...baseProps,
  configBucket: storage.configBucket,
});

// Security stack: WAFv2 only provisioned for tier >= 2 (otherwise the
// stack creates no resources but still resolves cleanly).
const security = new SecurityStack(app, `${stackPrefix}-Security`, {
  ...baseProps,
  albArn: compute.albArn,
  alertTopic: observability.alertTopic,
  logsBucket: storage.logsBucket,
});
security.addDependency(compute);
security.addDependency(observability);
security.addDependency(storage);

// Mark stack-level dependencies so cdk deploy resolves order automatically
// VPC Flow Logs write to the storage stack's logs bucket; the bucket
// policy in storage must exist before the flow log is created.
network.addDependency(storage);
secrets.addDependency(storage);
dynamo.addDependency(storage);
iam.addDependency(storage);
iam.addDependency(secrets);
iam.addDependency(dynamo);
compute.addDependency(network);
compute.addDependency(iam);
compute.addDependency(observability); // log group must exist before ECS task def references it
observability.addDependency(storage);
messaging.addDependency(storage);

void guardrails;
void compute;
void observability;
void messaging;
void security;

app.synth();
