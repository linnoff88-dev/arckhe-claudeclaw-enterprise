import { Stack, CfnOutput, Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { CfnWebACL, CfnWebACLAssociation } from 'aws-cdk-lib/aws-wafv2';
import { CfnDetector as GuardDutyDetector } from 'aws-cdk-lib/aws-guardduty';
import {
  CfnConfigurationRecorder,
  CfnDeliveryChannel,
  ManagedRule,
  ManagedRuleIdentifiers,
} from 'aws-cdk-lib/aws-config';
import { Rule } from 'aws-cdk-lib/aws-events';
import { SnsTopic } from 'aws-cdk-lib/aws-events-targets';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import type { IBucket } from 'aws-cdk-lib/aws-s3';
import {
  Role as IamRole,
  ServicePrincipal,
  ManagedPolicy,
} from 'aws-cdk-lib/aws-iam';
import {
  Distribution,
  HttpVersion,
  OriginProtocolPolicy,
  ViewerProtocolPolicy,
  AllowedMethods,
  CachedMethods,
  CachePolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  SecurityPolicyProtocol,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import { TAGS, TIERS } from './constants.js';
import {
  cloudFrontOriginSecret,
  ORIGIN_HEADER_NAME,
} from './cf-origin-secret.js';
import type { BaseStackProps } from './interfaces.js';

export interface SecurityStackProps extends BaseStackProps {
  /** ARN of the ALB to associate the web ACL with. Empty string means
   * the WAF is provisioned but unattached (T0/T1 fallback). */
  albArn?: string;
  /** SNS topic ops alerts go to. Optional — when absent, B2 GuardDuty
   * findings still go to CloudWatch Events history but no email/page. */
  alertTopic?: ITopic;
  /** S3 bucket the AWS Config delivery channel writes snapshots to.
   * Required at T3 for B2. */
  logsBucket?: IBucket;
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

    // ── CloudFront (T3 only) ────────────────────────────────────
    // Distribution in front of the ALB. Origin uses the
    // `origin.<apex>` alias provisioned by compute-stack so the SSL
    // hostname matches the ALB cert. The user-facing apex Route 53
    // record stays on the ALB so the deploy doesn't flip DNS by
    // surprise — the operator changes the apex alias to point at
    // CloudFront when they're ready to cut over.
    //
    // Origin custom header `X-CloudFront-Origin` is sent on every
    // origin request. ALB-side enforcement (reject requests without
    // the header) is a follow-up; today this is a "make casual
    // ALB-DNS bypass slightly harder" mitigation, not a real security
    // boundary. The bearer auth on /api/* is the real boundary.
    if (!tier.cloudFrontEnabled) return;
    const domainName = process.env.DOMAIN_NAME ?? '';
    if (!domainName) {
      // No domain configured -> nothing to alias. Skip CloudFront.
      return;
    }
    const originHost = `origin.${domainName}`;
    // B1: deterministic secret value, shared with the ALB listener rule
    // in compute-stack so direct ALB DNS hits without the header get 403.
    const cfOriginSecret = cloudFrontOriginSecret(this.account, this.region);

    // ACM cert for CloudFront viewer. MUST be in us-east-1; since the
    // app deploys there, we issue it from this stack.
    const apex = domainName.split('.').slice(-2).join('.');
    const hostedZone = HostedZone.fromLookup(this, 'HostedZoneCf', {
      domainName: apex,
    });
    const cfCert = new Certificate(this, 'CloudFrontCert', {
      domainName,
      validation: CertificateValidation.fromDns(hostedZone),
    });

    // Three cache behaviors:
    //   /dashboard and /dashboard/*  → cache 1h, ignore Authorization
    //     (SPA assets are public; no per-user variation)
    //   /api/*, /tg/*, /slack/*      → never cache, forward everything
    //     (webhooks + bearer-auth APIs + SSE)
    //   default                       → never cache, forward everything
    //     (matches API behavior so we don't accidentally cache anything
    //     model-generated)
    const cfDistribution = new Distribution(this, 'Distribution', {
      defaultBehavior: {
        origin: new HttpOrigin(originHost, {
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          httpsPort: 443,
          customHeaders: {
            [ORIGIN_HEADER_NAME]: cfOriginSecret,
          },
          readTimeout: Duration.seconds(60),
          keepaliveTimeout: Duration.seconds(60),
        }),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: AllowedMethods.ALLOW_ALL,
        cachedMethods: CachedMethods.CACHE_GET_HEAD,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER,
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        compress: true,
      },
      additionalBehaviors: {
        '/dashboard': {
          origin: new HttpOrigin(originHost, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
            httpsPort: 443,
            customHeaders: { [ORIGIN_HEADER_NAME]: cfOriginSecret },
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
          cachedMethods: CachedMethods.CACHE_GET_HEAD,
          cachePolicy: CachePolicy.CACHING_OPTIMIZED,
          compress: true,
        },
        '/dashboard/*': {
          origin: new HttpOrigin(originHost, {
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
            httpsPort: 443,
            customHeaders: { [ORIGIN_HEADER_NAME]: cfOriginSecret },
          }),
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: AllowedMethods.ALLOW_GET_HEAD,
          cachedMethods: CachedMethods.CACHE_GET_HEAD,
          cachePolicy: CachePolicy.CACHING_OPTIMIZED,
          compress: true,
        },
      },
      domainNames: [domainName],
      certificate: cfCert,
      minimumProtocolVersion: SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: HttpVersion.HTTP2_AND_3,
      enableLogging: true,
      // North America + Europe; T3 enterprise might add the global
      // PRICE_CLASS_ALL but that ~doubles edge cost.
      priceClass: PriceClass.PRICE_CLASS_100,
      comment: 'ClaudeClaw Enterprise edge (T3)',
    });

    new CfnOutput(this, 'CloudFrontDomain', {
      value: cfDistribution.distributionDomainName,
      description:
        'Point the apex Route 53 record at this CloudFront domain to flip live traffic from ALB to CloudFront.',
    });
    new CfnOutput(this, 'CloudFrontDistId', {
      value: cfDistribution.distributionId,
    });
    new CfnOutput(this, 'CloudFrontOriginHost', {
      value: originHost,
      description: 'Hostname CloudFront uses to reach the ALB. Provisioned in compute-stack as a Route 53 alias.',
    });

    // ── B2 · GuardDuty + AWS Config baseline (T3 only) ───────────
    // GuardDuty: managed threat detection. Findings flow through
    // EventBridge → the existing ops alert SNS topic.
    // AWS Config: continuous compliance recording against ~15 managed
    // rules. Delivery channel writes snapshots to the shared logs
    // bucket under config/. The bucket policy for Config writes is
    // added in storage-stack so the dependency direction stays
    // storage → security and not the other way around.
    const guardduty = new GuardDutyDetector(this, 'GuardDutyDetector', {
      enable: true,
      findingPublishingFrequency: 'FIFTEEN_MINUTES',
    });

    if (props.alertTopic) {
      new Rule(this, 'GuardDutyFindingRule', {
        ruleName: 'claudeclaw-guardduty-findings',
        description: 'Forward GuardDuty findings to the ops alert SNS topic.',
        eventPattern: {
          source: ['aws.guardduty'],
          detailType: ['GuardDuty Finding'],
        },
        targets: [new SnsTopic(props.alertTopic)],
      });
    }

    // Skip Config provisioning if we don't have a logs bucket to deliver
    // snapshots to. (The deploy-tier matrix guarantees logs bucket
    // exists at T3 — this is defensive belt-and-suspenders.)
    if (props.logsBucket) {
      const configRole = new IamRole(this, 'ConfigServiceRole', {
        assumedBy: new ServicePrincipal('config.amazonaws.com'),
        description: 'AWS Config service role for recording + delivery',
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName('service-role/AWS_ConfigRole'),
        ],
      });

      // AWS Config requires the delivery channel to exist BEFORE the
      // configuration recorder, otherwise create+start fails with
      // NoAvailableDeliveryChannelException. CDK doesn't infer this
      // ordering on its own — we set it explicitly below.
      const configChannel = new CfnDeliveryChannel(this, 'ConfigDeliveryChannel', {
        name: 'claudeclaw-config-delivery',
        s3BucketName: props.logsBucket.bucketName,
        s3KeyPrefix: 'config',
        configSnapshotDeliveryProperties: {
          deliveryFrequency: 'Six_Hours',
        },
      });

      const configRecorder = new CfnConfigurationRecorder(this, 'ConfigRecorder', {
        name: 'claudeclaw-config-recorder',
        roleArn: configRole.roleArn,
        recordingGroup: {
          allSupported: true,
          includeGlobalResourceTypes: true,
        },
      });
      configRecorder.addDependency(configChannel);

      // 15 managed rules. Each is a one-line declaration; AWS evaluates
      // and reports compliance. Skipping rules that don't apply to our
      // architecture (e.g. db-encrypted for RDS — we have no RDS).
      const ruleDefs: Array<[string, string]> = [
        ['S3BucketPublicReadProhibited', ManagedRuleIdentifiers.S3_BUCKET_PUBLIC_READ_PROHIBITED],
        ['S3BucketPublicWriteProhibited', ManagedRuleIdentifiers.S3_BUCKET_PUBLIC_WRITE_PROHIBITED],
        ['S3BucketServerSideEncryptionEnabled', ManagedRuleIdentifiers.S3_BUCKET_SERVER_SIDE_ENCRYPTION_ENABLED],
        ['IamRootAccessKeyCheck', ManagedRuleIdentifiers.IAM_ROOT_ACCESS_KEY_CHECK],
        ['IamPasswordPolicy', ManagedRuleIdentifiers.IAM_PASSWORD_POLICY],
        ['IamUserMfaEnabled', ManagedRuleIdentifiers.IAM_USER_MFA_ENABLED],
        ['KmsCmkNotScheduledForDeletion', ManagedRuleIdentifiers.CMK_BACKING_KEY_ROTATION_ENABLED],
        ['EncryptedVolumes', ManagedRuleIdentifiers.EBS_ENCRYPTED_VOLUMES],
        ['CloudTrailEnabled', ManagedRuleIdentifiers.CLOUD_TRAIL_ENABLED],
        ['CloudWatchAlarmActionCheck', ManagedRuleIdentifiers.CLOUDWATCH_ALARM_ACTION_CHECK],
        ['VpcFlowLogsEnabled', ManagedRuleIdentifiers.VPC_FLOW_LOGS_ENABLED],
        ['VpcDefaultSecurityGroupClosed', ManagedRuleIdentifiers.VPC_DEFAULT_SECURITY_GROUP_CLOSED],
        ['SecretsManagerRotationEnabledCheck', ManagedRuleIdentifiers.SECRETSMANAGER_ROTATION_ENABLED_CHECK],
        ['IncomingSshDisabled', ManagedRuleIdentifiers.EC2_SECURITY_GROUPS_INCOMING_SSH_DISABLED],
        ['Ec2InstancesInVpc', ManagedRuleIdentifiers.EC2_INSTANCES_IN_VPC],
      ];
      for (const [id, identifier] of ruleDefs) {
        const rule = new ManagedRule(this, id, { identifier });
        rule.node.addDependency(configRecorder);
      }

      new CfnOutput(this, 'GuardDutyDetectorId', { value: guardduty.attrId });
      new CfnOutput(this, 'ConfigRecorderName', {
        value: 'claudeclaw-config-recorder',
      });
    }
  }
}
