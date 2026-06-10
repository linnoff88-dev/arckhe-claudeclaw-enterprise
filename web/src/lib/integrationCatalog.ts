// Static catalog of tool integrations reachable through AWS. Tiles deep-link
// to the AWS console (AgentCore Gateway / Quick Suite / Marketplace) in a new
// tab; the actual connection is configured there, so nothing here touches our
// backend or stores credentials.
import salesforce from '../assets/integrations/salesforce.svg';
import slack from '../assets/integrations/slack.svg';
import jira from '../assets/integrations/jira.svg';
import asana from '../assets/integrations/asana.svg';
import zendesk from '../assets/integrations/zendesk.svg';
import confluence from '../assets/integrations/confluence.svg';
import box from '../assets/integrations/box.svg';
import canva from '../assets/integrations/canva.svg';
import hubspot from '../assets/integrations/hubspot.svg';
import huggingface from '../assets/integrations/huggingface.svg';
import intercom from '../assets/integrations/intercom.svg';
import linear from '../assets/integrations/linear.svg';
import monday from '../assets/integrations/monday.svg';
import notion from '../assets/integrations/notion.svg';
import pagerduty from '../assets/integrations/pagerduty.svg';
import zapier from '../assets/integrations/zapier.svg';

// Docs-canonical console entry points. The AgentCore console is region-aware
// and redirects to the caller's last-used region, same as the Secrets Manager
// link below in this page.
export const AGENTCORE_CONSOLE_URL = 'https://console.aws.amazon.com/bedrock-agentcore/home#/gateways';
export const QUICK_SUITE_URL = 'https://quick.aws.com';
export const MARKETPLACE_MCP_URL = 'https://aws.amazon.com/marketplace/search/results?searchTerms=MCP+server';

export interface CatalogTool {
  id: string;
  name: string;
  description: string;
  /** Bundled brand mark; tools without a clean vector asset render a monogram chip. */
  logo?: string;
  href: string;
}

/**
 * Pre-built 1-click integrations offered by Amazon Bedrock AgentCore Gateway.
 * Connecting one turns the vendor's API into MCP tools agents can call, with
 * OAuth handled by AgentCore Identity (tokens live in AWS's token vault, not
 * in this product's database).
 */
export const GATEWAY_TOOLS: CatalogTool[] = [
  { id: 'salesforce', name: 'Salesforce', description: 'CRM records, leads, and cases as agent tools.', logo: salesforce, href: AGENTCORE_CONSOLE_URL },
  { id: 'slack', name: 'Slack', description: 'Post messages and read channels from agents.', logo: slack, href: AGENTCORE_CONSOLE_URL },
  { id: 'jira', name: 'Jira', description: 'Create and triage issues from agent workflows.', logo: jira, href: AGENTCORE_CONSOLE_URL },
  { id: 'asana', name: 'Asana', description: 'Let agents create and update tasks and projects.', logo: asana, href: AGENTCORE_CONSOLE_URL },
  { id: 'zendesk', name: 'Zendesk', description: 'Tickets and support workflows, agent-driven.', logo: zendesk, href: AGENTCORE_CONSOLE_URL },
];

/**
 * Hosted MCP connectors available through Amazon Quick Suite. Listed for
 * discoverability; they connect inside Quick Suite, not inside this product.
 */
export const QUICK_SUITE_TOOLS: CatalogTool[] = [
  { id: 'qs-asana', name: 'Asana', description: 'Hosted MCP connector for tasks and projects.', logo: asana, href: QUICK_SUITE_URL },
  { id: 'qs-box', name: 'Box', description: 'Files and folders over hosted MCP.', logo: box, href: QUICK_SUITE_URL },
  { id: 'qs-canva', name: 'Canva', description: 'Designs and brand assets over hosted MCP.', logo: canva, href: QUICK_SUITE_URL },
  { id: 'qs-confluence', name: 'Confluence', description: 'Pages and spaces over hosted MCP.', logo: confluence, href: QUICK_SUITE_URL },
  { id: 'qs-hubspot', name: 'HubSpot', description: 'Contacts, deals, and tickets over hosted MCP.', logo: hubspot, href: QUICK_SUITE_URL },
  { id: 'qs-huggingface', name: 'Hugging Face', description: 'Models and datasets over hosted MCP.', logo: huggingface, href: QUICK_SUITE_URL },
  { id: 'qs-intercom', name: 'Intercom', description: 'Conversations and contacts over hosted MCP.', logo: intercom, href: QUICK_SUITE_URL },
  { id: 'qs-jira', name: 'Jira', description: 'Hosted MCP connector for issues and boards.', logo: jira, href: QUICK_SUITE_URL },
  { id: 'qs-linear', name: 'Linear', description: 'Issues and cycles over hosted MCP.', logo: linear, href: QUICK_SUITE_URL },
  { id: 'qs-monday', name: 'monday.com', description: 'Boards and items over hosted MCP.', logo: monday, href: QUICK_SUITE_URL },
  { id: 'qs-notion', name: 'Notion', description: 'Pages and databases over hosted MCP.', logo: notion, href: QUICK_SUITE_URL },
  { id: 'qs-pagerduty', name: 'PagerDuty', description: 'Incidents and on-call over hosted MCP.', logo: pagerduty, href: QUICK_SUITE_URL },
  { id: 'qs-workato', name: 'Workato', description: 'Recipes and automations over hosted MCP.', href: QUICK_SUITE_URL },
  { id: 'qs-zapier', name: 'Zapier', description: 'Zaps and 7,000+ app actions over hosted MCP.', logo: zapier, href: QUICK_SUITE_URL },
];
