import { Stack, RemovalPolicy, CfnOutput } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  AttributeType,
  BillingMode,
  Table,
  TableEncryption,
  ProjectionType,
} from 'aws-cdk-lib/aws-dynamodb';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, DynamoOutputs } from './interfaces.js';

export interface DynamoStackProps extends BaseStackProps {
  dataKey: IKey;
}

/**
 * All 14 DynamoDB tables.
 *
 * Defaults applied to every table:
 *   - PAY_PER_REQUEST (no capacity planning at MVP scale)
 *   - Point-in-time recovery enabled
 *   - Customer-managed KMS encryption with dataKey
 *   - RemovalPolicy.RETAIN (never auto-delete on stack destroy)
 *   - Deterministic table names (no CDK hash suffix)
 *
 * TTL attribute is `ttl` on every table that uses it; sparse otherwise.
 */
export class DynamoStack extends Stack implements DynamoOutputs {
  public readonly sessionsTable: Table;
  public readonly hiveMindTable: Table;
  public readonly auditLogTable: Table;
  public readonly chatConfigTable: Table;
  public readonly tokenUsageTable: Table;
  public readonly memoriesTable: Table;
  public readonly consolidationsTable: Table;
  public readonly agentFileHistoryTable: Table;
  public readonly missionTasksTable: Table;
  public readonly scheduledTasksTable: Table;
  public readonly killSwitchesTable: Table;
  public readonly interAgentTasksTable: Table;
  public readonly compactionEventsTable: Table;
  public readonly queueLeaseTable: Table;
  /** C4: cross-surface identity mapping. */
  public readonly identitiesTable: Table;

  constructor(scope: Construct, id: string, props: DynamoStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    const baseProps = {
      billingMode: BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
      },
      encryption: TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: props.dataKey,
      removalPolicy: RemovalPolicy.RETAIN,
    } as const;

    // ── sessions: PK=agentId, SK=chatId ─────────────────────────────
    this.sessionsTable = new Table(this, 'SessionsTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.sessions,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── hive_mind: PK=DATE#YYYYMMDD, SK=TS#ms#AGENT#id#ID#ulid ──────
    this.hiveMindTable = new Table(this, 'HiveMindTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.hiveMind,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.hiveMindTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-agent-time',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });
    this.hiveMindTable.addGlobalSecondaryIndex({
      indexName: 'gsi2-xagent',
      partitionKey: { name: 'GSI2PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI2SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── audit_log ───────────────────────────────────────────────────
    this.auditLogTable = new Table(this, 'AuditLogTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.auditLog,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.auditLogTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-date',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── chat_config: one item per agent ─────────────────────────────
    this.chatConfigTable = new Table(this, 'ChatConfigTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.chatConfig,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
    });

    // ── token_usage ─────────────────────────────────────────────────
    this.tokenUsageTable = new Table(this, 'TokenUsageTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.tokenUsage,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.tokenUsageTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-agent-time',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── memories ────────────────────────────────────────────────────
    this.memoriesTable = new Table(this, 'MemoriesTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.memories,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.memoriesTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-importance',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });
    this.memoriesTable.addGlobalSecondaryIndex({
      indexName: 'gsi2-unconsolidated',
      partitionKey: { name: 'GSI2PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI2SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── consolidations ──────────────────────────────────────────────
    this.consolidationsTable = new Table(this, 'ConsolidationsTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.consolidations,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── agent_file_history ──────────────────────────────────────────
    this.agentFileHistoryTable = new Table(this, 'AgentFileHistoryTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.agentFileHistory,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── mission_tasks ───────────────────────────────────────────────
    this.missionTasksTable = new Table(this, 'MissionTasksTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.missionTasks,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.missionTasksTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-status-agent-priority',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── scheduled_tasks ─────────────────────────────────────────────
    this.scheduledTasksTable = new Table(this, 'ScheduledTasksTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.scheduledTasks,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
    });
    this.scheduledTasksTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-active-nextrun',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── kill_switches ───────────────────────────────────────────────
    this.killSwitchesTable = new Table(this, 'KillSwitchesTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.killSwitches,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
    });

    // ── inter_agent_tasks ───────────────────────────────────────────
    this.interAgentTasksTable = new Table(this, 'InterAgentTasksTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.interAgentTasks,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });
    this.interAgentTasksTable.addGlobalSecondaryIndex({
      indexName: 'gsi1-from-agent',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });

    // ── compaction_events ───────────────────────────────────────────
    this.compactionEventsTable = new Table(this, 'CompactionEventsTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.compactionEvents,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── queue_lease ─────────────────────────────────────────────────
    // For multi-task safety: every per-chat work-item acquires a lease
    // with a fencing token. Downstream writes verify the token to prevent
    // stale writes after expiry.
    this.queueLeaseTable = new Table(this, 'QueueLeaseTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.queueLease,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── identities (C4) ─────────────────────────────────────────────
    // Cross-surface identity claim: a single canonical user spans
    // multiple Telegram chats / Slack user ids / future WhatsApp ids.
    //
    // Schema:
    //   PK = SURFACE#<surface>#<surfaceUserId>
    //   SK = CLAIM           (one row per surface-user link)
    //
    //   PK = CANONICAL#<canonicalUserId>
    //   SK = SURFACE#<surface>#<surfaceUserId>
    //
    // Pending claim codes live with:
    //   PK = CODE#<code>
    //   SK = CLAIM-STATE     (ttl = 10 min)
    //
    // The repo issues a 6-digit code on one surface, then accepts the
    // same code on another surface to bind both to a canonical id.
    this.identitiesTable = new Table(this, 'IdentitiesTable', {
      ...baseProps,
      tableName: RESOURCE_NAMES.ddb.identities,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      timeToLiveAttribute: 'ttl',
    });

    // ── CfnOutputs for deploy-script consumption ─────────────────
    const tables: Record<string, Table> = {
      Sessions: this.sessionsTable,
      HiveMind: this.hiveMindTable,
      AuditLog: this.auditLogTable,
      ChatConfig: this.chatConfigTable,
      TokenUsage: this.tokenUsageTable,
      Memories: this.memoriesTable,
      Consolidations: this.consolidationsTable,
      AgentFileHistory: this.agentFileHistoryTable,
      MissionTasks: this.missionTasksTable,
      ScheduledTasks: this.scheduledTasksTable,
      KillSwitches: this.killSwitchesTable,
      InterAgentTasks: this.interAgentTasksTable,
      CompactionEvents: this.compactionEventsTable,
      QueueLease: this.queueLeaseTable,
      Identities: this.identitiesTable,
    };
    for (const [name, table] of Object.entries(tables)) {
      new CfnOutput(this, `${name}TableName`, { value: table.tableName });
    }
  }
}
