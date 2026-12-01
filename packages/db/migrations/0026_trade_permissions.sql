-- TradeSoft: permissions for the trader-facing analytics surfaces.
-- Read grants cover viewing audit, portfolio risk, alert events and insider activity.
-- Write grants cover CSV import, audit recomputation, MFE enrichment and alert/journal authoring.

insert into iam.permission (code, description) values
  ('trade:read', 'Trade import results, edge audit, portfolio risk and P&L calendar'),
  ('trade:write', 'Import trades, run audits and enrich excursions'),
  ('journal:read', 'Trading journal entries'),
  ('journal:write', 'Create and update trading journal entries'),
  ('alert:read', 'Alert rules and alert events'),
  ('alert:write', 'Create and delete alert rules'),
  ('insider:read', 'Insider transaction activity'),
  ('insider:write', 'Record insider transactions'),
  ('analyst:read', 'Aggregated analyst context for MCP and AI tooling')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ANALYST', 'trade:read'),
    ('ANALYST', 'trade:write'),
    ('ANALYST', 'journal:read'),
    ('ANALYST', 'journal:write'),
    ('ANALYST', 'alert:read'),
    ('ANALYST', 'alert:write'),
    ('ANALYST', 'insider:read'),
    ('ANALYST', 'insider:write'),
    ('ANALYST', 'analyst:read'),
    ('ADMIN', 'trade:read'),
    ('ADMIN', 'trade:write'),
    ('ADMIN', 'journal:read'),
    ('ADMIN', 'journal:write'),
    ('ADMIN', 'alert:read'),
    ('ADMIN', 'alert:write'),
    ('ADMIN', 'insider:read'),
    ('ADMIN', 'insider:write'),
    ('ADMIN', 'analyst:read'),
    ('VIEWER', 'trade:read'),
    ('VIEWER', 'journal:read'),
    ('VIEWER', 'alert:read'),
    ('VIEWER', 'insider:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;
