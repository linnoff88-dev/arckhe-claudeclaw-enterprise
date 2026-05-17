import { Stack, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, SecretsOutputs } from './interfaces.js';
import type { IKey } from 'aws-cdk-lib/aws-kms';

export interface SecretsStackProps extends BaseStackProps {
  dataKey: IKey;
}

/**
 * Secrets Manager entries with placeholder values.
 *
 * Values are populated post-deploy via the deploy script or
 * `claudeclaw secret set`. CDK never carries plaintext secrets.
 */
export class SecretsStack extends Stack implements SecretsOutputs {
  public readonly slackSecret: Secret;
  public readonly telegramSecret: Secret;
  public readonly dashboardSecret: Secret;
  public readonly dbEncryptionSecret: Secret;
  public readonly bedrockGuardrailsSecret: Secret;

  constructor(scope: Construct, id: string, props: SecretsStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    const placeholder = (secretName: string, description: string): Secret =>
      new Secret(this, `Secret${secretName.replace(/[^a-zA-Z0-9]/g, '')}`, {
        secretName,
        description,
        encryptionKey: props.dataKey,
        removalPolicy: RemovalPolicy.RETAIN,
        secretObjectValue: {} as Record<string, never>, // populated post-deploy
      });

    this.slackSecret = placeholder(
      RESOURCE_NAMES.secrets.slack,
      'Slack bot token, signing secret, app token',
    );
    this.telegramSecret = placeholder(
      RESOURCE_NAMES.secrets.telegram,
      'JSON map of agentId to Telegram bot token',
    );
    this.dashboardSecret = placeholder(
      RESOURCE_NAMES.secrets.dashboard,
      'Dashboard auth token (48-char hex)',
    );
    this.dbEncryptionSecret = placeholder(
      RESOURCE_NAMES.secrets.dbEncryption,
      'AES-256-GCM key for application-layer encryption',
    );
    this.bedrockGuardrailsSecret = placeholder(
      RESOURCE_NAMES.secrets.bedrockGuardrails,
      'Bedrock Guardrail ID and version (populated after Guardrails stack deploys)',
    );
  }
}
