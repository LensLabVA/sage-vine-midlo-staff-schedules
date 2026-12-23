# Midlothian booking: Hexona to Zapier to Boulevard

A NEW workflow and a NEW Zap. The live ones stay untouched:
- Hexona workflow "Zap Webhook: Create Contact + Timeblock"
- Zap "Sage & Vine" (347182023), the only Sage & Vine Zap that is on

## Live Zap, as read 2026-12-23
Catch Hook > Boulevard Find Client by Email > two paths:
- Client found: format date > Create Timeblock
- Not found: Create Client > format date > Create Timeblock

Location ID is typed into both Create Timeblock steps. Create Client has no location field. Duration is a fixed 45.

## Built 2026-12-23
- Zap 390085990 "Sage & Vine MIDLOTHIAN: booking to Boulevard time block", on. Own hook, Midlothian location in steps 6 and 10, duration from the webhook.
- Six Hexona workflows named "Midlothian: ...": two Boulevard webhooks (45 and 60 min), reminders, cancellation, move opportunity, tag. Draft until the calendars leave the shared calendar group.
- Triggers use the two Midlothian calendar ids. The live reminder workflow fires on the shared group and texts the Mechanicsville address, so both calendars must leave that group before they are turned on.
- Any other staff name: internal notification, no webhook.

| Staff | Boulevard staff id | Regular | Comprehensive |
|---|---|---|---|
| Cara Frey | 6942bd50-a828-480e-89da-d7f3ddb2164c | yes | yes |
| Taylor Cesena | f698ecd6-8378-4d78-b88b-b853dd93ba34 | yes | no |
| Nikki Gooding | 8b713e6f-f97f-4bd1-8d7a-05652830cb55 | no | yes |
| Moriah Sedlak | e6edc150-40a7-4dc2-af8a-4d669604afcf | no | yes |

## Test
Book "lens test" on each new calendar. Check the client and time block land in Boulevard under Midlothian, not Mechanicsville, then cancel it.
