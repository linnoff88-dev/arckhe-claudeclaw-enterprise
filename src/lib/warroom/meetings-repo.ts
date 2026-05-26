import { randomUUID } from 'node:crypto';
import { GetCommand, PutCommand, UpdateCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from '../state/ddb.js';
import type { Meeting } from './types.js';

const TABLE = process.env.TABLE_WARROOM_MEETINGS ?? 'claudeclaw-warroom-meetings';

export async function createMeeting(args: {
  createdBy: string;
  title: string;
  participants: string[];
  toolPolicyOverride?: Record<string, boolean>;
  importMemoriesFrom?: string[];
}): Promise<Meeting> {
  const meetingId = randomUUID();
  const meeting: Meeting = {
    meetingId,
    createdBy: args.createdBy,
    title: args.title,
    status: 'active',
    participants: args.participants,
    membershipVersion: 1,
    toolPolicyOverride: args.toolPolicyOverride,
    importMemoriesFrom: args.importMemoriesFrom ?? [],
    createdAt: new Date().toISOString(),
  };
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: { PK: `MEETING#${meetingId}`, SK: 'META', ...meeting },
    }),
  );
  return meeting;
}

export async function getMeeting(meetingId: string): Promise<Meeting | null> {
  const out = await ddb().send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: `MEETING#${meetingId}`, SK: 'META' },
    }),
  );
  return out.Item ? (out.Item as Meeting) : null;
}

export async function endMeeting(meetingId: string): Promise<void> {
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `MEETING#${meetingId}`, SK: 'META' },
      UpdateExpression: 'SET #s = :s, endedAt = :t',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'ended', ':t': new Date().toISOString() },
    }),
  );
}

export async function addParticipant(meetingId: string, userId: string): Promise<number> {
  const result = await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `MEETING#${meetingId}`, SK: 'META' },
      UpdateExpression: 'SET participants = list_append(participants, :p), membershipVersion = membershipVersion + :one',
      ExpressionAttributeValues: { ':p': [userId], ':one': 1 },
      ReturnValues: 'ALL_NEW',
    }),
  );
  return (result.Attributes as Meeting).membershipVersion;
}

export async function removeParticipant(meetingId: string, userId: string): Promise<number> {
  const meeting = await getMeeting(meetingId);
  if (!meeting) throw new Error('meeting not found');
  const updated = meeting.participants.filter((p) => p !== userId);
  const result = await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `MEETING#${meetingId}`, SK: 'META' },
      UpdateExpression: 'SET participants = :p, membershipVersion = membershipVersion + :one',
      ExpressionAttributeValues: { ':p': updated, ':one': 1 },
      ReturnValues: 'ALL_NEW',
    }),
  );
  return (result.Attributes as Meeting).membershipVersion;
}

export async function listMyMeetings(userId: string, limit = 20): Promise<Meeting[]> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'begins_with(PK, :prefix)',
      ExpressionAttributeValues: { ':prefix': 'MEETING#' },
      Limit: limit * 5,
    }),
  );
  return (out.Items ?? [])
    .filter((i) => {
      const m = i as Meeting;
      return m.createdBy === userId || m.participants?.includes(userId);
    })
    .slice(0, limit) as Meeting[];
}
