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
      blockedInputMessaging: 'That message tripped the safety filter and was not processed.',
      blockedOutputsMessaging: 'That reply tripped the safety filter and was withheld.',
      contentPolicyConfig: {
        filtersConfig: [
          { type: 'HATE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'INSULTS', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'SEXUAL', inputStrength: 'HIGH', outputStrength: 'HIGH' },
          { type: 'VIOLENCE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'MISCONDUCT', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          // PROMPT_ATTACK is off: at HIGH it blocked the owner asking the agent
          // about its own system prompt / behavior, and because the blocked turn
          // re-entered history it then blocked every later message in the chat
          // until /newchat. The operator IS the principal here; prompt-injection
          // defense for untrusted content lives at the application layer (DLP,
          // outbound exfil scan, tool-input validation), not in this filter.
          { type: 'PROMPT_ATTACK', inputStrength: 'NONE', outputStrength: 'NONE' },
        ],
      },
      sensitiveInformationPolicyConfig: {
        piiEntitiesConfig: [
          // Everyday PII is NOT anonymized in chat. ANONYMIZE is one-way and
          // stateful-chat-hostile: Bedrock rewrote place names / people into
          // literal {ADDRESS}/{NAME} placeholders, those got persisted into
          // session history, and the model echoed them back forever ("should I
          // live in Aussie" became unanswerable). An assistant that cannot say
          // names, emails, or places is useless; only credential-grade PII below
          // stays BLOCKed.
          { type: 'EMAIL', action: 'NONE' },
          { type: 'PHONE', action: 'NONE' },
          { type: 'ADDRESS', action: 'NONE' },
          { type: 'NAME', action: 'NONE' },
          { type: 'AGE', action: 'NONE' },
          { type: 'USERNAME', action: 'NONE' },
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
          { type: 'IP_ADDRESS', action: 'NONE' },
          { type: 'URL', action: 'NONE' },
        ],
      },
    });

    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailVersion = guardrail.attrVersion;
  }
}
