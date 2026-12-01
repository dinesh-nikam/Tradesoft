// TradeSoft MCP server (stdio, JSON-RPC 2.0) exposing trading analytics.
// This is a DATA PROVIDER, not an AI. It returns structured data for an
// LLM client to interpret. No AI logic, no fabricated insights.
import { Pool } from 'pg';
import {
  getAnalystContext,
  getDataQualityForUser,
  getUserPermissionCodes,
  listJournalEntries,
  listAlertRules,
  listAlertEvents,
  listInsiderTxns,
} from '@tradesoft/db';
import { canUseTool, TOOL_PERMISSIONS, type McpToolName } from './permissions.ts';

const pool = new Pool({ connectionString: process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL });
const USER_ID = process.env.TRADESOFT_USER_ID ?? '';

function send(obj: unknown) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

const TOOLS = [
  {
    name: 'get_analyst_context',
    description:
      'Aggregated trading performance context: edge audit (win rate, expectancy, profit factor, max drawdown, confidence level based on sample size), behavioral flags (revenge trading, size escalation, overtrading, time-of-day weakness with occurrence counts), setup analytics, portfolio risk, and recent journal entries. Returns raw data — interpretation is left to the caller.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_data_quality',
    description:
      'Reports on the completeness and reliability of the stored trading data: total trade count, date range, number of distinct trading days, setups classified vs unclassified, trades with R-multiples, and trades missing MFE/MAE enrichment. Use this before interpreting any analytics — small sample sizes make metrics unreliable.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_journal',
    description:
      'List trade journal entries (thesis, post-trade review) for the user, optionally filtered by trade ID.',
    inputSchema: { type: 'object', properties: { tradeId: { type: 'string' } }, required: [] },
  },
  {
    name: 'list_alerts',
    description: 'List alert rules configured by the user.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_alert_events',
    description: 'List recent alert trigger events for the user.',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_insider',
    description: 'List insider transactions, optionally filtered by symbol.',
    inputSchema: { type: 'object', properties: { symbol: { type: 'string' } }, required: [] },
  },
];

async function handleTool(name: string, args: Record<string, unknown>) {
  if (!USER_ID) {
    throw new Error('TRADESOFT_USER_ID environment variable is required');
  }
  const c = await pool.connect();
  try {
    const permissions = await getUserPermissionCodes(c, USER_ID);
    if (!canUseTool(name, permissions)) {
      const required = TOOL_PERMISSIONS[name as McpToolName];
      throw new Error(`Forbidden: tool '${name}' requires permission '${required}'`);
    }
    if (name === 'get_analyst_context') {
      const ctx = await getAnalystContext(c, USER_ID);
      return { content: [{ type: 'text', text: JSON.stringify(ctx, null, 2) }] };
    }
    if (name === 'get_data_quality') {
      const quality = await getDataQualityForUser(c, USER_ID);
      return { content: [{ type: 'text', text: JSON.stringify(quality, null, 2) }] };
    }
    if (name === 'list_journal') {
      const items = await listJournalEntries(c, USER_ID, args.tradeId as string | undefined);
      return { content: [{ type: 'text', text: JSON.stringify(items, null, 2) }] };
    }
    if (name === 'list_alerts') {
      const items = await listAlertRules(c, USER_ID);
      return { content: [{ type: 'text', text: JSON.stringify(items, null, 2) }] };
    }
    if (name === 'list_alert_events') {
      const items = await listAlertEvents(c, USER_ID);
      return { content: [{ type: 'text', text: JSON.stringify(items, null, 2) }] };
    }
    if (name === 'list_insider') {
      const items = await listInsiderTxns(c, args.symbol as string | undefined);
      return { content: [{ type: 'text', text: JSON.stringify(items, null, 2) }] };
    }
    throw new Error(`Unknown tool: ${name}`);
  } finally {
    c.release();
  }
}

async function main() {
  const rl = (await import('node:readline')).createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let req: { id?: number | string; method: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, method, params } = req;
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'tradesoft-data-provider', version: '0.2.0' },
        },
      });
      continue;
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      continue;
    }
    if (method === 'tools/call') {
      try {
        const result = await handleTool(
          params?.name as string,
          (params?.arguments as Record<string, unknown>) ?? {},
        );
        send({ jsonrpc: '2.0', id, result });
      } catch (e) {
        send({ jsonrpc: '2.0', id, error: { code: -32000, message: String(e) } });
      }
      continue;
    }
    if (method === 'notifications/initialized') continue;
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }
}

main().catch((e) => {
  process.stderr.write(String(e) + '\n');
  process.exit(1);
});
