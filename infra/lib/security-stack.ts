import { Stack, CfnOutput } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CfnWebACL, CfnWebACLAssociation } from 'aws-cdk-lib/aws-wafv2';
import { TAGS, TIERS } from './constants.js';
import type { BaseStackProps } from './interfaces.js';

export interface SecurityStackProps extends BaseStackProps {
  /** ARN of the ALB to associate the web ACL with. Empty string means
   * the WAF is provisioned but unattached (T0/T1 fallback). */
  albArn?: string;
}

/**
 * WAFv2 web ACL for the ALB. Only provisioned when tier.wafEnabled is true.
 *
 * Rules (regional scope):
 *   - AWS managed Core Rule Set (OWASP top 10 coverage)
 *   - AWS managed Known Bad Inputs
 *   - AWS managed Anonymous IP List (drop TOR / VPN abuse)
 *   - Rate-based rule: 2000 requests per 5-min window per source IP
 *
 * The Bedrock-side guardrail handles content safety inside the request;
 * WAF handles abuse at the edge so we don't pay Bedrock for traffic
 * that's obviously hostile.
 */
export class SecurityStack extends Stack {
  public readonly webAclArn?: string;

  constructor(scope: Construct, id: string, props: SecurityStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    const tier = TIERS[props.tier];
    if (!tier.wafEnabled) {
      // No-op stack for T0/T1; keeps the dependency graph stable.
      return;
    }

    const webAcl = new CfnWebACL(this, 'WebAcl', {
      name: 'claudeclaw-web-acl',
      description: 'ClaudeClaw orchestrator edge WAF',
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: 'claudeclaw-web-acl',
        sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: 'RateLimit',
          priority: 0,
          action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 2000,
              aggregateKeyType: 'IP',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'rate-limit',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'AwsCommonRules',
          priority: 10,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesCommonRuleSet',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'aws-common-rules',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'AwsKnownBadInputs',
          priority: 20,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesKnownBadInputsRuleSet',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'aws-known-bad-inputs',
            sampledRequestsEnabled: true,
          },
        },
        {
          name: 'AwsAnonymousIpList',
          priority: 30,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: 'AWS',
              name: 'AWSManagedRulesAnonymousIpList',
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: 'aws-anonymous-ip-list',
            sampledRequestsEnabled: true,
          },
        },
      ],
    });
    this.webAclArn = webAcl.attrArn;

    if (props.albArn) {
      new CfnWebACLAssociation(this, 'WebAclAssoc', {
        resourceArn: props.albArn,
        webAclArn: webAcl.attrArn,
      });
    }

    new CfnOutput(this, 'WebAclArn', { value: webAcl.attrArn });
  }
}
