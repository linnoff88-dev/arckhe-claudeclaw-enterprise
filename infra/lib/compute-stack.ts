import { Stack, RemovalPolicy } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Repository, TagMutability } from 'aws-cdk-lib/aws-ecr';
import { Cluster, ContainerInsights } from 'aws-cdk-lib/aws-ecs';
import type { IVpc } from 'aws-cdk-lib/aws-ec2';
import { RESOURCE_NAMES, TAGS } from './constants.js';
import type { BaseStackProps, ComputeOutputs } from './interfaces.js';

export interface ComputeStackProps extends BaseStackProps {
  vpc: IVpc;
}

/**
 * ECR repository, ECS cluster.
 *
 * Session 1: scaffolding only. Fargate task definition, ALB, target group,
 * service, and auto-scaling policy are added in session 2 once the
 * orchestrator Docker image exists and the env-var contract is locked.
 */
export class ComputeStack extends Stack implements ComputeOutputs {
  public readonly ecrRepository: Repository;
  public readonly albDnsName: string;
  public readonly cluster: Cluster;

  constructor(scope: Construct, id: string, props: ComputeStackProps) {
    super(scope, id, props);
    Object.entries(TAGS).forEach(([k, v]) => this.tags.setTag(k, v));

    this.ecrRepository = new Repository(this, 'OrchestratorRepo', {
      repositoryName: RESOURCE_NAMES.ecrRepo,
      imageTagMutability: TagMutability.MUTABLE,
      imageScanOnPush: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          description: 'Expire untagged images after 1 day',
          tagStatus: undefined,
          maxImageAge: { toDays: () => 1, toMilliseconds: () => 86400000 } as never,
          rulePriority: 1,
        },
      ],
    });

    this.cluster = new Cluster(this, 'Cluster', {
      vpc: props.vpc,
      clusterName: RESOURCE_NAMES.ecsCluster,
      containerInsightsV2: ContainerInsights.ENABLED,
      enableFargateCapacityProviders: true,
    });

    // Placeholder until ALB is wired in session 2
    this.albDnsName = 'not-yet-deployed';
  }
}
