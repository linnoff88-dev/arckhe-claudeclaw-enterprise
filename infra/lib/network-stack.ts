import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Vpc,
  IpAddresses,
  SubnetType,
  SecurityGroup,
  Peer,
  Port,
} from 'aws-cdk-lib/aws-ec2';
import { TIER_DEFAULTS, TAGS } from './constants.js';
import type { BaseStackProps, NetworkOutputs } from './interfaces.js';

/**
 * VPC, subnets, NAT, security groups.
 *
 * Session 1: core VPC structure only. VPC endpoints (Bedrock, S3, DDB,
 * Secrets, SQS/SNS, ECR, Logs) are added in session 2 when we wire the
 * Fargate task to actually call AWS services privately.
 *
 * Per the post-Codex review: 2 NATs across 2 AZs, not 1.
 */
export class NetworkStack extends Stack implements NetworkOutputs {
  public readonly vpc: Vpc;
  public readonly albSecurityGroup: SecurityGroup;
  public readonly fargateSecurityGroup: SecurityGroup;
  public readonly endpointsSecurityGroup: SecurityGroup;

  constructor(scope: Construct, id: string, props: BaseStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    this.vpc = new Vpc(this, 'Vpc', {
      ipAddresses: IpAddresses.cidr('10.42.0.0/16'),
      maxAzs: 2,
      natGateways: TIER_DEFAULTS.natGatewayCount,
      subnetConfiguration: [
        {
          name: 'public',
          subnetType: SubnetType.PUBLIC,
          cidrMask: 24,
        },
        {
          name: 'private',
          subnetType: SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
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

    // ALB → Fargate egress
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
  }
}
