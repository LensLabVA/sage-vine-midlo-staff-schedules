# Midlothian booking: Hexona to Zapier to Boulevard

A NEW workflow and a NEW Zap. The live ones stay untouched:
- Hexona workflow "Zap Webhook: Create Contact + Timeblock"
- Zap "Sage & Vine" (347182023), the only Sage & Vine Zap that is on

## Live Zap, as read 2026-12-23
Catch Hook > Boulevard Find Client by Email > two paths:
- Client found: format date > Create Timeblock
- Not found: Create Client > format date > (remaining steps not read yet)

## Hexona workflow copy
- Trigger: only the two calendars "Complimentary Skin Diagnostic at Midlothian location" and "Complimentary Comprehensive Skin Diagnostic at Midlothian location".
- Branch on staff: Cara Frey, Taylor Cesena, Nikki Gooding, Moriah Sedlak. Anyone else: internal notification, no webhook.
- Webhook: the new Zap's own Catch Hook URL.

## Zap copy: every field to change
| Step | Change |
|---|---|
| Catch Hook | New URL, pasted only into the Midlothian workflow |
| Create Client | Location = Midlothian |
| Create Timeblock | Location = Midlothian, staff = the ids below |

| Staff | Boulevard staff id | Regular | Comprehensive |
|---|---|---|---|
| Cara Frey | 6942bd50-a828-480e-89da-d7f3ddb2164c | yes | yes |
| Taylor Cesena | f698ecd6-8378-4d78-b88b-b853dd93ba34 | yes | no |
| Nikki Gooding | 8b713e6f-f97f-4bd1-8d7a-05652830cb55 | no | yes |
| Moriah Sedlak | e6edc150-40a7-4dc2-af8a-4d669604afcf | no | yes |

## Test
Book "lens test" on each new calendar. Check the client and time block land in Boulevard under Midlothian, not Mechanicsville, then cancel it.
