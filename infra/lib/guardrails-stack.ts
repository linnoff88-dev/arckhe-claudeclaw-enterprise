import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CfnGuardrail } from 'aws-cdk-lib/aws-bedrock';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, GuardrailsOutputs } from './interfaces.js';

/**
 * Bedrock default guardrail.
 *
 * Every Bedrock Converse call attaches this guardrail. PII redaction,
 * content filters, prompt injection detection.
 *
 * Note: guardrails do NOT inspect tool inputs, retrieved memory, or
 * tool results. Application-layer validation supplements at those points.
 */
export class GuardrailsStack extends Stack implements GuardrailsOutputs {
  public readonly guardrailId: string;
  public readonly guardrailVersion: string;

  constructor(scope: Construct, id: string, props: BaseStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    const guardrail = new CfnGuardrail(this, 'DefaultGuardrail', {
      name: RESOURCE_NAMES.guardrail,
      description: 'Default guardrail attached to every ClaudeClaw Bedrock call',
      blockedInputMessaging: 'This request was blocked by content policy.',
      blockedOutputsMessaging: 'This response was blocked by content policy.',
      contentPolicyConfig: {
        filtersConfig: [
          { type: 'HATE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'INSULTS', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'SEXUAL', inputStrength: 'HIGH', outputStrength: 'HIGH' },
          { type: 'VIOLENCE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'MISCONDUCT', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
        ],
      },
      sensitiveInformationPolicyConfig: {
        piiEntitiesConfig: [
          // PII typically OK to log but should be anonymized in output
          { type: 'EMAIL', action: 'ANONYMIZE' },
          { type: 'PHONE', action: 'ANONYMIZE' },
          { type: 'ADDRESS', action: 'ANONYMIZE' },
          { type: 'NAME', action: 'ANONYMIZE' },
          { type: 'AGE', action: 'ANONYMIZE' },
          { type: 'USERNAME', action: 'ANONYMIZE' },
          { type: 'PASSWORD', action: 'BLOCK' },
          { type: 'AWS_ACCESS_KEY', action: 'BLOCK' },
          { type: 'AWS_SECRET_KEY', action: 'BLOCK' },
          // High-sensitivity PII — always block; we never want this in our logs/DDB
          { type: 'US_SOCIAL_SECURITY_NUMBER', action: 'BLOCK' },
          { type: 'US_INDIVIDUAL_TAX_IDENTIFICATION_NUMBER', action: 'BLOCK' },
          { type: 'US_PASSPORT_NUMBER', action: 'BLOCK' },
          { type: 'US_BANK_ACCOUNT_NUMBER', action: 'BLOCK' },
          { type: 'US_BANK_ROUTING_NUMBER', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_NUMBER', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_CVV', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_EXPIRY', action: 'BLOCK' },
          { type: 'PIN', action: 'BLOCK' },
          { type: 'IP_ADDRESS', action: 'ANONYMIZE' },
          { type: 'URL', action: 'NONE' },
        ],
      },
    });

    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailVersion = guardrail.attrVersion;
  }
}
