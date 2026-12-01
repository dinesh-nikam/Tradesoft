-- Alert events must be unique per rule, trading session and condition. Scheduler and manual
-- evaluation can run concurrently, so dedupe is enforced by the database rather than a read-then-write.
with ranked as (
  select id,
         row_number() over (
           partition by rule_id, payload->>'sessionDate', payload->>'condition'
           order by triggered_at, id
         ) as rn
    from trd.alert_event
)
delete from trd.alert_event where id in (select id from ranked where rn > 1);

create unique index uq_alert_event_rule_session_condition
  on trd.alert_event (rule_id, (payload->>'sessionDate'), (payload->>'condition'));
