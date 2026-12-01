import { describe, expect, it } from 'vitest';
import { canUseTool, TOOL_PERMISSIONS } from '../src/permissions.ts';

describe('TOOL_PERMISSIONS', () => {
  it('maps every MCP tool to its required permission', () => {
    expect(TOOL_PERMISSIONS).toEqual({
      get_analyst_context: 'analyst:read',
      get_data_quality: 'analyst:read',
      list_journal: 'journal:read',
      list_alerts: 'alert:read',
      list_alert_events: 'alert:read',
      list_insider: 'insider:read',
    });
  });
});

describe('canUseTool', () => {
  it.each(Object.entries(TOOL_PERMISSIONS))(
    'allows %s when its exact permission %s is granted',
    (tool, permission) => {
      expect(canUseTool(tool, [permission])).toBe(true);
    },
  );

  it.each(Object.entries(TOOL_PERMISSIONS))('denies %s when no permissions are granted', (tool) => {
    expect(canUseTool(tool, [])).toBe(false);
  });

  it.each(Object.entries(TOOL_PERMISSIONS))(
    'denies %s when only an unrelated permission is granted',
    (tool) => {
      expect(canUseTool(tool, ['unrelated:read'])).toBe(false);
    },
  );

  it('allows tools without a mapping so the dispatcher keeps its unknown-tool error', () => {
    expect(canUseTool('not_a_tool', ['analyst:read'])).toBe(true);
    expect(canUseTool('not_a_tool', [])).toBe(true);
  });
});
