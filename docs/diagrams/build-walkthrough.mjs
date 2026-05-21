#!/usr/bin/env node
/**
 * Builds docs/diagrams/system-walkthrough.excalidraw — a non-technical
 * end-to-end story of the ClaudeClaw system where each microservice is
 * personified with a name + one-liner role.
 *
 * Open the output by dragging the .excalidraw file onto excalidraw.com
 * (or the Excalidraw desktop app / VS Code extension).
 */

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, 'system-walkthrough.excalidraw');

// ─── helpers ─────────────────────────────────────────────────────────
let _idCounter = 1;
const nextId = () => `el-${(_idCounter++).toString(36)}`;
const seed = () => Math.floor(Math.random() * 1e9);
const now = () => Date.now();

const elements = [];

const base = () => ({
  isDeleted: false,
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  groupIds: [],
  frameId: null,
  roundness: null,
  boundElements: [],
  updated: now(),
  link: null,
  locked: false,
  seed: seed(),
  version: 1,
  versionNonce: seed(),
});

function rect({ x, y, w, h, fill = '#fff', stroke = '#1e1e1e', rounded = true, sw = 2 }) {
  const id = nextId();
  elements.push({
    ...base(),
    type: 'rectangle',
    id,
    x, y, width: w, height: h,
    strokeColor: stroke,
    backgroundColor: fill,
    fillStyle: 'solid',
    strokeWidth: sw,
    roundness: rounded ? { type: 3 } : null,
    boundElements: [],
  });
  return id;
}

function ellipse({ x, y, w, h, fill = '#fff', stroke = '#1e1e1e' }) {
  const id = nextId();
  elements.push({
    ...base(),
    type: 'ellipse',
    id,
    x, y, width: w, height: h,
    strokeColor: stroke,
    backgroundColor: fill,
    fillStyle: 'solid',
    boundElements: [],
  });
  return id;
}

function text({ x, y, w, h, str, size = 20, color = '#1e1e1e', containerId = null, align = 'center', valign = 'middle', font = 5 }) {
  const id = nextId();
  elements.push({
    ...base(),
    type: 'text',
    id,
    x, y, width: w, height: h,
    strokeColor: color,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    text: str,
    fontSize: size,
    fontFamily: font,
    textAlign: align,
    verticalAlign: valign,
    containerId,
    originalText: str,
    lineHeight: 1.25,
    autoResize: true,
    baseline: Math.round(size * 0.85),
  });
  if (containerId) {
    const container = elements.find((e) => e.id === containerId);
    if (container) container.boundElements.push({ id, type: 'text' });
  }
  return id;
}

// A "character card": rounded box with an emoji+name header and a
// one-line role description underneath. Returns the box id so arrows
// can bind to it.
function card({ x, y, name, role, fill = '#ffffff', stroke = '#1e1e1e', w = 220, h = 110 }) {
  const id = rect({ x, y, w, h, fill, stroke });
  text({
    x: x + 10, y: y + 10, w: w - 20, h: 32,
    str: name, size: 22, font: 5,
    align: 'center', valign: 'top',
  });
  text({
    x: x + 12, y: y + 50, w: w - 24, h: h - 60,
    str: role, size: 14, color: '#454545', font: 5,
    align: 'center', valign: 'top',
  });
  return id;
}

function header(x, y, w, str, size = 28) {
  text({
    x, y, w, h: 40, str, size, color: '#1e1e1e', font: 5,
    align: 'center', valign: 'top',
  });
}

function sectionBox({ x, y, w, h, fill, stroke }) {
  return rect({ x, y, w, h, fill, stroke, sw: 1 });
}

function arrow({ from, to, color = '#1e1e1e', dashed = false, label }) {
  const fromEl = elements.find((e) => e.id === from);
  const toEl = elements.find((e) => e.id === to);
  if (!fromEl || !toEl) return null;
  const sx = fromEl.x + fromEl.width / 2;
  const sy = fromEl.y + fromEl.height / 2;
  const tx = toEl.x + toEl.width / 2;
  const ty = toEl.y + toEl.height / 2;
  const id = nextId();
  elements.push({
    ...base(),
    type: 'arrow',
    id,
    x: sx, y: sy,
    width: tx - sx, height: ty - sy,
    strokeColor: color,
    backgroundColor: 'transparent',
    strokeWidth: 2,
    strokeStyle: dashed ? 'dashed' : 'solid',
    points: [[0, 0], [tx - sx, ty - sy]],
    lastCommittedPoint: [tx - sx, ty - sy],
    startBinding: { elementId: from, focus: 0, gap: 6 },
    endBinding: { elementId: to, focus: 0, gap: 6 },
    startArrowhead: null,
    endArrowhead: 'arrow',
    elbowed: false,
  });
  fromEl.boundElements.push({ id, type: 'arrow' });
  toEl.boundElements.push({ id, type: 'arrow' });
  if (label) {
    // Mid-arrow label
    const lx = sx + (tx - sx) / 2 - 60;
    const ly = sy + (ty - sy) / 2 - 12;
    text({ x: lx, y: ly, w: 120, h: 24, str: label, size: 13, color: color, font: 5 });
  }
  return id;
}

// ─── palette ─────────────────────────────────────────────────────────
const C = {
  surfaceFill: '#e7f5ff',
  surfaceStroke: '#1864ab',
  gateFill: '#fff5f5',
  gateStroke: '#c92a2a',
  brainFill: '#fff9db',
  brainStroke: '#e67700',
  libraryFill: '#f3f0ff',
  libraryStroke: '#5f3dc4',
  advisorFill: '#fef0f6',
  advisorStroke: '#a61e4d',
  helperFill: '#ebfbee',
  helperStroke: '#2b8a3e',
  warehouseFill: '#fff4e6',
  warehouseStroke: '#d9480f',
  bgFill: '#f1f3f5',
  bgStroke: '#495057',
  flow: '#1864ab',
  flowReturn: '#2b8a3e',
  flowBg: '#868e96',
};

// ─── title ───────────────────────────────────────────────────────────
header(80, 30, 2640, 'ClaudeClaw Enterprise · who does what when you say hi', 38);
text({
  x: 80, y: 80, w: 2640, h: 32,
  str: 'Each box is a real microservice with a friendly name. Solid blue arrows = the live conversation. Dashed gray = always-on background helpers.',
  size: 16, color: '#495057', font: 5, align: 'center', valign: 'top',
});

// ─── 1. SURFACES (top) ──────────────────────────────────────────────
const surfaceY = 160;
header(900, surfaceY - 50, 1000, '1.  Where people say hi', 22);
sectionBox({ x: 880, y: surfaceY - 10, w: 1040, h: 150, fill: '#f8f9fa', stroke: '#adb5bd' });

const sally = card({
  x: 920, y: surfaceY + 10,
  name: 'Sally  📱',
  role: 'Slack surface — handles DMs and channel @mentions. Verifies the signature on every webhook.',
  fill: C.surfaceFill, stroke: C.surfaceStroke,
  w: 290, h: 120,
});
const tom = card({
  x: 1250, y: surfaceY + 10,
  name: 'Tom  💬',
  role: 'Telegram surface. Voice in → voice out via Polly + Transcribe.',
  fill: C.surfaceFill, stroke: C.surfaceStroke,
  w: 290, h: 120,
});
const mira = card({
  x: 1580, y: surfaceY + 10,
  name: 'Mira  🖥️',
  role: 'Mission Control SPA at /dashboard. Bearer-token gated; lets you drive a turn from a browser.',
  fill: C.surfaceFill, stroke: C.surfaceStroke,
  w: 290, h: 120,
});

// ─── 2. GATEKEEPERS ──────────────────────────────────────────────────
const gateY = 410;
header(880, gateY - 50, 1040, '2.  The gatekeepers (front door)', 22);
sectionBox({ x: 880, y: gateY - 10, w: 1040, h: 200, fill: '#fff5f5', stroke: '#fcc2c3' });

const eddie = card({
  x: 920, y: gateY + 10,
  name: 'Eddie  🌐',
  role: 'CloudFront edge. Caches /dashboard assets globally. Sends a secret header to prove the request came from him.',
  fill: C.gateFill, stroke: C.gateStroke,
  w: 290, h: 170,
});
const wally = card({
  x: 1250, y: gateY + 10,
  name: 'Wally  🛡️',
  role: 'WAF. Blocks the OWASP top-10 and rate-limits hostile IPs at 2000 req/5min before they reach the door.',
  fill: C.gateFill, stroke: C.gateStroke,
  w: 290, h: 170,
});
const bob = card({
  x: 1580, y: gateY + 10,
  name: 'Bob  🚪',
  role: 'ALB origin gate (B1). "Got the password header? Pass. No password? 403 ‘origin only’."',
  fill: C.gateFill, stroke: C.gateStroke,
  w: 290, h: 170,
});

// ─── 3. THE CONDUCTOR ────────────────────────────────────────────────
const brainY = 700;
header(880, brainY - 50, 1040, '3.  The conductor (brain room)', 22);
sectionBox({ x: 880, y: brainY - 10, w: 1040, h: 170, fill: '#fff9db', stroke: '#ffe066' });

const carla = card({
  x: 1010, y: brainY + 10,
  name: 'Carla  🎩',
  role: 'Fargate orchestrator. The conductor — takes the message, asks the librarians, calls the advisor, dispatches helpers, sends the reply.',
  fill: C.brainFill, stroke: C.brainStroke,
  w: 480, h: 140,
});
const dex = card({
  x: 1520, y: brainY + 10,
  name: 'Dex  🕵️',
  role: 'X-Ray sidecar. Walks two steps behind Carla writing down every move (Bedrock, DDB, S3, Polly).',
  fill: C.brainFill, stroke: C.brainStroke,
  w: 320, h: 140,
});

// ─── 4. LIBRARY (DDB) ────────────────────────────────────────────────
const libY = 980;
header(80, libY - 50, 700, '4.  The library  (DDB tables)', 22);
sectionBox({ x: 80, y: libY - 10, w: 700, h: 500, fill: '#f3f0ff', stroke: '#d0bfff' });

const memo = card({
  x: 110, y: libY + 10, name: 'Memo  📓',
  role: 'Sessions — recent turns per chat. The short-term memory.',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
const rosa = card({
  x: 450, y: libY + 10, name: 'Rosa  🌱',
  role: 'Memories — durable facts you told the bot to remember.',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
const cal = card({
  x: 110, y: libY + 130, name: 'Cal  📅',
  role: 'Scheduled tasks — "remind me in 5 min", "every Monday at 9".',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
const tess = card({
  x: 450, y: libY + 130, name: 'Tess  📝',
  role: 'Audit log — append-only. IAM deny on delete. Truth-teller.',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
const ben = card({
  x: 110, y: libY + 250, name: 'Ben  🛑',
  role: 'Kill switches — 19 circuit breakers. Flip to disable a feature in ~10s.',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
const others = card({
  x: 450, y: libY + 250, name: 'the rest  📚',
  role: 'Hive mind, missions, tokens, agent files, queue lease, compaction, …',
  fill: C.libraryFill, stroke: C.libraryStroke, w: 300, h: 100,
});
text({
  x: 110, y: libY + 380, w: 640, h: 60,
  str: '14 DDB tables total. Every row encrypted with Locksmith Luca\'s data key.',
  size: 13, color: '#495057', font: 5, align: 'center', valign: 'top',
});

// ─── 5. THE ADVISOR (Bedrock) ─────────────────────────────────────────
const advY = 980;
header(840, advY - 50, 700, '5.  The wise advisor', 22);
sectionBox({ x: 840, y: advY - 10, w: 700, h: 500, fill: '#fef0f6', stroke: '#faa2c1' });

const saanvi = card({
  x: 880, y: advY + 30, name: 'Saanvi  🧙',
  role: 'Bedrock Claude. Reads the conversation, decides which tool to call (or just talks), streams the reply back token by token.',
  fill: C.advisorFill, stroke: C.advisorStroke,
  w: 620, h: 200,
});
const phil = card({
  x: 880, y: advY + 250, name: 'Phil  🧹',
  role: 'Bedrock Guardrail. Sits between Carla and Saanvi. Filters 19 types of PII + prompt-injection on both the input AND the output.',
  fill: C.advisorFill, stroke: C.advisorStroke,
  w: 620, h: 180,
});

// ─── 6. THE HELPERS (tools) ──────────────────────────────────────────
const helpY = 980;
header(1600, helpY - 50, 1100, '6.  The helper crew  (tools)', 22);
sectionBox({ x: 1600, y: helpY - 10, w: 1100, h: 500, fill: '#ebfbee', stroke: '#a9e34b' });

const ada = card({
  x: 1630, y: helpY + 10, name: 'Ada  🎨',
  role: 'Nova Canvas. Draws images on request.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const stella = card({
  x: 1900, y: helpY + 10, name: 'Stella  📄',
  role: 'PDF / DOCX / XLSX maker.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const scarlet = card({
  x: 2170, y: helpY + 10, name: 'Scarlet  🔍',
  role: 'Live web search via Tavily/Brave/Exa.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const pete = card({
  x: 2440, y: helpY + 10, name: 'Pete  📬',
  role: 'SES email sender.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const polly = card({
  x: 1630, y: helpY + 120, name: 'Polly  🔊',
  role: 'TTS for voice replies on Telegram.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const tina = card({
  x: 1900, y: helpY + 120, name: 'Tina  🎙️',
  role: 'Transcribe — voice notes → text.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const vex = card({
  x: 2170, y: helpY + 120, name: 'Vex  🧭',
  role: 'S3 Vectors semantic search.',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
const more = card({
  x: 2440, y: helpY + 120, name: '… plus 16 more',
  role: 'time, memory, schedule, mission, hive, send_dm, forget_me …',
  fill: C.helperFill, stroke: C.helperStroke, w: 230, h: 90,
});
text({
  x: 1630, y: helpY + 240, w: 1040, h: 60,
  str: 'Carla\'s tool registry routes each tool call to the right helper. Every invocation emits an EMF metric (D2) for Mission Control.',
  size: 13, color: '#495057', font: 5, align: 'center', valign: 'top',
});

// ─── 7. WAREHOUSE (S3) ───────────────────────────────────────────────
const wareY = 1620;
header(80, wareY - 50, 2640, '7.  The warehouse  (S3 buckets — where files actually live)', 22);
sectionBox({ x: 80, y: wareY - 10, w: 2640, h: 200, fill: '#fff4e6', stroke: '#ffd8a8' });

const vinnie = card({
  x: 130, y: wareY + 20, name: 'Vinnie  📦',
  role: 'Raw bucket. Generated PDFs, images, voice files, uploaded docs.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 360, h: 140,
});
const annie = card({
  x: 540, y: wareY + 20, name: 'Annie  🗄️',
  role: 'Logs bucket. CloudTrail + VPC flow + ALB access + ddb-exports/. 90-day → Glacier.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 460, h: 140,
});
const sam = card({
  x: 1050, y: wareY + 20, name: 'Sealed Sam  🔒',
  role: 'Audit lock bucket. S3 Object Lock = write-once-read-many. Even root can\'t modify.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 460, h: 140,
});
const cathy = card({
  x: 1560, y: wareY + 20, name: 'Cathy  📁',
  role: 'Config bucket. agents/*/CLAUDE.md, agents/*/agent.yaml. Hot-reloaded.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 380, h: 140,
});
const curated = card({
  x: 1990, y: wareY + 20, name: 'Curated Curt  📚',
  role: 'Vector store + cleaned-up docs ready for retrieval.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 360, h: 140,
});
const stage = card({
  x: 2400, y: wareY + 20, name: 'Stage Stu  ⏳',
  role: 'Vectors staging. Chunks live here until ingested.',
  fill: C.warehouseFill, stroke: C.warehouseStroke, w: 290, h: 140,
});

// ─── 8. BACKGROUND CHARACTERS ─────────────────────────────────────────
const bgY = 1920;
header(80, bgY - 50, 2640, '8.  Behind the scenes  (always running, you never see them)', 22);
sectionBox({ x: 80, y: bgY - 10, w: 2640, h: 380, fill: '#f1f3f5', stroke: '#adb5bd' });

const beth = card({
  x: 130, y: bgY + 20, name: 'Beth  ⏰',
  role: 'Backup Lambda (A4). Every day at 02:00 UTC: snapshots all 14 library tables to Annie.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const winnie = card({
  x: 540, y: bgY + 20, name: 'Winnie  👀',
  role: 'CloudWatch. Watches every alarm + metric. Calls Annie-the-paging-system when something breaks.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const sentry = card({
  x: 950, y: bgY + 20, name: 'Sentry Sam  👮',
  role: 'GuardDuty (B2). Constant threat scan on every API call. Findings → SNS → your email.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const luca = card({
  x: 1360, y: bgY + 20, name: 'Luca  🔑',
  role: 'KMS. Three keys — data, curated, logs. Everything at rest is encrypted with one of them.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const victor = card({
  x: 1770, y: bgY + 20, name: 'Victor  🗝️',
  role: 'Secrets Manager. Holds Slack tokens, Telegram tokens, dashboard token, encryption keys.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const dave = card({
  x: 2180, y: bgY + 20, name: 'Dave  🚀',
  role: 'GitHub Actions OIDC. Ships new code to prod when you click Run Workflow + type "deploy".',
  fill: '#fff', stroke: C.bgStroke, w: 500, h: 140,
});

const calBackground = card({
  x: 130, y: bgY + 180, name: 'Calendar Cal  📆',
  role: 'In-process scheduler tick. Reads Calendar Cal in the library every 30s and fires due tasks.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const canary = card({
  x: 540, y: bgY + 180, name: 'Canary Coco  🐦',
  role: 'Synthetic test turn every 15 min. If it 5xxs twice in a row → page.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const guard = card({
  x: 950, y: bgY + 180, name: 'Config Conrad  📋',
  role: 'AWS Config (B2, gated). Records every IAM / S3 / VPC change. 15 compliance rules.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const ratel = card({
  x: 1360, y: bgY + 180, name: 'Ratel Ronnie  ⚡',
  role: 'Rate limiter inside Wally. 2000 req per 5 min per IP across the WAF.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const config = card({
  x: 1770, y: bgY + 180, name: 'Hot-reload Hattie  ♻️',
  role: 'Watches Cathy. New agent.yaml hits the bucket → SNS fan-out → every Carla pulls the change in 5 min.',
  fill: '#fff', stroke: C.bgStroke, w: 360, h: 140,
});
const taskGuard = card({
  x: 2180, y: bgY + 180, name: 'Cost-cap Casey  💰',
  role: 'Daily $$ budget watcher. Trips the cost_cap kill switch when spend > CCE_DAILY_COST_CAP_USD.',
  fill: '#fff', stroke: C.bgStroke, w: 500, h: 140,
});

// ─── ARROWS (the live conversation) ───────────────────────────────────
// 1. surfaces → Eddie (the bouncer Eddie sits in front of everyone)
arrow({ from: sally, to: eddie, color: C.flow, label: 'POST /slack/events' });
arrow({ from: tom, to: eddie, color: C.flow, label: 'POST /tg/.../webhook' });
arrow({ from: mira, to: eddie, color: C.flow, label: 'GET /api/...' });

// 2. Eddie → Wally → Bob → Carla
arrow({ from: eddie, to: wally, color: C.flow });
arrow({ from: wally, to: bob, color: C.flow });
arrow({ from: bob, to: carla, color: C.flow, label: 'with secret header' });

// 3. Carla ↔ library
arrow({ from: carla, to: memo, color: C.flow, label: 'getSession' });
arrow({ from: carla, to: rosa, color: C.flow });
arrow({ from: carla, to: tess, color: C.flow, label: 'append audit' });

// 4. Carla ↔ Phil ↔ Saanvi
arrow({ from: carla, to: phil, color: C.flow, label: '"here\'s the prompt"' });
arrow({ from: phil, to: saanvi, color: C.flow, label: 'cleaned' });
arrow({ from: saanvi, to: phil, color: C.flowReturn, label: 'streamed reply' });
arrow({ from: phil, to: carla, color: C.flowReturn, label: 'cleaned reply' });

// 5. Saanvi → helpers (when she decides to call a tool)
arrow({ from: saanvi, to: ada, color: C.flow });
arrow({ from: saanvi, to: stella, color: C.flow });
arrow({ from: saanvi, to: scarlet, color: C.flow });
arrow({ from: saanvi, to: pete, color: C.flow });

// 6. Helpers → warehouse
arrow({ from: ada, to: vinnie, color: C.flow, label: 'store .png' });
arrow({ from: stella, to: vinnie, color: C.flow, label: 'store .pdf' });

// 7. Carla → user (the reply path back through Bob/Wally/Eddie to the surfaces)
arrow({ from: carla, to: sally, color: C.flowReturn, label: 'chat.postMessage' });
arrow({ from: carla, to: tom, color: C.flowReturn });
arrow({ from: carla, to: mira, color: C.flowReturn });

// 8. Background ties
arrow({ from: beth, to: memo, color: C.flowBg, dashed: true });
arrow({ from: beth, to: annie, color: C.flowBg, dashed: true, label: 'daily 02:00 UTC' });
arrow({ from: winnie, to: tess, color: C.flowBg, dashed: true });
arrow({ from: sentry, to: winnie, color: C.flowBg, dashed: true });
arrow({ from: luca, to: vinnie, color: C.flowBg, dashed: true, label: 'encrypts at rest' });
arrow({ from: luca, to: annie, color: C.flowBg, dashed: true });
arrow({ from: victor, to: carla, color: C.flowBg, dashed: true, label: 'tokens at boot' });
arrow({ from: dex, to: carla, color: C.flowBg, dashed: true });
arrow({ from: dave, to: carla, color: C.flowBg, dashed: true, label: 'ECR :latest' });
arrow({ from: canary, to: carla, color: C.flowBg, dashed: true });
arrow({ from: ratel, to: wally, color: C.flowBg, dashed: true });
arrow({ from: config, to: cathy, color: C.flowBg, dashed: true });
arrow({ from: config, to: carla, color: C.flowBg, dashed: true });
arrow({ from: taskGuard, to: ben, color: C.flowBg, dashed: true, label: 'trips kill switch' });
arrow({ from: calBackground, to: cal, color: C.flowBg, dashed: true });

// ─── LEGEND ───────────────────────────────────────────────────────────
const legX = 80, legY = 110;
sectionBox({ x: legX, y: legY, w: 770, h: 80, fill: '#fff', stroke: '#dee2e6' });
text({
  x: legX + 10, y: legY + 10, w: 750, h: 20,
  str: 'colour key',
  size: 14, color: '#1e1e1e', font: 5, align: 'left', valign: 'top',
});
text({
  x: legX + 10, y: legY + 32, w: 750, h: 40,
  str:
    'blue surfaces · red gates · yellow brain · purple library · pink advisor · green helpers · orange warehouse · gray background',
  size: 12, color: '#495057', font: 5, align: 'left', valign: 'top',
});

// ─── WRITE ────────────────────────────────────────────────────────────
const doc = {
  type: 'excalidraw',
  version: 2,
  source: 'claudeclaw-enterprise/docs/diagrams/build-walkthrough.mjs',
  elements,
  appState: {
    gridSize: null,
    viewBackgroundColor: '#fafafa',
  },
  files: {},
};

writeFileSync(OUT, JSON.stringify(doc, null, 2));
// eslint-disable-next-line no-console
console.log(`wrote ${elements.length} elements → ${OUT}`);
