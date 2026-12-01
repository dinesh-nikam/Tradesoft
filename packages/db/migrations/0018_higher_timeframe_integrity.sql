-- Migration 0018: Support multi-session higher-timeframe bars (1W, 1M, 3M, 1Y) in check_bar_session trigger
-- Per 04 §2.5, for multi-session timeframes (1W/1M/3M/1Y), bucket_start is the session_open_at
-- of the first session in that set, and session_date is the session_date of the last session in that set.
-- Therefore, bucket_start does not lie within the single session window of the last session.
create or replace function md.check_bar_session() returns trigger
language plpgsql as $$
declare
  v_timezone text;
  v_trading  boolean;
  v_open     timestamptz;
  v_close    timestamptz;
begin
  select e.timezone, c.is_trading_day, c.session_open_at, c.session_close_at
    into v_timezone, v_trading, v_open, v_close
    from ref.instrument i
    join ref.exchange e on e.id = i.exchange_id
    left join ref.trading_calendar c
      on c.exchange_id = i.exchange_id and c.calendar_date = new.session_date
   where i.id = new.instrument_id;

  if v_trading is not true then
    raise exception 'market_bar (%, %, %): % is not a trading day of its exchange',
      new.instrument_id, new.timeframe, new.bucket_start, new.session_date
      using errcode = 'check_violation';
  end if;

  -- Higher timeframes (1W, 1M, 3M, 1Y) span multiple sessions (04 §2.5)
  if new.timeframe::text in ('1W', '1M', '3M', '1Y') then
    if new.bucket_start > v_close then
      raise exception 'market_bar (%, %, %): bucket_start is after session close %',
        new.instrument_id, new.timeframe, new.bucket_start, v_close
        using errcode = 'check_violation';
    end if;
    return null;
  end if;

  -- Single-session timeframes (intraday and 1D): BR-011, BR-012
  if new.bucket_start < v_open or new.bucket_start >= v_close then
    raise exception 'market_bar (%, %, %): bucket_start is outside the session [%, %)',
      new.instrument_id, new.timeframe, new.bucket_start, v_open, v_close
      using errcode = 'check_violation';
  end if;
  if (new.bucket_start at time zone v_timezone)::date <> new.session_date then
    raise exception 'market_bar (%, %, %): session_date % is not the exchange-local date of bucket_start',
      new.instrument_id, new.timeframe, new.bucket_start, new.session_date
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
