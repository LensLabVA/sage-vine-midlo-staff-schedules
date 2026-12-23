import { expect, test } from "bun:test";
import { parseBoulevardCsv, resolveColumns, rowsForLocation } from "./csv.ts";
import { type Employee, planBlocks, type StoreHour } from "./plan.ts";

const MID = "loc-mid", MECH = "loc-mech";
const HEAD = "ScheduleRecord id,Location Id,Staff Id,Start On,Start At,End At";
const emp = (id: string): Employee => ({
  id, location_id: "SV00002", full_name: `${id} at Midlothian location`,
  google_calendar_id: null, boulevard_staff_id: id, active: true,
});
const hours = new Map<number, StoreHour>(
  [0, 1, 2, 3, 4, 5, 6].map((d) => [d, { day_of_week: d, open_time: "09:00", close_time: "20:00", closed: false }]),
);
const plan = (csv: string, ids: string[], cutoff?: string) =>
  planBlocks(rowsForLocation(parseBoulevardCsv(csv), MID), ids.map(emp), hours, cutoff, new Date("2026-12-01T12:00:00Z"))
    .blocks.map((b) => `${b.employee_id} ${b.event_date} ${b.start_time.slice(0, 5)}-${b.end_time.slice(0, 5)}`);

test("real Boulevard headers resolve to separate columns", () => {
  expect(resolveColumns(HEAD.split(","))).toMatchObject({ location: 1, staff_id: 2, date: 3, start: 4, end: 5, name: -1 });
});

test("Store, Total Hours and Location never steal a field", () => {
  const c = resolveColumns(["Store", "Total Hours", "Location", "Staff Name", "Date", "Start Time", "End Time"]);
  expect(c).toMatchObject({ name: 3, date: 4, start: 5, end: 6 });
});

test("only this location's shifts count, and a missing day is off", () => {
  const csv = [HEAD, "All,,,,,",
    `1,${MID},cara,12/7/2026,10:00:00 AM,8:00:00 PM`,
    `2,${MECH},cara,12/8/2026,9:00:00 AM,8:00:00 PM`,
    `3,${MID},cara,12/9/2026,12:00:00 AM,11:59:59 PM`].join("\n");
  expect(plan(csv, ["cara"])).toEqual([
    "cara 2026-12-07 09:00-10:00", "cara 2026-12-08 09:00-20:00", "cara 2026-12-09 09:00-20:00",
  ]);
});

test("split shift blocks the gap; a late cutoff does not block days after the file", () => {
  const csv = [HEAD, `1,${MID},cara,12/7/2026,9:00:00 AM,12:00:00 PM`, `2,${MID},cara,12/7/2026,2:00:00 PM,8:00:00 PM`].join("\n");
  expect(plan(csv, ["cara"], "2026-12-31")).toEqual(["cara 2026-12-07 12:00-14:00"]);
});

test("wrong or missing location stops the run", () => {
  const csv = [HEAD, `1,${MECH},cara,12/7/2026,9:00:00 AM,5:00:00 PM`].join("\n");
  expect(() => rowsForLocation(parseBoulevardCsv(csv), MID)).toThrow("no shifts");
  expect(() => rowsForLocation(parseBoulevardCsv(csv), null)).toThrow("no Boulevard location id");
  expect(() => parseBoulevardCsv("a,b\n1,2")).toThrow("Unrecognized");
});
