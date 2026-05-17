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
import type { DeployTier } from '../lib/constants.js';

const app = new App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT ?? process.env.AWS_ACCOUNT_ID,
  region: process.env.CDK_DEFAULT_REGION ?? process.env.AWS_REGION ?? 'us-east-1',
};

const tier = Number(process.env.DEPLOY_TIER ?? '1') as DeployTier;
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

// IAM depends on storage + secrets + dynamo for least-privilege grants (session 2 wires these)
const iam = new IamStack(app, `${stackPrefix}-Iam`, baseProps);

// Compute depends on network (and on iam, storage, dynamo for service role permissions in session 2)
const compute = new ComputeStack(app, `${stackPrefix}-Compute`, {
  ...baseProps,
  vpc: network.vpc,
});

// Observability depends on storage logsKey
const observability = new ObservabilityStack(app, `${stackPrefix}-Observability`, {
  ...baseProps,
  logsKey: storage.logsKey,
});

// Mark stack-level dependencies so cdk deploy resolves order automatically
secrets.addDependency(storage);
dynamo.addDependency(storage);
compute.addDependency(network);
observability.addDependency(storage);

// Reference unused for now; locked in session 2 when IAM grants resources
void iam;
void guardrails;
void compute;
void observability;

app.synth();
