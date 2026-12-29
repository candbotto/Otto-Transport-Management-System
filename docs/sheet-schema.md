# OTMS V2 – Google Sheets schema

Source of truth for code: [`backend/src/config/sheets.map.js`](../backend/src/config/sheets.map.js).
Check a spreadsheet against it (reads row 1 only, writes nothing): `cd backend && npm run check:sheets`.

## Rules

- **Row 1 is the header.** The API maps fields by header **name**, so column order can change but names must match exactly.
- **Never rename headers** without updating `sheets.map.js`.
- **IDs are permanent**, format `PREFIX-number` (e.g. `VEH-0088`). Never use row numbers. New IDs come from the `Counters` tab.
- **No row is ever deleted by the API.** Deleting sets `Is_Deleted = TRUE`.
- **Money** is stored as plain numbers (no ₹ symbol). **Timestamps** are IST, ISO-8601 (`2026-12-21T21:05:09+05:30`).
- **Business dates** written by the API are stored as text `YYYY-MM-DD` so they never change with the sheet's locale. Older rows in `21-Dec-2026`, `21/12/2026` or real date cells are still read correctly.
- **No passwords, PINs, CVVs or keys** in this workbook. Login data will live in a separate, locked spreadsheet (Phase 2).
- Text starting with `= + - @` is stored as plain text (formula-injection protection).

## System columns

Every master and transaction tab needs these six columns **appended at the right-hand end** of row 1 before the API can write to it. Reads work without them.

| Column | Meaning |
|---|---|
| `Created_At` | IST timestamp when the API created the row |
| `Created_By` | `User_ID` who created it |
| `Updated_At` | IST timestamp of the last change |
| `Updated_By` | `User_ID` of the last change |
| `Is_Deleted` | `TRUE` = soft-deleted (hidden by the API) |
| `Version` | Starts at 1, +1 on every change. Used to stop two people overwriting each other |

Rows that existed before V2 have these blank; the backfill (planned separately) will fill them.

## Tabs

| Tab | Kind | ID column | ID format |
|---|---|---|---|
| Vehicle_Master | master | Vehicle_ID | `VEH-0000` |
| Driver_Master | master | Driver_ID | `DRV-0000` |
| Route_Master | master | Route_ID | `RTE-0000` |
| Vendor_Master | master | Vendor_ID | `VEN-0000` |
| Fuel_Card_Master | master | Card_ID | `FCD-0000` |
| User_Master | master | User_ID | `USR-0000` |
| OT_Slab_Master | master | Slab_ID | `OT-000` |
| Trip_Transactions | transaction | Trip_ID | `TRP-000000` |
| Fuel_Transactions | transaction | Fuel_ID | `FUL-000000` |
| Maintenance_Transactions | transaction | Maintenance_ID | `MNT-000000` |
| FASTag_Transactions | transaction | FASTag_Transaction_ID | `FTG-000000` |
| Food_Allowance | transaction | Food_ID | `FOD-000000` |
| Cleaning_Transactions | transaction | Cleaning_ID | `CLN-000000` |
| OT_Transactions | transaction | OT_ID | `OTX-000000` |
| Cleaning_Monthly_Summary | report (read-only) | – | – |
| Counters | system (**new**) | Counter_Key | – |
| Audit_Log | system (**new**) | Audit_ID | UUID |
| Approvals | system (**new**) | Approval_ID | `APR-000000` |

Column lists for each existing tab are exactly the current row 1 of the live spreadsheet (verified 21 Dec 2026).

### New system tabs – row 1

| Tab | Row 1 (exact order) |
|---|---|
| Counters | `Counter_Key, Prefix, Next_Number, Pad_Length, Updated_At` |
| Audit_Log | `Audit_ID, Timestamp, User_ID, Action, Entity, Record_ID, Before_JSON, After_JSON, Request_ID` |
| Approvals | `Approval_ID, Entity, Record_ID, Requested_By, Requested_At, Status, Decided_By, Decided_At, Comment` |

`Counters` rows are created automatically. A missing counter starts after the highest existing ID in its tab.

### Separate "OTMS Auth" spreadsheet

Password hashes and sessions are **not** stored in this workbook. They live in a second spreadsheet shared only with the service account: tabs `Credentials` and `Sessions`. Exact headers and setup: [`auth-setup.md`](auth-setup.md).

## Known data issues (from the 21 Dec 2026 review, no data copied)

| Issue | Plan |
|---|---|
| 26,471 trips have no `Trip_ID` / `Vehicle_ID` / `Driver_ID` / `Route_ID` | One-off backfill script, test copy first, mapping sheet for unmatched names |
| Trip driver names: 291 distinct values don't match `Driver_Master` | Manual mapping by the transport team |
| Trip route names: 1,512 distinct values don't match `Route_Master` | Manual mapping / route clean-up |
| 3 trips with negative `Total_KM` | Review by the transport team |
| `Trip_Transactions` grid has ~280,000 empty rows (~7.8M of 10M cells used) | Delete empty rows below the data |
| `Cleaning_Transactions` / `Cleaning_Monthly_Summary` pre-filled formula rows | Backend calculates these; formula rows to be removed after approval |
| `OT_Slab_Master`: `To_Hours`, `Effective_To` empty | Not needed: rules are per trip / load / meal; an empty Effective_To means still in force |
| START_HERE mentions GitHub Pages | Hosting is now Render (static site + web service) |

## Trips (Phase 4)

`Trip_Transactions` holds one row per trip. Rules applied by the backend:

- **No duplicate trips.** A vehicle's odometer only moves forward, so a trip is refused when its
  Start KM → Closing KM overlaps another active trip of the same vehicle. Same date and same KM is
  reported as "already entered"; any other overlap as "KM overlap". Trips that follow on
  (morning closes at 1,250, evening starts at 1,250) are fine. The check runs inside the tab lock
  on freshly read rows, so two people cannot save the same trip at the same moment.
- Closing KM must be more than Start KM, and one trip may not exceed 3,000 KM.
- A trip whose date disagrees with the odometer order (lower KM on a later date, or higher KM on an
  earlier date) needs a confirmation before it is saved.
- Vehicle is picked from the vehicle master. Driver and route are picked from their masters, or typed
  when not there; names are copied into the trip so the sheet stays readable on its own.
- `Total_KM`, `Entered_By_User_ID` and `Entry_Timestamp` are filled by the server.

### Importing old trips

1. Copy the old trips into a tab named `IMPORT_Trip_Transactions` (same columns as the old sheet).
2. Make sure a tab named `Trip_Import_Review` exists (it can be empty).
3. In OTMS, Trips → **Import old trips** (Super Admin only) → **Preview**, then **Import**.

Exact duplicates are skipped. Rows with overlapping, missing or impossible KM are not imported;
they are listed in `Trip_Import_Review` with the trip they clash with. Correct them in the IMPORT
tab and run the import again – trips already in OTMS are never added twice. Earlier rows in the
IMPORT tab win over later ones, and Trip IDs are given in date order. One `IMPORT` entry is written
to the audit log per run.

## FASTag (Phase 4)

Imported from the bank's FASTag account statements (FASTag → **Import statements**, any number of monthly files at once).
Every statement row is kept and mapped to the `FASTag_Transactions` columns:

| Statement | FASTag_Transactions |
|---|---|
| Transaction Date Time | Transaction_Date (`YYYY-MM-DDTHH:MM:SS`) |
| Licence Plate No | Vehicle_No_Snapshot; Vehicle_ID when the vehicle is in the vehicle master |
| Tag Account No. | FASTag_Card_ID |
| "Plaza Name:X- Lane ID:Y" | Plaza_Name = X, Lane_ID = Y |
| Amount(DR) − Amount(CR) | Toll_Amount (spent positive, received negative) |
| Unique Transaction ID | Transaction_Reference (rows without one get `NOREF-…` from their contents) |
| Activity / description | Transaction_Status: Toll, Toll correction, Tag fee, Recharge, Balance transfer |
| Processed time, plaza code, group, other text | Remarks |

A row whose Transaction_Reference is already in the sheet is never imported again. Reports count
**Toll + Toll correction + Tag fee** as expense, for **vehicles in the vehicle master only** by default;
recharges and transfers between tags are not expenses.

## Food allowance (Phase 4)

Entered on the Food allowance screen, or imported once from the old food expenses workbook
(Super Admin). Old columns: Date → Allowance_Date, Driver Name → Driver_Name, Route → Purpose_Of_Work,
Amt → Allowance_Amount, "Emp No & Vehicle No" → Vehicle_ID/Vehicle_No when it is a vehicle number,
Driver_ID when it is a driver's employee number (always noted in Remarks). When no vehicle is given, the
vehicle the same driver drove that day (from Trips) is used if exactly one fits, noted as
"Vehicle from trip TRP-…". No duplicates: the same driver, date, purpose and amount cannot be entered twice.
Vehicle-wise reports count vehicles in the vehicle master only; entries without a vehicle are shown as one
"not linked" line.

### Trip insights (added columns)

`Trip_Transactions` has five more columns, filled by the server on every save (old trips get them worked out on screen). They sit next to the data they come from: `Employees_Travelled, Seating_Capacity, Load_Status, Start_Time, End_Time, Shift, Factory_Reach_Time, Arrival_Status`.

| Column | Rule |
|---|---|
| Shift | Chosen on the trip form. When blank (old trips): route name ending at **OTTO FACTORY** ("ANAGAPUTHUR TO OTTO FACTORY") → Morning; starting at OTTO FACTORY → Evening; neither → no shift. Corrected 23 Dec 2026 (the 22 Dec rule was the wrong way round); the name is read before From/To. The trip form offers Morning: routes ending at the factory, Evening: routes starting there; routes that do neither appear in both |
| Factory_Reach_Time | 24-hour `HH:MM`, typed on the form (Start/End time are no longer entered; for old trips: Morning = End time, Evening = Start time) |
| Arrival_Status | Morning: **On time** if reached by 09:10, else **Late**. Evening: **On time** if by 17:50, else **Late** |
| Seating_Capacity | Seats of the vehicle from the vehicle master (`55+1` → 55) |
| Load_Status | **Overloaded** if passengers (Employees_Travelled) are more than the seats, else **Within capacity** |

`Total_KM` is the distance travelled: Closing KM − Start KM.

## Fuel (Phase 4)

Old fills come from the "Fuel Fill Details" workbook: its DATA SHEET tab is copied into the OTMS spreadsheet as
`IMPORT_Fuel_Transactions` and imported with Fuel → **Import old fuel fills** (Super Admin). Only rows that check out
are imported – a real dd/mm/yyyy date (not future, same month as Month-Year), a vehicle number, rate and litres above 0
(at most 500 L), and AMOUNT = RATE × litres within ₹2 / 1% (a blank AMOUNT is worked out and noted). Repeats (same
vehicle, date, bill no, litres, amount) are skipped. Everything else is listed in `Fuel_Import_Review` with the reason.

| Fuel sheet | Fuel_Transactions |
|---|---|
| BUNK NAME | Bunk_Vendor_Name (+ Vendor_ID when it matches the vendor master, e.g. SARATH → SARATH FUELS) |
| VEHICLE NO | Vehicle_No (+ Vehicle_ID, Vehicle_Type from the vehicle master) |
| DATE / BILL NO / KM | Transaction_Date / Invoice_Receipt_No / Odometer_KM (numbers only) |
| OTHERS | Product_Type: ADBLUE, PETROL, LPG, OIL, COOLANT, DISTILLED WATER; otherwise DIESEL. Other text goes to Remarks |
| RATE / DIESEL - Ltrs / AMOUNT | Rate_Per_Unit / Quantity / Total_Amount |
| Discount TRUE | "Discount" in Remarks |

Driver and fuel card are left empty (to be added later). MODEL and CARD NO are lookups in the old workbook and do not
copy; vehicle type comes from the vehicle master instead.

## Maintenance (Phase 4)

Old bills come from the "Maintenance Details" tab of the Vehicle Data Sheet, copied into the OTMS spreadsheet as
`IMPORT_Maintenance_Transactions` and imported with Maintenance → **Import old maintenance** (Super Admin). Every row
with a usable date is imported; exact repeats and unreadable rows are listed in `Maintenance_Import_Review`.

| Maintenance Details | Maintenance_Transactions |
|---|---|
| Date | Maintenance_Date (dd/mm/yyyy or dd-mm-yyyy; a year typo such as 0202 falls back to the Bill Date, noted) |
| Bill Date / Bill No | Bill_Date / Bill_No (NILL, NIL, NA, - → empty) |
| Vendor Name | Vendor_ID + Vendor_Name from the vendor master when matched (known spellings and close spellings, see `vendorMatch.js`; "Vendor written as …" noted). Names listing several shops, or people, are kept as written |
| Vehicle No | Vehicle_ID + Vehicle_No from the vehicle master, or as written |
| Particulars / Description | Work_Description |
| Spares Cost / Labour Cost / Total Amount / Own Labour Cost | Spare_Amount / Labour_Amount / Total_Amount / Other_Amount |
| Remarks | Remarks |

Driver, odometer, work category and attachment are left empty.

### Food allowance – Transport MIS "Food Exp" sheet

The "Food Exp" tab of Transport MIS is copied as `IMPORT_Food_Allowance` and imported by the server. `Food_Allowance`
now has an **Employee_No** column (after Driver_Name). Date (dd/mm/yyyy, dd-mm-yyyy or dd-mm-yy) → Allowance_Date;
"Emp No & Vehicle No" → Employee_No when it is a number, else Vehicle_ID/Vehicle_No; Driver Name → Driver_Name
(as written, upper case); Route → Purpose_Of_Work; Amt → Allowance_Amount. With no vehicle written, the vehicle the
driver drove that day (Trips) is used when only one fits. Exact repeats and unreadable rows go to `Food_Import_Review`.
The Food allowance screen shows vehicle-wise, driver-wise (names compared without spaces, dots or case) and monthly totals.

## Cleaning (Phase 5)

`Cleaning_Transactions` – one check per driver per day:
Cleaning_ID · Cleaning_Date · Vehicle_ID · Vehicle_No · Driver_ID · Driver_Name · Route_ID · Route_Name ·
Cleaning_Status · Alcohol_Check · Uniform_Check (each `OK` / `Not OK`) · Eligible (`Yes` only when all three are OK) ·
Entered_By_User_ID · Remarks + system columns.

`Cleaning_Working_Days` – keyed by Month (`2026-11`): Working_Days · Fixed_Amount (default 2500) · Notes + system columns.

`Cleaning_Monthly_Summary` – written by "Save to sheet" (a month's old rows are replaced):
Month · Driver_ID · Employee_ID · Driver_Name · Days_Checked · Cleaning_OK_Days · Alcohol_OK_Days · Uniform_OK_Days ·
Eligible_Days · Working_Days · Monthly_Fixed_Amount · Daily_Rate · Payable_Amount · Generated_At.

Rule: Daily rate = Fixed_Amount ÷ Working_Days; Payable = Daily rate × Eligible days (capped at the working days),
rounded to the rupee. No amount is worked out until the month's working days are entered.

Live sheet migration (needs approval): the live `Cleaning_Transactions` and `Cleaning_Monthly_Summary` still have the
old Phase 1 headers, and `Cleaning_Working_Days` does not exist there yet.

## Add entry (22 Dec 2026)

Fuel, Maintenance and FASTag have Add entry / Edit (POST and PATCH on their APIs); the old-file import buttons were
removed from every screen (the import endpoints stay for admin use). Rules:
- Fuel: amount = rate × litres (worked out when blank; a typed amount must match within ₹2 / 1%); ≤ 500 L; repeat = same vehicle, date, bill no, litres, amount.
- Maintenance: Maintenance_Date = entry date, Bill_Date ≤ entry date; Total = spares + labour + other (> 0).
- FASTag: amount typed positive; Toll correction and Recharge stored negative; Plaza needed for a Toll; reference `MANUAL-…` when none is given.

## Menu, roles and Reports (22 Dec 2026)

Menu: Dashboard · Daily entry (Trips, Cleaning checks, Overtime) · Expenses (Fuel, Maintenance, FASTag, Food) · Masters ·
Approvals · Reports · Admin (Users, Audit log). Old links (#/trips, #/fuel …) open the same screen in its group.

**Costs are for Super Admin and Admin only.** New role `ADMIN` (all transport data, cost reports, approvals; can see
users but not change them). `reports:read` was removed from Manager, Supervisor, Operator and Viewer. The server strips
cost totals (by vehicle / driver / month / bunk / vendor) from the entry APIs for everyone else, and the cleaning
amount endpoints (months, working days, summary, save) need `reports:read`.

Reports (`/api/v1/reports`): vehicle cost summary – fuel + maintenance + FASTag + food, KM from trips, cost per KM,
cost per employee carried, KM per litre, and control flags (low mileage < 70% of the type average, tolls on days
without a trip, fills above the tank size); plus each module's cost tables and the cleaning amount.

Dashboard (`/api/v1/dashboard`, everyone): trips entered today, vehicles without a trip, on-time %, overloads,
alcohol-check failures, document and licence expiry alerts (30 days). No costs.

### Vehicle_Master – new columns (added after the system columns in the test sheet)
Tank_Capacity · Insurance_Expiry · FC_Expiry · Permit_Expiry · PUC_Expiry · Road_Tax_Expiry. **Live sheet migration needed.**
Filled 22 Dec 2026 for 80 vehicles from the "Otto Reminder Sheet" › Vehicles tab (FC / INS / PERMIT / PCC / TAX DUE DATE;
Updated_By = DOC-IMPORT). "22-Jun-2099" there means not applicable and is kept as written (never alerts).
TN21BZ3098 is in the reminder sheet but not in the vehicle master. Tank size will be entered later.

### Faster entry
Daily trip sheet (`GET /trips/day-plan`, `POST /trips/day`): usual driver and route per vehicle and shift (last 30
days), next Start KM; lines that fail are reported, the rest saved. Hints: `/fuel/hints` (usual bunk, driver, last
odometer, latest rate for bunk + product), `/maintenance/hints` (last vendor, odometer), `/food/hints` (vehicle and
route from that day's trip, emp no, last amount). Odometer is now required on new fuel fills.

### Cleanup on the test sheet (22 Dec 2026)
Route_Master RTE-0073 … RTE-0108 set to **Inactive** (exact name copies of RTE-0037 … RTE-0072 with From/To swapped;
Updated_By = CLEANUP, Version 2). Undo by setting Status back to Active.
Food entries linked to the Driver master by employee no, then exact name (startup step `food-drivers`).

### Food – employee number
A driver picked from the Driver master always carries the master's Employee_ID into Employee_No (the form fills
and locks it); typed only for "Other" drivers. The `food-drivers` step also fills Employee_No on entries already linked.
Driver_Master licence expiry updated for 8 inactive drivers from the reminder sheet's DL Renewal tab (Updated_By = DL-IMPORT).

### Expiry dates synced from the Otto Reminder Sheet
`REMINDER_SHEET_ID` (Render) = the transport team's "Otto Reminder Sheet". Every morning after 6 AM IST (checked every
30 minutes while the server is awake) and on "Sync now" (Dashboard, users who may edit vehicles), OTMS reads its
Vehicles tab (FC / INS / PERMIT / PCC / TAX DUE DATE) and DL Renewal tab (EMP CODE, LIC NO, LIC DUE DATE) and writes
only the dates that differ into Vehicle_Master / Driver_Master (Updated_By = DOC-SYNC, audit entry). The reminder
sheet is the master copy for these dates; blank or unreadable cells never clear a date. Read-only: the sheet must be
shared as Viewer with the service account otto-worker@otto-transport.iam.gserviceaccount.com.

## Overtime, Approvals, Audit log (Phases 5–7, 23 Dec 2026)

### Overtime (Daily entry › Overtime)
Rules come from `OT_Slab_Master`, read from their own wording (no slab is hard-coded): rate from `OT_Rate`;
"Up to / Above N KM" in the category = KM band; `From_Hours` = earliest start time (times before 06:00 count as the
same night); "Beyond N" = only loads above N are paid; Rate_Type "One Day Salary" = the day salary typed on the entry;
"Maximum Cap" = the daily cap; Remarks "Max OT cap" = the rule counts towards the cap; "No OT if vehicle reaches
factory before 8.30 PM" = a back-at-factory time of 20:30 or later is required. The server works out
`Applied_Rate` and `Calculated_OT_Amount`; nobody types an amount. Duplicate = same driver, vehicle, rule, date and
start time.

`OT_Transactions` gained these columns after the system columns (test sheet updated 23 Dec 2026; add the same to
the live sheet): `Quantity, Trip_KM, Start_Time, Back_Time, Day_Salary, Approval_Status, Approved_By, Approved_At,
Approval_Comment`. `Duty_Start/End_DateTime` and the `*_Hours` columns are not used (OT is per trip / load / meal).
Clock times are stored as text ("21:30"). On screen and in the CSV: OT No, OT Date, Emp Id (from the Driver master), Driver Name, Vehicle No, From Place, To Place, Purpose, In Time (Start_Time), Out Time (Back_Time), OT Rule, Amount.

Owner's decisions (23 Dec 2026): the day salary is typed on the OT entry (no salary in the Driver master); the cap
is per driver per day: all capped rules together ≤ max(cap in OT-014, highest day salary typed that day); outstation
night OT, tea and food are outside the cap; every OT entry needs approval.

### Approvals
New and edited OT is **Pending**. Approvers (Super Admin, Admin, Manager, Supervisor) approve or reject (reason
required) on the Approvals screen; approved entries are locked; Reopen sends one back to Pending. Nobody approves
their own entry except a Super Admin. The decision is on the OT row (Approval_* columns) and every decision is appended
to the `Approvals` tab (system columns added to its row 1 on the test sheet; add them on the live sheet too). The menu
shows how many entries wait.

### Reports › Overtime (Super Admin / Admin)
Approved OT per driver for the period: before cap, cut by the cap, payable, pending and rejected; totals by rule;
the driver-days cut by the cap. CSV and print.

### Admin › Audit log (Super Admin, Admin, Manager)
Read-only view of `Audit_Log`: filters by date, module, user and action; changed fields shown as before → after;
Details shows the full record before and after.

## Fuel cards (23 Dec 2026)
Owner's rules: fuel cards are **pool cards for GV outstation trips**. Any active card can be used by any GV;
buses and every other vehicle type fill without a card (the server refuses a card on a non-GV fill, and the
form shows the card field only for GVs). The vehicle number in `Fuel_Card_Master` is just what is printed on the
card (10 of the 15 cards carry bus numbers) and is not checked. The outstation trip is not checked either.
Reports › Fuel lists card fills per card with the GVs that used it.

The 15 cards typed into `Fuel_Card_Master` on 23 Dec 2026 were completed so OTMS can read them: Card_ID
FCD-0001…0015, Vehicle_ID matched from the vehicle number, system columns (Created/Updated by CARD-SETUP,
Is_Deleted FALSE, Version 1). New cards should be added from Masters › Fuel cards, which fills these itself.
Fuel entry (23 Dec 2026): a "Card number" box sits next to the date (type to search the card number); it is greyed
out once a bus or other non-GV vehicle is picked. The fuel list and CSV show "Card No" right after the date.

## FASTag monthly statement import (23 Dec 2026)
Expenses › FASTag › **Import statement** (anyone with fastag:create): upload the bank's monthly FASTag statement
(.xls as downloaded – an HTML table –, .xlsx or .csv; several months at once). Preview first; nothing is saved
until Import. Skipped: rows already imported (same Unique Transaction ID) and rows already typed in daily (same
vehicle, date, type and amount; each daily entry matches one statement row) – the daily matches are listed in the
preview. Old binary .xls (Excel 97) must be saved as .xlsx first. Data Entry sees counts only, no expense total.

## Delete, report downloads and Refresh (23 Dec 2026)
- **Delete**: Super Admin (all), Admin and Transport Manager only. Data Entry Operator, Supervisor and Viewer
  never see Delete on any screen, and the server refuses it. Data Entry can view, add, edit and download (CSV).
- **Reports**: every report tab has **PDF** (a clean page with the company header, report name, period, every table
  and "printed by"; the browser saves it with "Save as PDF") and **Download (Excel / CSV)** (every table and summary
  box on the tab in one file; amounts as plain numbers). The per-table "Export CSV" buttons stay.
- **Refresh** (top bar, every screen): `POST /api/v1/refresh` drops the server's 30-second copy of the sheet tabs
  (at most once every 15 seconds) and the screen reloads – use it after typing into the Google Sheet directly.

## Form changes (23 Dec 2026, evening)
- **Maintenance › Add entry**: no "Vendor name (if not in the list)" box. Typing a name that is not in the vendor list
  offers "+ Add … as a new vendor"; `POST /api/v1/maintenance/vendors` (maintenance:create) adds it to `Vendor_Master`
  in capitals, category Maintenance, Active (a name already there – ignoring case, spaces and dots – is picked instead).
  Under Odometer KM: the vehicle's highest KM so far from trips (closing KM) or fuel fills (odometer), with date.
  "Total bill amount" and the rules note are bold.
- **Fuel › Add entry**: the amount box fills itself with litres × rate and stays editable (the server accepts an amount
  within ₹2 or 1% of litres × rate).
- **Cleaning checks**: the three checks are tick boxes on one line (ticked = OK, not ticked = Not OK); the daily sheet
  has tick boxes and a "tick all" box per column. "+ Add a vehicle not in trips" no longer offers vehicles already on
  the sheet, and an added line's driver list leaves out drivers already on the sheet.
- **Overtime**: From / To place replaced by **Start KM / End KM** (new columns `Start_KM`, `End_KM` after
  Approval_Comment; test sheet updated – add them on the live sheet). Distance = End − Start (server side too).
  The OT rule is picked automatically from the vehicle type (Bus → bus rules; Gv / Car / Auto → Auto / Car / GV rules;
  Tractor → tractor rule), the in time (the latest rule start time already passed; times before 06:00 count as the
  same night) and the distance (KM bands); a rule the user picks themselves is kept. Screen and CSV show Start KM /
  End KM in place of From / To place.
- **Fuel › Add entry** (23 Dec 2026, late): no "Bunk name (if not in the list)" box. Typing a bunk that is not in the
  list offers "+ Add … as a new bunk"; `POST /api/v1/fuel/vendors` (fuel:create) adds it to `Vendor_Master` in
  capitals, category **Fuel**, Active. A name already there as a Fuel vendor is picked; a name already there with
  another category is refused with a message to change its category in Masters › Vendors. The Bunk and the
  maintenance Vendor boxes are always typeable. Both use the shared `expense.vendors.js` helper.
- **Food allowance › Add entry** (23 Dec 2026): Allowance type is four buttons – **Food · Petrol · Sunday Halt · Others** (new
  entries start on Food). Others shows an optional box for what it was; blank is saved as "Others". Older typed types
  open as Others with their text. Stored in `Allocation_Type` as before.
- **Menu**: the module you are in is shown with an orange fill, bold dark text and a darker bar on the left.
- **Copy last entry** button removed from Fuel, Maintenance, FASTag, Food allowance and Overtime (23 Dec 2026).
- **Short dropdowns as buttons** (23 Dec 2026): any dropdown with 3 choices or fewer is shown as a row of buttons on every screen and form (core/segselect.js). The hidden <select> keeps the value and events; a list that grows past 3 turns back into a dropdown. Not applied inside tables, to type-to-search boxes, or to a select marked data-no-seg (e.g. the cleaning sheet "+ Add a vehicle not in trips").

## Layout on every screen size (23 Dec 2026)
- **Menu in the top bar**: logo · Dashboard · Daily entry · Expenses · Masters · Approvals · Reports · Admin ·
  Refresh · your name (opens Change password / Sign out). The page uses the full width. Under 1,240 px the menu shows
  names only; under 1,100 px (tablets, phones) it moves behind ☰ and slides in from the left (closes on a pick, a tap
  outside or Esc).
- **Phones / tablets**: nothing scrolls sideways; module tabs are one swipeable row; filters stack (search full width);
  list buttons share a row; tables scroll inside their box; forms open full-screen in one column with Save / Cancel
  fixed at the bottom; text boxes use 16 px so phones do not zoom in.
- Security review findings (S1–S10) were reported to the owner on 23 Dec 2026; none applied yet (owner to decide).

## View (24 Dec 2026)
Every row in Trips, Cleaning checks, Overtime, Fuel, Maintenance, FASTag and Food allowance has a **View** button
(all roles, including read-only Viewers): every detail of the entry, read-only, plus "Entered by … · date/time",
"Last changed by … · date/time" and how many times it was saved. Super Admin / Admin / Manager also get
"Show change history" (field-by-field changes from Audit_Log). Names come from `GET /api/v1/users/names`
(any signed-in user; display names only – no usernames, roles or status).

## Speed (24 Dec 2026)
- **Saves, edits and deletes no longer read the whole tab.** The kept copy finds the row; that one row is re-read
  fresh for the version check and the "before" values (if the row moved, the whole tab is re-read once). After the
  write the copy is updated in place, so the list that reloads next needs no read. New rows are appended by the
  Sheets API (which finds the real end of the table) with IDs from Counters, so the copy is safe for inserts too.
- **Kept copy lasts 3 minutes** (was 30 s; `CACHE_TTL_MS`), with a memory guard: above 300 MB heap the least recently
  used copies are dropped (512 MB server, peak seen 375 MB). The Refresh button clears it.
- **Warm-up**: the small lists (vehicles, drivers, routes, vendors, fuel cards, OT rules, users) load right after start.
- **Keep-awake**: each GitHub run pings every 4 minutes for up to 3 hours (scheduled runs were arriving about hourly),
  05:30–23:30 IST every day; a newer run replaces the older one. The open app also pings every 5 minutes. A request
  still running after 4 s shows "Server is waking up…".
- Render's free plan still sleeps outside those hours; a paid instance (Starter) would never sleep.

## Speed, part 2 (24 Dec 2026) – same answers, less work
Measured first: on Render's free plan (0.15 CPU) a list redid all its work over every row on each click; the
dashboard ran the whole trip calculation twice per open. Nothing in the sheets, users, roles or screens changed.
- **Kept copy lasts 30 minutes** (`CACHE_TTL_MS`, was 3 minutes). Saves made in OTMS update it at once; edits typed
  straight into the sheet show after Refresh (or within 30 minutes).
- **Shared read-only rows**: `findAll()` returns the kept records themselves (frozen), not a copy per request.
  Repeated short texts are stored once. `findById()` still returns a private copy.
- **Kept results** (`src/db/remember.js`): lists, the dashboard, reports (vehicle costs, module totals), the
  overtime report and the cleaning summary reuse their last answer for the same filters until any data changes
  (`cache.version`), the day changes (India time), or Refresh. Answers are frozen; one worked out while a save
  happened is not kept; CSV downloads (export=1) are never kept. Prepared rows (`keepRows`) are kept too, so a
  page flip or new filter only filters and slices.
- **Warm-up** also loads the big tabs (trips, cleaning, overtime, fuel, food, maintenance, FASTag) and the
  dashboard after start, one by one while the heap is under 220 MB (all of them take about 140 MB).
- **Compressed replies**: gzip for replies of 1 KB or more (`src/middleware/compress.js`, built-in zlib).
- **Website**: logos resized to 3× their largest display size (43 KB → 10 KB, 22 KB → 7 KB) with width/height set;
  the start-up scripts are preloaded together (`modulepreload`, rewritten to `js-<commit>/` on publish).
- Checked: 290 answers compared between the old and new code on the same data (lists with filters and pages,
  dashboard, reports, after saves, a delete and Refresh) – all identical.

## Storage and archive (24 Dec 2026)
- **New role `CB_ADMIN` (C&B Admin)**: everything Admin has, plus `storage:read` / `storage:manage` – except costs: since 29 Dec 2026 no Reports, budgets, savings or cost totals (costs only for Super Admin and Admin). The Storage
  menu shows only for Super Admin and C&B Admin – never the client's Admin. Assign it in Admin → Users.
- **Storage page** (`GET /api/v1/storage`): cells used per tab and in total for the main and archive spreadsheets
  (Google's limit: 20 million cells per spreadsheet since Sept 2026, 10 million before), rows with data and date
  range per tab, what the archive would move now, and the last run.
- **Archive spreadsheet** (`ARCHIVE_SPREADSHEET_ID`; test: "OTMS ARCHIVE (TEST)", shared only with the owner and
  the service account). Same tab names and columns as the main sheet, plus `Archive_Log`.
- **Rule**: the main sheet keeps this month and the 4 before it. Older rows of Trips, Fuel, Maintenance, FASTag,
  Food, Cleaning and Overtime move: copied → checked in the archive → checked still in place → removed from the
  main sheet (one request per tab). Rows waiting for approval or without a readable date stay. A stopped run is
  finished by the next one without duplicates. Automatic: checked after start and every 3 hours, runs when anything
  is older than the kept months (so monthly, from the 1st); also the "Move old rows now" button.
- **Reports for any year**: when a report's period starts before the kept months (or All dates), it reads the main
  sheet and the archive together (`src/db/combined.js`; a row in both counts once). Financial years (April–March)
  are in the Reports period list. Daily entry, Expenses and the Dashboard use the main sheet only.

## Fleet MIS (24 Dec 2026)

New columns, added at the right-hand end of the **test** sheet and left **empty** until the team fills them
(**live sheet migration needed** – add the same headers there before switching):

| Tab | New columns | Used for |
|---|---|---|
| Vehicle_Master | Ownership (Own / Leased / Hired), Branch, Benchmark_KMPL, Monthly_Target_KM, Purchase_Date, Purchase_Cost, EMI_Lease_Monthly, Insurance_Annual_Cost, Road_Tax_Annual_Cost, Permit_Annual_Cost | Fixed cost, own vs hired, excess fuel, KM utilization |
| Driver_Master | Joining_Date, Monthly_Salary, Monthly_Benefits | Employee cost per KM |
| Fuel_Transactions | Full_Tank (Yes / No) | Full-to-full KM per litre |
| Maintenance_Transactions | Service_Type (Preventive / Breakdown), Workshop_In, Workshop_Out | Downtime, availability, repeat repairs |
| Trip_Transactions | Empty_KM | Dead KM % |

All are optional in the forms; choices of three or fewer show as buttons with "Not set".

**Reports › Fleet MIS** (Super Admin / Admin): overall, operating, fixed and employee cost and each per KM, KM per
litre (fleet and full-tank), vehicle and KM utilization, dead KM, downtime / availability, cost per trip and per employee
carried – each with the change from the last period; cost by category, own vs hired, cost per KM month by month,
top 10 costliest vehicles by cost per KM (at least 100 KM), vehicle-wise table, and "Figures waiting for data".
Formulas: `backend/src/modules/reports/mis.formulas.js` (unit tests in `tests/mis.test.js`). N/A when the base is zero
or the input is empty. Fleet figures are totals ÷ totals. Yearly costs are spread evenly over their months.

**Reports › Alerts**: low mileage (vs benchmark, or the vehicle-type average), cost per KM above the 3-month average,
idle vehicles, dead KM, documents and licences expiring, repeat repairs and over-fills – each with the problem, the
rupee impact and an action. Limits can be changed on the screen for that session.

## Fleet MIS – part 2 (24 Dec 2026, night)

New tabs in the **test** sheet (headers only; **live sheet migration needed**). All use the six system columns.

| Tab | Columns | Screen |
|---|---|---|
| Other_Expenses | Expense_ID, Expense_Date, Vehicle_ID, Vehicle_No, Category, Cost_Type (Fixed / Variable), Amount, Spread_Months, Bill_No, Paid_To, Remarks | Expenses › Other expenses |
| Tyre_Register | Tyre_ID, Serial_No, Brand, Size, Vehicle_ID, Vehicle_No, Position, Fitted_Date, Fitted_KM, Removed_Date, Removed_KM, Tyre_Cost, Retread_Count, Retread_Cost, Status, Remarks | Expenses › Tyres |
| Accident_Register | Accident_ID, Accident_Date, Vehicle_ID, Vehicle_No, Driver_ID, Driver_Name, Location, Description, Repair_Cost, Third_Party_Cost, Claim_Status, Claim_Amount, Remarks | Daily entry › Accidents |
| Budget_Master | Budget_ID, Month (YYYY-MM), Branch, Category, Budget_Amount, Notes | Reports › Budgets (Admin) |
| Savings_Tracker | Saving_ID, Issue, Action, Owner, Deadline, Expected_Saving, Actual_Saving, Status, Remarks | Reports › Savings tracker (Admin) |
| Month_Locks | Lock_ID, Month (YYYY-MM), Status (Locked / Open), Notes | Admin › Month lock |
| App_Settings | Setting_ID, Setting_Key, Setting_Value, Notes | Admin › Alert settings |

Vehicle_Master also gained Service_Interval_KM and Service_Interval_Days (preventive service due).

Typing straight into the sheet works: IDs can be left for the app (new rows get the next ID when saved from the app;
rows typed in the sheet need an ID in the ID column and FALSE in Is_Deleted, 1 in Version). Months may be typed as
2027-01, Jan 2027 or a date – all are read as the month. The app shows sheet edits after **Refresh** (top right) or
within 30 minutes on its own.

**Month lock:** a month with Status Locked accepts no new entry, edit or delete in Trips, Cleaning, Overtime, Fuel,
Maintenance, FASTag, Food, Other expenses and Accidents (checked in the data layer, for every role).

**Costs added to Fleet MIS:** other expenses (fixed ones spread over Spread_Months), tyres (on the fitted date), accidents
(repair + third party − settled claim). Budget categories match the Fleet MIS categories; "Overall" compares the overall cost.

**New reports:** Driver scorecard, Budget vs actual, Tyres (cost per KM), Compliance (documents and licences). Fleet MIS
now has filters (branch, vehicle type, ownership, vehicle), gauges, charts (cost per KM trend, cost by category,
budget vs actual, top 10 by cost per KM, KM per litre vs benchmark, daily fleet status) and a click-through from each
vehicle to its entries. Cards show short Indian amounts (₹50K, ₹2.03 L, ₹2.03 Cr); tables show exact amounts.

**New alerts:** odometer gaps, preventive service due (by KM or date), over budget. Limits from Admin › Alert settings.

## Sign-in help (25 Dec 2026)

- **Reset_Code** (Auth sheet › Credentials, column N): for a forgotten password or a new user. The owner of the private
  Auth sheet types a one-time code (8+ characters, a letter and a number) on that user's row – or adds a row with just
  the User_ID and the code. The user signs in with the code once; it then becomes a temporary password, is wiped from
  the sheet, and the app makes them set their own password (10+ characters, a letter and a number, not the username).
- **APPROVER** role: Dashboard and Approvals only (no entries, no costs).
- A row typed straight into any tab with an empty Version counts as version 1, so it can be edited in the app.
- Choices are read without regard to capitals ("OWN" = "Own").

## Corrections (26 Dec 2026)

| Change | Where |
|---|---|
| Ownership dropped from screens (all vehicles are own); the column stays in Vehicle_Master, unused. EMI shown as "EMI per month". | Masters › Vehicles, Fleet MIS |
| Driver_Master `Bank_Acc_No` (header renamed from "Bank Acc No"); Employment_Type = DAYSCHOLAR / HOSTEL (buttons); Joining_Date accepts dd-mm-yyyy | Masters › Drivers |
| Experience at Otto (from Joining_Date) | Masters › Drivers, Reports › Driver scorecard |
| Cleaning amount moved to Daily entry (cleaning:read); payment sheet prints landscape: S.no, Emp Id, Driver, Bank Acc No, Days checked, Cleaning / Alcohol / Uniform OK, Eligible days, Amount | Daily entry › Cleaning amount |
| Food allowance report moved to Expenses; payment sheet: S.no, Emp Id, Driver, Bank Acc No, Amount (`GET /api/v1/payments/food`) | Expenses › Food allowance report |
| Every printed report ends with the sign-off block: Checked & Prepared (the signed-in user), MANAGER - FLEET, Sr. MANAGER - ADMIN, HEAD - FACTORY & WH (names from User_Master Notes, `GET /api/v1/signatories`) | All prints |
| New tab **Bus_Allocations**: Allocation_ID (`BAL-0000`), Allocation_Date, Vehicle_ID, Vehicle_No, Route_ID, Route_Name, Driver_ID, Driver_Name, Remarks + system columns. One bus per date. | Daily entry › Bus allocation |
| New tab **Duty_Allocations**: Duty_ID (`DTY-0000`), Duty_Date, Duty, Slot, Driver_ID, Driver_Name, Vehicle_No, Priority, Reason, Remarks + system columns | Daily entry › Duty plan |
| Duty plan (Mon–Sat): Scrap loadman lunch 1/day, Friday Namaz 4, evening GRT WH 3, IW WH 2. Priority 1 = lowest third by bus KM this month; 2 = back after 3+ days without trips or no bus the day before. One duty a day unless drivers are short. Tamil WhatsApp text + print. | `GET /api/v1/duty-plan?week=`, `/saved`, `POST /save` |
| Fleet MIS 3-page PDF: month figures + categories + costliest vehicles; 3-month and quarter (Indian FY) comparison; gaps, possible leakages (₹) and audit recommendations | `GET /api/v1/reports/mis-pack?month=` |

### Changes on 26 Dec 2026, evening
- Fleet MIS PDF: landscape (slide style). Pages 1–2 use the screen's cards, gauges and charts: this month, then this month vs last month, the quarter vs the quarter before, and charts for the last 3 months and the quarter by category. Page 3 holds the audit findings and recommendations.
- Sign-off block removed from Reports-module prints. It stays on the entry-module sheets: Daily entry › Cleaning amount, Daily entry › Overtime (new payment sheet, `GET /api/v1/overtime/payment`, overtime:read), Daily entry › Duty plan, and Expenses › Food allowance report.
- Print page size now loads from `assets/css/page-landscape.css` / `page-portrait.css`. The page security policy blocks inline styles, so the earlier inline `@page` rule was ignored.
- Fleet MIS PDF page 3: new "Case list". Each finding has its date, vehicle number, the driver who operated the vehicle that day (or the last driver before), the entry ID (Fuel / Trip / Maintenance ID), the detail and ₹, for checking back-dated entries.
- Driver_Master `Driver_Type` (header renamed from "Driver Type"): Bus / Tanker / Gv / Car. Daily entry › Duty plan plans only drivers whose type is exactly "Bus".
- Sign-off: FLEET MANAGER, Sr. MANAGER - ADMIN and HEAD - FACTORY & WH are shown as "Mr. NAME". User_Master USR-0009 Display_Name set to "P.V ARUNMOZHI".
- Vehicle → driver autofill: `GET /api/v1/vehicle-driver?vehicle&date` (trips/fuel/food/cleaning read). Returns the driver who drove the vehicle that date, else the one with the most trips in the last 60 days, with Employee_ID and up to 3 other regular drivers. Used by the trip, fuel, food allowance and cleaning forms and the cleaning day sheet. It never replaces a driver the user picked.
- Touch screens: boxes and buttons at least 40px tall; 16px text in boxes on phones (no iPhone zoom). Choice-button rows wrap inside form columns. Phone tables keep the first column in view while scrolling sideways.
- Phones (up to 760px): entry lists (trips, fuel, maintenance, food, cleaning, overtime, masters) show one card per entry, each field labelled, actions at the bottom. Tables marked `list-cards`; labels added by `core/cardify.js`. Wider screens are unchanged.
- Duty plan hand changes: Change (driver/bus), Swap, Driver on leave, Drivers needed per day, and Re-plan from latest trips (keeps hand changes). `POST /api/v1/duty-plan/replan {week, locked, leaves, counts}`, `POST /render {week, rows, leaves}`, `POST /save {week, rows, leaves}`. Duty_Allocations: Remarks = "Changed by hand" on edited rows; leave is saved as rows with Duty = LEAVE, Slot 0. A saved week reopens as saved.
- Fleet MIS: "MIS presentation – 3 slides (PPT)" replaces the 3-page PDF. Built in the browser with pptxgenjs 4.0.1 (MIT, `frontend/assets/vendor/`). Uses the period chosen on screen: `GET /api/v1/reports/mis-pack?from&to` returns `deckLeaks` (area, finding, vehicles, ₹ period, ₹ a year, C&B recommendation, owner) and 6 months. The screen adds "What changed vs last period" (`core/mis.insights.js`) and "Month by month" (6 months, ▲/▼). New report periods: This quarter, Last quarter, Last 6 months, Last 12 months.
- Printing: tables with 9+ columns print landscape, 12+ in smaller text, 15+ scaled down, and cells wrap, so no column is cut off. Phone-only rules no longer apply on paper. Choice-button rows are only as wide as their buttons.
- Cleaning amount: checks saved with a driver name only are matched to the Driver Master by exact name (initials in any order, punctuation ignored, `src/utils/driverMatch.js`). The summary rows carry Employee_ID, Bank_Acc_No and In_Master, and the payment sheet, screen and CSV use them. Names that do not match exactly show "Not in Driver Master"; spelling is never guessed. Cleaning_Monthly_Summary columns are unchanged.

## 27 Dec 2026 – Monthly bills, three-level approval, maintenance job cards

- **New tab `Monthly_Bills`** (main sheet): one row per data entry module per month (trips, fuel, fastag, maintenance,
  food, cleaning, overtime). Columns: Bill_ID, Module, Month, Stage (L1 | L2 | L3 | Approved | Rejected), Entries,
  Amount (snapshot when sent), Submitted_By/At, L1_By/At/Comment, L2_By/At/Comment, L3_By/At/Comment, Rejected_By/At,
  Rejected_Level, Reject_Reason, Notes + system columns.
  Flow: data entry sends → level 1 Manager – Fleet → level 2 Sr. Manager – Admin → level 3 Head – Factory & WH (moves on
  by itself after level 2) → Approved. Super Admin / C&B Admin / Admin can act at any level (recorded as override).
  While a bill is at L1–L3 or Approved, that module's entries of that month cannot be added, changed or deleted.
- **App_Settings** keys `approvalLevel1User`, `approvalLevel2User`, `approvalLevel3User` = User_ID of each approver
  (SET-901…903: USR-0007 Mr. VASEEM ALI, USR-0008 Mr. GUHANATHAN P, USR-0009 Mr. P.V ARUNMOZHI).
- **Maintenance_Transactions**: four columns added at the end (AD:AG) – Approval_Status, Approved_By, Approved_At,
  Approval_Comment. Each new or changed maintenance entry is a job card (Pending) approved in Approvals › Maintenance
  job cards; entries created before 27 Dec 2026 count as approved. Pending/rejected job cards stop the month's bill.
- Every bill decision is also written to the `Approvals` tab (Entity `bill.<module>`).

### 27 Dec 2026 – new menu (approved by the owner)
Daily Entry (Trips · Fuel · FASTag · Maintenance · Food allowance · Cleaning · Overtime) · Monthly Bills (Bills · Cleaning
amount · Food allowance · Overtime payment) · Approvals (Monthly bills · Overtime entries · Maintenance job cards) ·
Fleet Planning (Duty plan · Bus allocation) · Registers (Accidents · Tyres · Other expenses) · Reports in three parts
(Management · Cost · Drivers & compliance) · Masters · Admin. Old #/expenses/… and moved #/daily/… links redirect.
No sheet changes.

### 27 Dec 2026 – weekly duty plan approval
Fleet Planning › Duty plan has **Send to approve** (after the plan is saved). The week goes Manager – Fleet → Sr. Manager –
Admin → Head – Factory & WH like the monthly bills, kept in `Monthly_Bills` with Module = `duties` and Month = the week's
Monday (YYYY-MM-DD). From sending until sent back (or reopened by an Admin) the week's Duty_Allocations rows cannot be
changed. The duty plan's bus comes from the day's bus allocation, else the driver's last trip / fuel / cleaning / food
entry (driver matched by ID or name with the shared rules), else his most-used bus; data entry can pick it per row.

### 27 Dec 2026 – speed (no sheet changes)
- Cloudflare: a 5-second keep-awake alarm in the Durable Object from 05:30 to 00:30 IST (Cloudflare unloads an idle
  object after ~10 s; the 1-minute cron alone restarted it ~1,150 times a day). Kept tab copies are read again in the
  background before they expire (30 min), so nobody waits for a reload from Google Sheets.
- Fast writes on Cloudflare: the ID counter is read once and then kept in memory (written right after each save; new
  IDs are always above the highest ID in the tab); Audit_Log lines are written right after the reply, several in one
  call; sign-in sessions are refreshed from memory and written in the background. A save now waits for one Google call.
- Trips screen asks for its first page together with the vehicle, driver and route lists.

### 27 Dec 2026 – Excel downloads (no sheet changes)
Every download is now a real Excel file (.xlsx, made in the browser by frontend/js/core/xlsx.js – no library): report
tabs give a Summary sheet (the boxes) plus one sheet per table; lists, masters and payment sheets one sheet. Title and
period on top, orange bold header row (frozen, with filters), auto column widths, numbers and dates as real values in
Indian format (₹1,23,456.00, 28-Dec-2026), IDs / account / phone / licence numbers kept as text, bold total row; payment
sheets (cleaning, food) list the month's bill approvals under the table. Prints from Excel fit the page width.

### 27 Dec 2026 – backups and system health (no sheet changes)
- Daily backup at 23:00 IST of every main-sheet tab (values as stored, deleted rows too; never the auth sheet's
  password or session data), gzip in the Durable Object's storage, newest 30 days kept. Storage page: list, "Back up
  now", download a day as Excel (one sheet per tab). API: GET/POST /api/v1/storage/backups, GET /backups/:date.
- System health: every error and important warning (Google limits, failed background writes, backup/sync failures)
  and the time of each answer are recorded per hour for 24 hours (kept across restarts); daily check at 09:00 IST.
  Storage page panel + red count on the Storage menu. API: GET /api/v1/system/health (C&B only).

### 27 Dec 2026 – notification bell (no sheet changes)
- Bell in the top bar for everyone who can see bills: bills / duty plans waiting for me, sent back, fully approved
  (sender and admins see the last two; last 45 days). Read / unread is kept per person in the browser.
  API: GET /api/v1/bills/notifications. Clicking an item opens that bill (?module=…&month=… on the bills tab).
- Email alerts need a sending address (a domain on Cloudflare Email, or another mail service) – not set up yet.

### 27 Dec 2026 – Admin › Data clean-up (no sheet changes)
- Lists entries whose driver / vehicle is typed but not linked to the master, grouped by name, with a suggested
  match: Sure (same name or vehicle number) or Check (close spelling – Admin must confirm). Admin ticks and links.
- Only Driver_ID / Vehicle_ID is filled; typed names, amounts and dates never change. Never touched: Fuel
  (2024–2026 data kept as is), FASTag, locked months, months whose bill is in approval / approved.
- Permissions cleanup:read / cleanup:manage – Super Admin, C&B Admin, Admin. API: GET /api/v1/cleanup, POST /link.

### 27 Dec 2026 – prints, slides, app install, user guides, screen tests (no sheet changes)
- Every printed page shows "Page x of y" and a small OTMS footer. Every report tab has "PPT (2 slides)".
- OTMS can be installed as an app (manifest + icons; user menu › Install as app in Chrome / Edge).
- User menu › User guide: guides for data entry, managers, Factory Head and admins, in English and Tamil, printable.
- CI runs screen tests (e2e/) on fake in-memory data for every role, a phone, downloads and the bill approval flow;
  the Cloudflare and Pages deploys check the live site afterwards.

### 28 Dec 2026 – pending-work mail at 10:00 IST (no sheet changes)
- Sent as the OTMS sender (App_Settings "mailFrom", or MAIL_FROM) through the Gmail API with the sheet's service account and
  Workspace domain-wide delegation (scope https://www.googleapis.com/auth/gmail.send). No password stored.
- Only to people with pending work. Data entry (one mail per address): yesterday's missing trips, bills / duty plans
  sent back, last month's bills not sent (from the 3rd), this week's duty plan not sent. Approvers: bills / duty plans
  waiting at their level.
- Test mode by default: all mails to the sender address ("mailFrom"). Optional App_Settings keys (only with approval):
  digestMode = live, digestTestTo = another test address.
- Storage page: preview of today's mails and "Send now". API: GET /api/v1/system/digest, POST /system/digest/send.

### 28 Dec 2026 – bills for 4 modules, bill documents, mail as a table (approved by the owner)
- Monthly bills now only for Cleaning, Maintenance, Food allowance and Overtime (plus the weekly duty plan).
  Trips, Fuel and FASTag are not sent for approval and are no longer locked by a bill (Month lock still works).
- New tab **Bill_Documents** (Doc_ID, Module, Month, Doc_Type, File_Name, Drive_File_ID, Mime_Type, Size_KB, Notes
  + system columns). Files are in Drive folder "OTMS Bill Documents" › <month> › <module>, saved as the "mailFrom" user
  (domain-wide delegation, scope https://www.googleapis.com/auth/drive). Required before sending:
  Maintenance – bill copy; Overtime – vehicle entry pass + gate entry register (GPS optional);
  Cleaning – gate entry register + alcohol check report; Food allowance – gate entry register (bus GPS optional).
  Data entry attach (before sending / after sent back); everyone who sees bills can view / download; Admins remove.
- App_Settings row SET-904 `mailFrom` = the OTMS sender address (kept out of the code).
- 10 am mail: S.No / Pending item / Details table in Cambria, the same list attached as Excel; no missing-trip lines
  for a Sunday.

### 28 Dec 2026 (later) – bill documents kept inside OTMS, not in Google Drive
- HO cannot give the Google admin (domain-wide delegation) permission, so the photocopies are stored in the OTMS
  server's own storage on Cloudflare (Durable Object, SQLite), in 500 KB pieces; about 5 GB free.
- Bill_Documents.Drive_File_ID now holds the OTMS storage file ID. View / download only through OTMS.
- Storage › System health shows the number of document files and the space used.
- The Drive folder "OTMS Bill Documents" is not used (it can be deleted).

### 28 Dec 2026 (later) – the 10 am mail is sent by a Google Apps Script (owner's decision, this job only)
- HO cannot allow Gmail for OTMS, so the owner lifted the "no Apps Script" rule for the 10 am mail only.
- tools/apps-script/: Code.gs + appsscript.json + README. The script runs in the sender's account, fetches
  GET /api/v1/system/digest/outbox (header X-OTMS-Key = Cloudflare secret DIGEST_KEY, set by the owner), sends with
  MailApp (send-only permission) and reports to POST /api/v1/system/digest/outbox/sent. Once a day; test runs
  (testToMe) go only to the owner's own mailbox and do not count.
- OTMS no longer tries to send through the Gmail API itself. The Storage page shows the last run of the script.

### 28 Dec 2026 (later) – documents attached in each entry form; approvers by designation
- Tab Bill_Documents (was empty) renamed **Entry_Documents**: Doc_ID, Module, Entry_ID, Entry_Date, Doc_Type, File_Name,
  File_ID, Mime_Type, Size_KB, Notes + system columns. Files are in OTMS storage (File_ID).
- New Maintenance, Overtime, Cleaning and Food entries cannot be saved without their copies (form › Documents):
  Maintenance – bill copy; Overtime – vehicle entry pass + gate entry register (GPS optional); Cleaning – gate entry
  register + alcohol check report (once for a whole daily sheet); Food – gate entry register (bus GPS optional).
  Entries created before 28 Dec 2026 are not asked. Editing can add copies. Admins can remove a copy.
- The monthly bill lists the entries' copies (view / download) and cannot be sent while a new entry has none.
  Bill-level attaching is gone.
- Approvers are shown by designation (Manager – Fleet, Sr. Manager – Admin, Head – Factory & WH) on screens, in the
  bell and in the 10 am mail. Prints still show who approved. To change an approver: App_Settings approvalLevelNUser.
- API: /api/v1/entry-docs (types, upload, link, list, file, delete); POST create of the four modules takes `documents`.

### 28 Dec 2026 (later) – Data clean-up extended (approval in Admin › Data clean-up)
- Driver names grouped and matched: Sure (same name), Likely (short form of one master name, sound-alike prefix such
  as PHELIX → PELIXPRABHU P), Check spelling (close spelling), Not in the master. Sure lines come ticked; the Admin
  ticks the others after checking. Linking writes Driver_ID / Vehicle_ID and, by default, the master spelling.
- "+ Add as left driver": adds the name to Driver_Master with Status Inactive (hidden from new-entry lists).
- "Include Fuel (names & IDs only)": fuel is changed only when ticked, and then only names and IDs (for KM per litre).
- "Fill from the masters": trips seating capacity from the vehicle; master spelling where the Driver ID is set;
  vehicle number from the ID; route / vendor IDs from names; food employee no; cleaning vehicle + route from the same
  driver's trip that day. Only empty cells. Locked months and bills in approval are skipped; all through the audit log.
- 28 Dec 2026: two more fills in Data clean-up – Fuel driver from that vehicle's trip that day (only fuel entries with
  no driver; names & IDs; the owner asked for it), and old trips dated with a two-digit year (6/8/22 → 06-08-2022).
- 28 Dec 2026: Data clean-up › "Fuel entries without a driver": one line per vehicle and month with a Likely
  suggestion (the driver with most of that vehicle's named fuel entries that month, else in any tab / month).
  Nothing ticked; the Admin picks / ticks and presses "Fill ticked" (names & IDs only).
- 28 Dec 2026: Trip_Transactions › Trip_Date column display format set to dd-mm-yyyy (43 old trips showed d/m/yy,
  which OTMS could not read; the dates themselves were not changed).

## 28 Dec 2026 – Vehicle_Master › Include_In_MIS
- New column AI `Include_In_MIS` (Yes / No). Filled: Yes for 47 Bus, 20 Gv, 2 Tanker (69); No for 9 Car, 6 Bike, 1 Tractor, 1 Auto, 1 Ambulance (18).
- Reports (Fleet MIS, Alerts, Budget, Cost summary, Fuel / Maintenance / FASTag / Overtime reports, Tyres, Driver scorecard,
  Compliance, MIS PDF/PPT) count only Yes vehicles; an empty cell falls back to the type (Bus, Gv, Tanker = Yes). Rows with no
  vehicle or a deleted vehicle are left out of those reports. Daily entry lists, payment sheets and monthly bills keep every vehicle.
- Printed sign-off (payment sheets, PDFs, Excel sign-off lines) shows designations only: Manager – Fleet, Sr. Manager – Admin,
  Head – Factory & WH.

## 28 Dec 2026 – Downloads by role (no sheet change)
- Lists (trips, fuel, FASTag, maintenance, food, cleaning, overtime, masters) and bills: one **Export** button → Excel or PDF
  for everyone; **Excel with working** and **CSV** for Admin and Super Admin (C&B Admin removed 29 Dec 2026 – costs only for Super Admin and Admin).
- Report tabs: Download Excel, PDF, PPT; admins also Excel with working (live SUM / ratio formulas, recalculated on open,
  plus a "How it is worked out" sheet) and CSV (UTF-8, plain numbers).
- Admin › Audit log: Export (Super Admin only). Backups stay in Admin › Storage.
- User guides: approver names replaced by designations.

## 28 Dec 2026 – Full tank KM/L (no sheet change)
- Bus, Gv and Tanker fuel fills count as full tank unless Fuel_Transactions › Full_Tank = "No"; other vehicles only when "Yes".
- Full-to-full KM per litre counts only stretches ending in the chosen period; a backwards odometer, a jump above 1,500 KM
  or a full fill without an odometer starts a new stretch. Fleet MIS lists these fills under "Odometer to check".

## 29 Dec 2026 – SMS module (OpenSMS) – new tabs only
- `SMS_Log`, `SMS_Templates`, `Transport_Employees`, `Breakdown_Events` (plain lists: no month locks, not archived).
- App_Settings: `smsMode`, `smsTestTo`, `smsDailyLimit`, `smsExecutives`. Details: docs/sms.md.
