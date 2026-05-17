import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Role, ServicePrincipal, PolicyStatement, Effect } from 'aws-cdk-lib/aws-iam';
import { TAGS } from './constants.js';
import type { BaseStackProps, IamOutputs } from './interfaces.js';

/**
 * IAM roles for the Fargate task.
 *
 * Session 1: shape only. Full least-privilege policies derived from each
 * stack's resources are added in session 2 by importing the resource ARNs
 * and granting per-action access. For now we have placeholder roles with
 * the right principals and trust relationships.
 */
export interface IamStackProps extends BaseStackProps {
  // Future: storage, secrets, dynamo, guardrails refs for least-privilege grants
}

export class IamStack extends Stack implements IamOutputs {
  public readonly taskRole: Role;
  public readonly taskExecutionRole: Role;

  constructor(scope: Construct, id: string, props: IamStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    // Task execution role: pulls image from ECR, writes logs, reads secrets.
    // ECS uses this role on behalf of the task to bootstrap.
    this.taskExecutionRole = new Role(this, 'TaskExecutionRole', {
      assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: 'ECS task execution role for ClaudeClaw orchestrator',
    });

    // Minimum permissions for the execution role. Real ECR and Logs ARNs
    // are wired in session 2 once ComputeStack + ObservabilityStack exist.
    this.taskExecutionRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ecr:GetAuthorizationToken'],
        resources: ['*'],
      }),
    );

    // Task role: the application's runtime identity. Calls Bedrock,
    // reads/writes DDB and S3, reads Secrets Manager.
    this.taskRole = new Role(this, 'TaskRole', {
      assumedBy: new ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: 'Application runtime role for ClaudeClaw orchestrator',
    });
    // Bedrock invoke permissions. We scope to claude foundation models
    // across the cross-region inference profile destination regions.
    // Tightened in session 2 with explicit profile destination region lookup.
    this.taskRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          'bedrock:InvokeModel',
          'bedrock:InvokeModelWithResponseStream',
          'bedrock:ApplyGuardrail',
        ],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/anthropic.claude-*`,
          `arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-*`,
          `arn:aws:bedrock:us-west-2::foundation-model/anthropic.claude-*`,
          `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-*`,
          `arn:aws:bedrock:${this.region}:${this.account}:guardrail/*`,
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/*`,
        ],
      }),
    );
    // CloudWatch metric put (scoped to CCE namespace only)
    this.taskRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['cloudwatch:PutMetricData'],
        resources: ['*'],
        conditions: {
          StringEquals: { 'cloudwatch:namespace': 'ClaudeClaw' },
        },
      }),
    );
  }
}
