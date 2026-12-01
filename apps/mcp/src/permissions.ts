// Permission codes required by each MCP data-provider tool.
// Tools absent from this map are handled by the dispatcher's existing unknown-tool error.
export const TOOL_PERMISSIONS = {
  get_analyst_context: 'analyst:read',
  get_data_quality: 'analyst:read',
  list_journal: 'journal:read',
  list_alerts: 'alert:read',
  list_alert_events: 'alert:read',
  list_insider: 'insider:read',
} as const;

export type McpToolName = keyof typeof TOOL_PERMISSIONS;

/** True when the tool has no permission requirement or the caller holds its required code. */
export function canUseTool(tool: string, permissions: readonly string[]): boolean {
  const required = Object.prototype.hasOwnProperty.call(TOOL_PERMISSIONS, tool)
    ? TOOL_PERMISSIONS[tool as McpToolName]
    : undefined;
  return required === undefined || permissions.includes(required);
}
