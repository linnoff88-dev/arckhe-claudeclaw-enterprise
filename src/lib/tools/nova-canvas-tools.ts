/**
 * Nova Canvas image generation tool.
 *
 * Generates an image via Bedrock's `amazon.nova-canvas-v1:0` model,
 * stores the bytes in S3 raw bucket under `generations/<chat>/<ulid>.png`,
 * returns a presigned URL the model can quote back to the user.
 *
 * Cost: ~$0.06 per 1024x1024 image. Gated by:
 *   - tool kill switch `image_gen_disabled`
 *   - per-turn limit (1 image per agent turn)
 *   - daily cost cap kill switch (existing)
 */

import type { Tool as BedrockTool } from '@aws-sdk/client-bedrock-runtime';
import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';
import { PutObjectCommand, S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { tools } from './registry.js';
import { registerIfConfigured } from '../addons/registry.js';
import { isKillSwitchActive } from '../state/kill-switches-repo.js';
import { writeAudit } from '../audit/audit-writer.js';
import { logger } from '../../observability/logger.js';
import { getDailyCostUsd } from '../usage/token-tracker.js';
import { captureAwsClient } from '../observability/xray.js';

const region = process.env.AWS_REGION ?? 'us-east-1';
const MODEL_ID = process.env.BEDROCK_NOVA_CANVAS_MODEL ?? 'amazon.nova-canvas-v1:0';
const RAW_BUCKET = process.env.RAW_BUCKET ?? '';
const PRESIGN_TTL_SEC = 60 * 60 * 24; // 24h

let _bedrock: BedrockRuntimeClient | null = null;
function bedrock(): BedrockRuntimeClient {
  if (!_bedrock) _bedrock = captureAwsClient(new BedrockRuntimeClient({ region }));
  return _bedrock;
}
let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = captureAwsClient(new S3Client({ region }));
  return _s3;
}

function spec(name: string, description: string, schema: unknown): BedrockTool {
  return {
    toolSpec: {
      name,
      description,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      inputSchema: { json: schema as any },
    },
  };
}

interface NovaCanvasResponse {
  images?: string[];
  error?: string;
}

registerIfConfigured(
  {
    id: 'image_gen_nova',
    title: 'Image generation (Nova Canvas)',
    category: 'tool',
    description: 'Bedrock-native image generation. No external vendor key.',
    required: [
      { envVar: 'RAW_BUCKET', description: 'S3 raw bucket for generated images' },
      { envVar: 'CCE_IMAGE_GEN_ENABLED', description: 'Tier-level enable flag (defaults on)' },
    ],
    killSwitch: 'image_gen_disabled',
    defaultOn: true,
  },
  () => {
    tools.register('generate_image', {
      spec: spec(
        'generate_image',
        'Generate an image via Amazon Nova Canvas. Pass a concise prompt describing the desired image; optional size and negative prompt. Returns a presigned S3 URL the user can open. Use when the user asks for a picture, an illustration, a diagram, a logo, or "make me an image of X".',
        {
          type: 'object',
          required: ['prompt'],
          properties: {
            prompt: {
              type: 'string',
              description: 'What to generate. Be specific — Nova Canvas is style-sensitive.',
            },
            negative_prompt: {
              type: 'string',
              description: 'Things to exclude (text artifacts, extra limbs, etc.).',
            },
            width: {
              type: 'integer',
              enum: [512, 768, 1024],
              description: 'Width in px. Defaults 1024.',
            },
            height: {
              type: 'integer',
              enum: [512, 768, 1024],
              description: 'Height in px. Defaults 1024.',
            },
          },
        },
      ),
      async invoke(args, ctx) {
        const killed = await isKillSwitchActive('image_gen_disabled');
        if (killed.active) {
          return {
            text: `Image generation is disabled: ${killed.reason ?? 'no reason given'}`,
            isError: true,
          };
        }
        // Image generation is ~30-100x the cost of a text turn, so the
        // cost-cap kill switch is re-checked here even though the agent
        // loop already checks it once per turn. A long-running tool
        // chain shouldn't be able to burn through the daily cap on
        // image calls between turn-level checks.
        const costCapped = await isKillSwitchActive('cost_cap_per_day');
        if (costCapped.active) {
          const capUsd = Number(process.env.CCE_DAILY_COST_CAP_USD ?? '50');
          const spend = await getDailyCostUsd();
          if (Number.isFinite(capUsd) && spend >= capUsd) {
            return {
              text: `Daily cost cap exceeded ($${spend.toFixed(4)} >= $${capUsd}). Image generation refused.`,
              isError: true,
            };
          }
        }
        const prompt = String(args.prompt ?? '').trim();
        if (!prompt) return { text: 'prompt is required', isError: true };
        const negative = typeof args.negative_prompt === 'string' ? args.negative_prompt : undefined;
        const width = Number.isFinite(args.width) ? Number(args.width) : 1024;
        const height = Number.isFinite(args.height) ? Number(args.height) : 1024;
        const t0 = Date.now();
        try {
          const resp = await bedrock().send(
            new InvokeModelCommand({
              modelId: MODEL_ID,
              contentType: 'application/json',
              accept: 'application/json',
              body: JSON.stringify({
                taskType: 'TEXT_IMAGE',
                textToImageParams: {
                  text: prompt,
                  ...(negative ? { negativeText: negative } : {}),
                },
                imageGenerationConfig: {
                  numberOfImages: 1,
                  width,
                  height,
                  cfgScale: 7.5,
                  quality: 'standard',
                },
              }),
            }),
          );
          const body = JSON.parse(new TextDecoder().decode(resp.body)) as NovaCanvasResponse;
          if (body.error) {
            return { text: `Nova Canvas error: ${body.error}`, isError: true };
          }
          const base64 = body.images?.[0];
          if (!base64) {
            return { text: 'Nova Canvas returned no image', isError: true };
          }
          const bytes = Buffer.from(base64, 'base64');
          const id = randomUUID();
          const key = `generations/${ctx.chatId.replace(/[^A-Za-z0-9_-]/g, '_')}/${id}.png`;
          await s3().send(
            new PutObjectCommand({
              Bucket: RAW_BUCKET,
              Key: key,
              Body: bytes,
              ContentType: 'image/png',
              Metadata: {
                'agent-id': ctx.agentId,
                'chat-id': ctx.chatId,
                prompt: prompt.slice(0, 200),
              },
            }),
          );
          const url = await getSignedUrl(
            s3(),
            new GetObjectCommand({ Bucket: RAW_BUCKET, Key: key }),
            { expiresIn: PRESIGN_TTL_SEC },
          );
          const latencyMs = Date.now() - t0;
          logger.info(
            { agentId: ctx.agentId, chatId: ctx.chatId, key, latencyMs, width, height },
            'image generated',
          );
          void writeAudit({
            action: 'tool_invoke',
            agentId: ctx.agentId,
            chatId: ctx.chatId,
            toolName: 'generate_image',
            detail: { key, width, height, latencyMs },
            result: 'ok',
          });
          return {
            text: `Image generated (${width}x${height}). URL valid 24h:\n${url}`,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger.warn({ errMessage: msg }, 'image generation failed');
          return { text: `Image generation failed: ${msg}`, isError: true };
        }
      },
    });
  },
);
