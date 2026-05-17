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
          { type: 'EMAIL', action: 'ANONYMIZE' },
          { type: 'PHONE', action: 'ANONYMIZE' },
          { type: 'ADDRESS', action: 'ANONYMIZE' },
          { type: 'US_SOCIAL_SECURITY_NUMBER', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_NUMBER', action: 'BLOCK' },
        ],
      },
    });

    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailVersion = guardrail.attrVersion;
  }
}
