-- 0003_locations_and_taylor.sql
-- (a) Boulevard's schedule export identifies a location by UUID, not by the
--     external id (SV00002). One export holds both branches, so process-schedule
--     needs this mapping to keep only one branch's rows.
create table if not exists locations (
  location_id text primary key,
  boulevard_location_uuid text not null unique,
  name text not null
);
alter table locations enable row level security;

-- CONFIRM BEFORE DEPLOY: this UUID is inferred. In the Nov 29, 2026 export, Taylor
-- Cesena (Midlothian only) has all 281 of her rows under it and none under the other.
insert into locations (location_id, boulevard_location_uuid, name)
values ('SV00002', '22f7a3ba-a349-445e-b953-2796c3ac0931', 'Midlothian')
on conflict (location_id) do nothing;

-- (b) Taylor is Taylor Cesena (Daniel, 2026-11-23).
update employees
set full_name = 'Taylor Cesena at Midlothian location',
    boulevard_staff_id = 'f698ecd6-8378-4d78-b88b-b853dd93ba34'
where location_id = 'SV00002' and full_name = 'Taylor at Midlothian location';

-- (c) Midlothian staff calendars: each .midlo Gmail's own primary calendar.
update employees set google_calendar_id = 'cara.midlo.sagevine@gmail.com'
  where location_id = 'SV00002' and google_calendar_id = 'PLACEHOLDER_CARA_CALENDAR_ID';
update employees set google_calendar_id = 'taylor.midlo.sagevine@gmail.com'
  where location_id = 'SV00002' and google_calendar_id = 'PLACEHOLDER_TAYLOR_CALENDAR_ID';
update employees set google_calendar_id = 'nikki.midlo.sagevine@gmail.com'
  where location_id = 'SV00002' and google_calendar_id = 'PLACEHOLDER_NIKKI_CALENDAR_ID';
update employees set google_calendar_id = 'moriah.midlo.sagevine@gmail.com'
  where location_id = 'SV00002' and google_calendar_id = 'PLACEHOLDER_MORIAH_CALENDAR_ID';

-- (d) Lock every table: only the edge functions (service role) can read or write.
alter table employees      enable row level security;
alter table store_hours    enable row level security;
alter table upload_batches enable row level security;
alter table ooo_events     enable row level security;
