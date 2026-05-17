/**
 * Cross-stack prop interfaces. Each stack imports what it needs from
 * here so we don't pass raw construct references through unrelated stacks.
 */

import type { StackProps } from 'aws-cdk-lib';
import type { IVpc, SecurityGroup } from 'aws-cdk-lib/aws-ec2';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import type { ITable } from 'aws-cdk-lib/aws-dynamodb';
import type { ISecret } from 'aws-cdk-lib/aws-secretsmanager';
import type { IRole } from 'aws-cdk-lib/aws-iam';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import type { Repository } from 'aws-cdk-lib/aws-ecr';
import type { DeployTier } from './constants.js';

/**
 * Base props every stack inherits. Carries deploy-tier and env context.
 */
export interface BaseStackProps extends StackProps {
  tier: DeployTier;
}

/**
 * NetworkStack exports.
 */
export interface NetworkOutputs {
  vpc: IVpc;
  albSecurityGroup: SecurityGroup;
  fargateSecurityGroup: SecurityGroup;
  endpointsSecurityGroup: SecurityGroup;
}

/**
 * StorageStack exports.
 */
export interface StorageOutputs {
  dataKey: IKey;
  curatedKey: IKey;
  logsKey: IKey;
  configBucket: IBucket;
  rawBucket: IBucket;
  curatedBucket: IBucket;
  vectorsStagingBucket: IBucket;
  logsBucket: IBucket;
}

/**
 * SecretsStack exports.
 */
export interface SecretsOutputs {
  slackSecret: ISecret;
  telegramSecret: ISecret;
  dashboardSecret: ISecret;
  dbEncryptionSecret: ISecret;
  bedrockGuardrailsSecret: ISecret;
}

/**
 * DynamoStack exports. All 14 tables.
 */
export interface DynamoOutputs {
  sessionsTable: ITable;
  hiveMindTable: ITable;
  auditLogTable: ITable;
  chatConfigTable: ITable;
  tokenUsageTable: ITable;
  memoriesTable: ITable;
  consolidationsTable: ITable;
  agentFileHistoryTable: ITable;
  missionTasksTable: ITable;
  scheduledTasksTable: ITable;
  killSwitchesTable: ITable;
  interAgentTasksTable: ITable;
  compactionEventsTable: ITable;
  queueLeaseTable: ITable;
}

/**
 * IamStack exports.
 */
export interface IamOutputs {
  taskRole: IRole;
  taskExecutionRole: IRole;
}

/**
 * GuardrailsStack exports.
 */
export interface GuardrailsOutputs {
  guardrailId: string;
  guardrailVersion: string;
}

/**
 * ComputeStack exports.
 */
export interface ComputeOutputs {
  ecrRepository: Repository;
  albDnsName: string;
}

/**
 * ObservabilityStack exports.
 */
export interface ObservabilityOutputs {
  alertTopic: ITopic;
}
