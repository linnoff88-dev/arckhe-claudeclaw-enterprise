/**
 * DynamoDB DocumentClient singleton.
 *
 * Module-level instance; reuse across the process. Region comes from
 * AWS_REGION (injected by ECS at task start).
 */

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

const region = process.env.AWS_REGION ?? 'us-east-1';

let _doc: DynamoDBDocumentClient | null = null;

export function ddb(): DynamoDBDocumentClient {
  if (!_doc) {
    _doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
      marshallOptions: {
        removeUndefinedValues: true,
        convertEmptyValues: false,
      },
    });
  }
  return _doc;
}

/** Test helper: reset the cached client. */
export function resetDdbCache(): void {
  _doc = null;
}
