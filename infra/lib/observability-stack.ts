import { Stack, RemovalPolicy, Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Topic } from 'aws-cdk-lib/aws-sns';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, ObservabilityOutputs } from './interfaces.js';

export interface ObservabilityStackProps extends BaseStackProps {
  logsKey: IKey;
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

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    this.orchestratorLogGroup = new LogGroup(this, 'OrchestratorLogGroup', {
      logGroupName: RESOURCE_NAMES.logGroupOrchestrator,
      retention: RetentionDays.ONE_WEEK,
      encryptionKey: props.logsKey,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.alertTopic = new Topic(this, 'AlertTopic', {
      topicName: RESOURCE_NAMES.alertTopic,
      displayName: 'ClaudeClaw Ops Alerts',
      masterKey: props.logsKey,
    });
  }
}
