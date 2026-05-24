/**
 * Chaos engineering experiments (F3).
 *
 * Three AWS FIS experiment templates that operators run on demand to
 * verify graceful degradation. The stack only defines the templates;
 * `aws fis start-experiment` is operator-initiated. See
 * docs/runbooks/chaos-testing.md for the invocation commands.
 *
 * Templates:
 *   - kill-fargate-task   stop one orchestrator task; ECS replaces it.
 *                         Validates that the surviving tasks absorb
 *                         traffic and the ALB target group recovers.
 *   - bedrock-throttle    inject throttling errors into Bedrock API
 *                         calls from this account for 2 minutes.
 *                         Validates retry + fallback chain in the
 *                         Bedrock client wrapper.
 *   - secrets-throttle    inject throttling errors into SecretsManager
 *                         GetSecretValue. Validates secret-fetch
 *                         retry + cached-value fallback.
 *
 * Gated on `tier >= 2`; lower tiers stay out of FIS scope so they
 * don't pay for an idle service. FIS templates themselves are free;
 * experiment runs are charged per action-minute (~$0.10 per minute).
 */

import { Stack, CfnOutput } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Role,
  ServicePrincipal,
  PolicyStatement,
  Effect,
} from 'aws-cdk-lib/aws-iam';
import { CfnExperimentTemplate } from 'aws-cdk-lib/aws-fis';
import { APP, RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps } from './interfaces.js';

export interface ChaosStackProps extends BaseStackProps {
  /** ARN of the orchestrator task role. The two throttle experiments
   * target this role so the injection blast radius is scoped to our
   * workload's IAM identity and cannot leak into anything else in the
   * account. */
  taskRoleArn: string;
}

export class ChaosStack extends Stack {
  public readonly killTaskTemplateId?: string;
  public readonly bedrockThrottleTemplateId?: string;
  public readonly secretsThrottleTemplateId?: string;

  constructor(scope: Construct, id: string, props: ChaosStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    // F3 ships on T2+. Below that the construct is a no-op so the
    // stack dependency graph stays uniform across tiers.
    if (props.tier < 2) return;

    const account = this.account;
    const region = this.region;
    const cluster = RESOURCE_NAMES.ecsCluster;
    const service = RESOURCE_NAMES.fargateService;

    // Per-experiment execution role. FIS assumes this to call the
    // targeted AWS APIs. We use one role rather than three because
    // the IAM blast radius is identical (read targets + invoke one
    // narrow action per experiment) and consolidating cuts CDK noise.
    const fisRole = new Role(this, 'FisExecRole', {
      roleName: `${APP}-chaos-exec`,
      assumedBy: new ServicePrincipal('fis.amazonaws.com'),
      description:
        'Assumed by AWS FIS to run chaos experiments against ClaudeClaw',
    });

    // ECS StopTask on the orchestrator cluster + service only.
    fisRole.addToPolicy(
      new PolicyStatement({
        sid: 'EcsStopTaskOrchestrator',
        effect: Effect.ALLOW,
        actions: ['ecs:StopTask', 'ecs:ListTasks', 'ecs:DescribeTasks'],
        resources: [
          `arn:aws:ecs:${region}:${account}:task/${cluster}/*`,
          `arn:aws:ecs:${region}:${account}:cluster/${cluster}`,
          `arn:aws:ecs:${region}:${account}:service/${cluster}/${service}`,
        ],
      }),
    );

    // FIS API-throttle injection needs no extra AWS API perms beyond
    // the FIS service principal. The Bedrock and SecretsManager
    // experiments below use that action.

    // CloudWatch metrics emission for the experiment's own status.
    fisRole.addToPolicy(
      new PolicyStatement({
        sid: 'FisLogging',
        effect: Effect.ALLOW,
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`arn:aws:logs:${region}:${account}:log-group:/aws/fis/*`],
      }),
    );

    // ── Experiment 1: kill a Fargate task ─────────────────────────
    // FIS picks one running task by tag and stops it. ECS rolls a
    // replacement; the ALB target group should remain healthy on the
    // surviving tasks throughout. Duration 0 (immediate) — the
    // disruption window is the time ECS takes to replace, ~30-60s.
    const killTask = new CfnExperimentTemplate(this, 'KillTaskTemplate', {
      description: 'Stop one orchestrator Fargate task; verify ECS replaces and ALB stays healthy',
      roleArn: fisRole.roleArn,
      tags: { Name: `${APP}-chaos-kill-fargate-task` },
      stopConditions: [
        // No CloudWatch alarm gate — the experiment is short and
        // self-bounded by the ECS replacement window. Add a gate
        // if you ever lift the experiment to "stop multiple tasks".
        { source: 'none' },
      ],
      targets: {
        Tasks: {
          resourceType: 'aws:ecs:task',
          selectionMode: 'COUNT(1)',
          resourceTags: {
            'aws:ecs:clusterName': cluster,
            'aws:ecs:serviceName': service,
          },
        },
      },
      actions: {
        StopTask: {
          actionId: 'aws:ecs:stop-task',
          parameters: {},
          targets: { Tasks: 'Tasks' },
        },
      },
    });
    this.killTaskTemplateId = killTask.attrId;

    // ── Experiment 2: throttle Bedrock InvokeModel ────────────────
    // Inject ThrottlingException on every Bedrock invoke for 2
    // minutes. Validates the Bedrock client wrapper's retry +
    // fallback chain (Opus → Sonnet → Haiku). All caller surfaces
    // (Telegram, Slack, dashboard) should degrade but stay up.
    const bedrockThrottle = new CfnExperimentTemplate(this, 'BedrockThrottleTemplate', {
      description: 'Inject Bedrock ThrottlingException for 2m; verify retry + fallback chain',
      roleArn: fisRole.roleArn,
      tags: { Name: `${APP}-chaos-bedrock-throttle` },
      stopConditions: [{ source: 'none' }],
      targets: {
        // aws:fis:inject-api-* actions target IAM roles whose calls
        // will be intercepted. We target the task role so only the
        // orchestrator's Bedrock calls get throttled — other workloads
        // in the account stay clean.
        OrchestratorRole: {
          resourceType: 'aws:iam:role',
          selectionMode: 'ALL',
          resourceArns: [props.taskRoleArn],
        },
      },
      actions: {
        Throttle: {
          actionId: 'aws:fis:inject-api-throttle-error',
          parameters: {
            duration: 'PT2M',
            service: 'bedrock-runtime',
            operations: 'InvokeModel,InvokeModelWithResponseStream,Converse,ConverseStream',
            percentage: '100',
          },
          targets: { Roles: 'OrchestratorRole' },
        },
      },
    });
    this.bedrockThrottleTemplateId = bedrockThrottle.attrId;

    // ── Experiment 3: throttle SecretsManager GetSecretValue ──────
    // Verifies that the orchestrator's secret-fetch path retries and
    // falls back to its cached value during a SecretsManager hiccup.
    // 1-minute window is enough to fire several reads.
    const secretsThrottle = new CfnExperimentTemplate(this, 'SecretsThrottleTemplate', {
      description: 'Inject SecretsManager GetSecretValue throttling for 1m; verify cache fallback',
      roleArn: fisRole.roleArn,
      tags: { Name: `${APP}-chaos-secrets-throttle` },
      stopConditions: [{ source: 'none' }],
      targets: {
        OrchestratorRole: {
          resourceType: 'aws:iam:role',
          selectionMode: 'ALL',
          resourceArns: [props.taskRoleArn],
        },
      },
      actions: {
        Throttle: {
          actionId: 'aws:fis:inject-api-throttle-error',
          parameters: {
            duration: 'PT1M',
            service: 'secretsmanager',
            operations: 'GetSecretValue',
            percentage: '100',
          },
          targets: { Roles: 'OrchestratorRole' },
        },
      },
    });
    this.secretsThrottleTemplateId = secretsThrottle.attrId;

    new CfnOutput(this, 'KillTaskTemplateId', { value: killTask.attrId });
    new CfnOutput(this, 'BedrockThrottleTemplateId', {
      value: bedrockThrottle.attrId,
    });
    new CfnOutput(this, 'SecretsThrottleTemplateId', {
      value: secretsThrottle.attrId,
    });
  }
}
