import { Stack, RemovalPolicy, Duration, CfnOutput } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { LogGroup, RetentionDays, MetricFilter, FilterPattern } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { Alarm, ComparisonOperator, TreatMissingData, Metric } from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import { Trail, ReadWriteType } from 'aws-cdk-lib/aws-cloudtrail';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, ObservabilityOutputs } from './interfaces.js';

export interface ObservabilityStackProps extends BaseStackProps {
  logsKey: IKey;
  logsBucket: IBucket;
}

/**
 * CloudWatch log groups, ops alert SNS topic.
 *
 * Session 1: log groups and SNS topic only. CloudTrail trail, metric
 * filters, and alarms are added in session 2.
 *
 * Per Codex review: short retention by default (7 days) with sampling
 * to keep ingestion cost from dominating the bill.
 */
export class ObservabilityStack extends Stack implements ObservabilityOutputs {
  public readonly alertTopic: Topic;
  public readonly orchestratorLogGroup: LogGroup;
  public readonly trail: Trail;

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    this.orchestratorLogGroup = new LogGroup(this, 'OrchestratorLogGroup', {
      logGroupName: RESOURCE_NAMES.logGroupOrchestrator,
      retention: RetentionDays.ONE_WEEK,
      encryptionKey: props.logsKey,
      removalPolicy: RemovalPolicy.RETAIN, // never auto-delete logs
    });

    this.alertTopic = new Topic(this, 'AlertTopic', {
      topicName: RESOURCE_NAMES.alertTopic,
      displayName: 'ClaudeClaw Ops Alerts',
      masterKey: props.logsKey,
    });

    // ── Metric filters on the orchestrator log group ─────────────
    const errorFilter = new MetricFilter(this, 'ErrorFilter', {
      logGroup: this.orchestratorLogGroup,
      filterPattern: FilterPattern.literal('{ $.level = 50 }'), // pino error level
      metricNamespace: 'ClaudeClaw',
      metricName: 'OrchestratorErrors',
      metricValue: '1',
      defaultValue: 0,
    });
    const fatalFilter = new MetricFilter(this, 'FatalFilter', {
      logGroup: this.orchestratorLogGroup,
      filterPattern: FilterPattern.literal('{ $.level = 60 }'), // pino fatal
      metricNamespace: 'ClaudeClaw',
      metricName: 'OrchestratorFatals',
      metricValue: '1',
      defaultValue: 0,
    });

    // ── Alarms ──────────────────────────────────────────────────
    const errorAlarm = new Alarm(this, 'ErrorAlarm', {
      metric: errorFilter.metric({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 10,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Orchestrator emitting >10 errors per 5 min',
    });
    errorAlarm.addAlarmAction(new SnsAction(this.alertTopic));

    const fatalAlarm = new Alarm(this, 'FatalAlarm', {
      metric: fatalFilter.metric({ period: Duration.minutes(1), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Orchestrator emitted a fatal log entry',
    });
    fatalAlarm.addAlarmAction(new SnsAction(this.alertTopic));

    // Bedrock throttling rate (via standard CloudWatch metrics)
    const bedrockThrottleAlarm = new Alarm(this, 'BedrockThrottleAlarm', {
      metric: new Metric({
        namespace: 'AWS/Bedrock',
        metricName: 'InvocationThrottles',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      threshold: 20,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Bedrock throttled >20 calls per 5 min',
    });
    bedrockThrottleAlarm.addAlarmAction(new SnsAction(this.alertTopic));

    // Bedrock 5xx (server errors)
    const bedrockServerErrorAlarm = new Alarm(this, 'BedrockServerErrorAlarm', {
      metric: new Metric({
        namespace: 'AWS/Bedrock',
        metricName: 'InvocationServerErrors',
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      threshold: 5,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Bedrock returned >5 5xx in 5 min',
    });
    bedrockServerErrorAlarm.addAlarmAction(new SnsAction(this.alertTopic));

    // Kill switch tripped — a kill_switch_blocked audit row landed in
    // the orchestrator log. Any single occurrence pages because it
    // means user-facing traffic is being refused.
    const killSwitchFilter = new MetricFilter(this, 'KillSwitchBlockedFilter', {
      logGroup: this.orchestratorLogGroup,
      filterPattern: FilterPattern.literal('"kill_switch_blocked"'),
      metricNamespace: 'ClaudeClaw',
      metricName: 'KillSwitchBlocked',
      metricValue: '1',
      defaultValue: 0,
    });
    const killSwitchAlarm = new Alarm(this, 'KillSwitchBlockedAlarm', {
      metric: killSwitchFilter.metric({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: TreatMissingData.NOT_BREACHING,
      alarmDescription: 'A kill switch blocked at least one request',
    });
    killSwitchAlarm.addAlarmAction(new SnsAction(this.alertTopic));

    // ── CloudTrail trail ─────────────────────────────────────────
    this.trail = new Trail(this, 'AuditTrail', {
      trailName: RESOURCE_NAMES.cloudTrailName,
      bucket: props.logsBucket,
      s3KeyPrefix: 'cloudtrail/',
      includeGlobalServiceEvents: true,
      isMultiRegionTrail: false,
      enableFileValidation: true,
      managementEvents: ReadWriteType.ALL,
    });

    new CfnOutput(this, 'AlertTopicArn', { value: this.alertTopic.topicArn });
    new CfnOutput(this, 'OrchestratorLogGroupName', {
      value: this.orchestratorLogGroup.logGroupName,
    });
  }
}
