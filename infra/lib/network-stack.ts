import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Vpc,
  IpAddresses,
  SubnetType,
  SecurityGroup,
  Peer,
  Port,
  InterfaceVpcEndpoint,
  InterfaceVpcEndpointAwsService,
  GatewayVpcEndpoint,
  GatewayVpcEndpointAwsService,
} from 'aws-cdk-lib/aws-ec2';
import { TIER_DEFAULTS, TAGS } from './constants.js';
import type { BaseStackProps, NetworkOutputs } from './interfaces.js';

/**
 * VPC, subnets, NAT, security groups, VPC endpoints.
 *
 * Per Codex review:
 *   - 2 NATs across 2 AZs (not 1)
 *   - Full interface-endpoint coverage so private Fargate tasks can call
 *     every AWS service without traversing the public internet
 *   - Gateway endpoints (free) for S3 and DynamoDB
 *   - Conditional endpoints at tier 2: bedrock-agent-runtime, Athena, Glue
 */
export class NetworkStack extends Stack implements NetworkOutputs {
  public readonly vpc: Vpc;
  public readonly albSecurityGroup: SecurityGroup;
  public readonly fargateSecurityGroup: SecurityGroup;
  public readonly endpointsSecurityGroup: SecurityGroup;
  public readonly endpoints: { [name: string]: InterfaceVpcEndpoint | GatewayVpcEndpoint } = {};

  constructor(scope: Construct, id: string, props: BaseStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    this.vpc = new Vpc(this, 'Vpc', {
      ipAddresses: IpAddresses.cidr('10.42.0.0/16'),
      maxAzs: 2,
      natGateways: TIER_DEFAULTS.natGatewayCount,
      subnetConfiguration: [
        { name: 'public', subnetType: SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'private', subnetType: SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
      ],
    });

    this.albSecurityGroup = new SecurityGroup(this, 'AlbSg', {
      vpc: this.vpc,
      description: 'ALB ingress from internet',
      allowAllOutbound: false,
    });
    this.albSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(443), 'HTTPS in');
    this.albSecurityGroup.addIngressRule(Peer.anyIpv4(), Port.tcp(80), 'HTTP redirect in');

    this.fargateSecurityGroup = new SecurityGroup(this, 'FargateSg', {
      vpc: this.vpc,
      description: 'Fargate tasks ingress from ALB only',
      allowAllOutbound: true,
    });
    this.fargateSecurityGroup.addIngressRule(
      this.albSecurityGroup,
      Port.tcp(3000),
      'ALB to Fargate',
    );
    this.albSecurityGroup.addEgressRule(
      this.fargateSecurityGroup,
      Port.tcp(3000),
      'ALB to Fargate port',
    );

    this.endpointsSecurityGroup = new SecurityGroup(this, 'EndpointsSg', {
      vpc: this.vpc,
      description: 'VPC interface endpoints',
      allowAllOutbound: false,
    });
    this.endpointsSecurityGroup.addIngressRule(
      this.fargateSecurityGroup,
      Port.tcp(443),
      'Fargate to VPC endpoints',
    );

    // ── Gateway endpoints (free, no hourly charge) ─────────────────
    this.endpoints.s3 = this.vpc.addGatewayEndpoint('S3Gateway', {
      service: GatewayVpcEndpointAwsService.S3,
    });
    this.endpoints.dynamodb = this.vpc.addGatewayEndpoint('DynamoDbGateway', {
      service: GatewayVpcEndpointAwsService.DYNAMODB,
    });

    // ── Interface endpoints (priced per AZ-hour + per-GB) ──────────
    const ifaceCommon = {
      securityGroups: [this.endpointsSecurityGroup],
      subnets: { subnetType: SubnetType.PRIVATE_WITH_EGRESS },
      privateDnsEnabled: true,
    };

    const addIface = (
      logicalId: string,
      service: InterfaceVpcEndpointAwsService,
      key: string,
    ): void => {
      this.endpoints[key] = new InterfaceVpcEndpoint(this, logicalId, {
        vpc: this.vpc,
        service,
        ...ifaceCommon,
      });
    };

    // Always-on interface endpoints
    addIface('BedrockRuntimeEndpoint', InterfaceVpcEndpointAwsService.BEDROCK_RUNTIME, 'bedrockRuntime');
    addIface('SecretsManagerEndpoint', InterfaceVpcEndpointAwsService.SECRETS_MANAGER, 'secrets');
    addIface('EcrApiEndpoint', InterfaceVpcEndpointAwsService.ECR, 'ecrApi');
    addIface('EcrDkrEndpoint', InterfaceVpcEndpointAwsService.ECR_DOCKER, 'ecrDkr');
    addIface('CloudWatchLogsEndpoint', InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS, 'cwLogs');
    addIface('CloudWatchEndpoint', InterfaceVpcEndpointAwsService.CLOUDWATCH, 'cw');
    addIface('SnsEndpoint', InterfaceVpcEndpointAwsService.SNS, 'sns');
    addIface('SqsEndpoint', InterfaceVpcEndpointAwsService.SQS, 'sqs');
    addIface('StsEndpoint', InterfaceVpcEndpointAwsService.STS, 'sts');
    // ECS Exec via SSM Session Manager (Codex finding: enableExecuteCommand
    // requires these three endpoints in private subnets)
    addIface('SsmEndpoint', InterfaceVpcEndpointAwsService.SSM, 'ssm');
    addIface('SsmMessagesEndpoint', InterfaceVpcEndpointAwsService.SSM_MESSAGES, 'ssmMessages');
    addIface('Ec2MessagesEndpoint', InterfaceVpcEndpointAwsService.EC2_MESSAGES, 'ec2Messages');

    // Tier 2: Bedrock Agent Runtime (for Bedrock KB retrieve), Athena, Glue
    if (props.tier >= 2) {
      addIface(
        'BedrockAgentRuntimeEndpoint',
        InterfaceVpcEndpointAwsService.BEDROCK_AGENT_RUNTIME,
        'bedrockAgentRuntime',
      );
      addIface('AthenaEndpoint', InterfaceVpcEndpointAwsService.ATHENA, 'athena');
      addIface('GlueEndpoint', InterfaceVpcEndpointAwsService.GLUE, 'glue');
    }
  }
}
