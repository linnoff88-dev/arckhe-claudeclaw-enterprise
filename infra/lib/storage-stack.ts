import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Key } from 'aws-cdk-lib/aws-kms';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
  StorageClass,
} from 'aws-cdk-lib/aws-s3';
import { RESOURCE_NAMES, TAGS, bucketName } from './constants.js';
import type { BaseStackProps, StorageOutputs } from './interfaces.js';

/**
 * S3 buckets, KMS CMKs.
 *
 * Three CMKs (data, curated, logs) for clean blast-radius separation.
 * Bucket Keys are enabled on every bucket: per the Codex review, this
 * cuts KMS request cost by ~99% vs default SSE-KMS.
 *
 * Buckets are RETAIN'd on stack destroy so a misconfigured teardown
 * does not delete data. Removal requires explicit aws s3 rb commands.
 */
export class StorageStack extends Stack implements StorageOutputs {
  public readonly dataKey: Key;
  public readonly curatedKey: Key;
  public readonly logsKey: Key;
  public readonly configBucket: Bucket;
  public readonly rawBucket: Bucket;
  public readonly curatedBucket: Bucket;
  public readonly vectorsStagingBucket: Bucket;
  public readonly logsBucket: Bucket;

  constructor(scope: Construct, id: string, props: BaseStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    const account = Stack.of(this).account;
    const region = Stack.of(this).region;

    // ── KMS keys ────────────────────────────────────────────────────
    this.dataKey = new Key(this, 'DataKey', {
      alias: RESOURCE_NAMES.dataKeyAlias,
      enableKeyRotation: true,
      pendingWindow: Duration.days(30),
      removalPolicy: RemovalPolicy.RETAIN,
      description: 'CMK for config + raw + DDB tables',
    });

    this.curatedKey = new Key(this, 'CuratedKey', {
      alias: RESOURCE_NAMES.curatedKeyAlias,
      enableKeyRotation: true,
      pendingWindow: Duration.days(30),
      removalPolicy: RemovalPolicy.RETAIN,
      description: 'CMK for curated bucket (separate for future cross-account share)',
    });

    this.logsKey = new Key(this, 'LogsKey', {
      alias: RESOURCE_NAMES.logsKeyAlias,
      enableKeyRotation: true,
      pendingWindow: Duration.days(30),
      removalPolicy: RemovalPolicy.RETAIN,
      description: 'CMK for logs bucket, CloudTrail, CloudWatch Logs',
    });

    // ── Logs bucket (target for server access logs from other buckets) ──
    this.logsBucket = new Bucket(this, 'LogsBucket', {
      bucketName: bucketName(RESOURCE_NAMES.logsBucket, account, region),
      encryption: BucketEncryption.KMS,
      encryptionKey: this.logsKey,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: false,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'expire-after-2-years',
          enabled: true,
          expiration: Duration.days(730),
          transitions: [
            { storageClass: StorageClass.GLACIER, transitionAfter: Duration.days(90) },
          ],
        },
      ],
    });

    // ── Config bucket ───────────────────────────────────────────────
    this.configBucket = new Bucket(this, 'ConfigBucket', {
      bucketName: bucketName(RESOURCE_NAMES.configBucket, account, region),
      encryption: BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      serverAccessLogsBucket: this.logsBucket,
      serverAccessLogsPrefix: 'config/',
      lifecycleRules: [
        {
          id: 'expire-old-versions',
          enabled: true,
          noncurrentVersionExpiration: Duration.days(90),
        },
      ],
    });

    // ── Raw bucket ──────────────────────────────────────────────────
    this.rawBucket = new Bucket(this, 'RawBucket', {
      bucketName: bucketName(RESOURCE_NAMES.rawBucket, account, region),
      encryption: BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: false,
      removalPolicy: RemovalPolicy.RETAIN,
      serverAccessLogsBucket: this.logsBucket,
      serverAccessLogsPrefix: 'raw/',
      lifecycleRules: [
        {
          id: 'intelligent-tier-then-expire',
          enabled: true,
          transitions: [
            { storageClass: StorageClass.INTELLIGENT_TIERING, transitionAfter: Duration.days(30) },
          ],
          expiration: Duration.days(365),
        },
      ],
    });

    // ── Curated bucket ──────────────────────────────────────────────
    this.curatedBucket = new Bucket(this, 'CuratedBucket', {
      bucketName: bucketName(RESOURCE_NAMES.curatedBucket, account, region),
      encryption: BucketEncryption.KMS,
      encryptionKey: this.curatedKey,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      serverAccessLogsBucket: this.logsBucket,
      serverAccessLogsPrefix: 'curated/',
      lifecycleRules: [
        {
          id: 'intelligent-tier',
          enabled: true,
          transitions: [
            { storageClass: StorageClass.INTELLIGENT_TIERING, transitionAfter: Duration.days(60) },
          ],
        },
      ],
    });

    // ── Vectors staging bucket ──────────────────────────────────────
    this.vectorsStagingBucket = new Bucket(this, 'VectorsStagingBucket', {
      bucketName: bucketName(RESOURCE_NAMES.vectorsStagingBucket, account, region),
      encryption: BucketEncryption.KMS,
      encryptionKey: this.dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: false,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'expire-staging-fast',
          enabled: true,
          expiration: Duration.days(7),
        },
      ],
    });
  }
}
