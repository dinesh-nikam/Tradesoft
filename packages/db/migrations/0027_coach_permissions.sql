-- TradeSoft: permissions for coach cohorts and aggregate performance reporting.
-- Reads expose cohort lists and reports; writes create cohorts and admit members.

insert into iam.permission (code, description) values
  ('coach:read', 'Coach cohorts and aggregate member performance reports'),
  ('coach:write', 'Create coach cohorts and add cohort members')
on conflict (code) do nothing;

insert into iam.role_permission (role_id, permission_id)
select r.id, p.id
  from (values
    ('ANALYST', 'coach:read'),
    ('ANALYST', 'coach:write'),
    ('ADMIN', 'coach:read'),
    ('ADMIN', 'coach:write'),
    ('VIEWER', 'coach:read')
  ) as grants(role_code, permission_code)
  join iam.role r on r.code = grants.role_code
  join iam.permission p on p.code = grants.permission_code
on conflict do nothing;
