# BUSINESS_LOGIC — Sun Product Planner

> สัญลักษณ์: **[ยืนยัน]** = พบใน Code · **[อนุมาน]** = วิเคราะห์จากรูปแบบ Code · **[รอยืนยัน]** = ต้องถามผู้ใช้งาน/ฝ่ายธุรกิจ
> กฎทั้งหมดที่ระบุ [ยืนยัน] คือ "สิ่งที่ Code ทำอยู่" — ไม่ได้แปลว่าฝ่ายธุรกิจรับรองว่าถูกต้อง

---

## 1. แนวคิดหลัก (Domain Concepts)

| คำ | ความหมายใน Code | ที่มา |
|---|---|---|
| **Part** (`partName`) | ชิ้นส่วนไก่/สายการผลิต เช่น `BIL`, `BL`, `Fillet` — เป็น **string** ไม่มีตาราง master; มาจากชื่อ Node type `PART` ใน Flow Board | [ยืนยัน] `flow-boards.service.ts#getMenuStructure` |
| **Flow Board** | กราฟการผลิต ชื่อรูปแบบ `Master Production Flow - <Part>`; Node types: `MAIN` (ไก่ทั้งตัว), `PART`, `RM`, `PROCESS`, `MACHINE`, `ITEM`; ค่า config เก็บเป็น JSON ใน `flow_nodes.data` | [ยืนยัน] |
| **Item → Part mapping** | Item อยู่ Part ใด = ITEM node (`data.Items[].erpItemCode`) อยู่ใน Board ที่ชื่อลงท้าย ` - <Part>`; Item ที่ไม่อยู่ Board ใด = `Item Unassigned` | [ยืนยัน] [product-spec.service.ts](backend/src/modules/master-data/product-spec/product-spec.service.ts) |
| **Item Category** | `product` / `coproduct` / `byproduct` — จาก `ProductSpec.itemCategory` ถ้าไม่มีใช้ `itemCategory` ของ ITEM node, default `product` | [ยืนยัน] |
| **Product Type** | เช่น `chilled`, `freeze` (ใน `ProductSpec.productType`) ใช้จัดลำดับ | [ยืนยัน] |
| **RM Size** | ขนาดวัตถุดิบต่อ Part (`part_rm_sizes` min–max กรัม) ชื่อแสดง `"min-maxg"`, `">ming"`, `"<maxg"`, `Unsize` | [ยืนยัน] |
| **Sublot** | ล็อตไก่ที่รับเข้าในวันนั้น (จาก `daily_chicken_receiving.sublot`) ใช้ใน DPS | [ยืนยัน] |
| **Supply** | น้ำหนัก RM (kg) ที่มีให้ Part ในแต่ละวัน (`mps_supplies`) | [ยืนยัน] |
| BIL / BL | **[ยืนยันโดยผู้ใช้]** BIL และ BL เป็น Part จริงที่กำหนดใน Production Flow Simulator — **BL เป็น Sub ของ BIL** (sub-board) แต่ถูกแยกเป็น Part ของตัวเองโดยเจตนา เพื่อให้ใช้ Module ต่างๆ (MPS/DPS/Manpower/Machine) ได้ และ BL มีตรรกะเฉพาะค่อนข้างมาก (Toridas, I-Cut, Belt Gate) · [อนุมาน] BIL = Bone-In Leg, BL = Boneless Leg |

---

## 2. Data Flow ระหว่าง Module

```
Oracle EBS ──sync──► erp_item_master, erp_sale_order_headers/lines
                              │                   ▲ (Manual / Excel order สร้างลงตารางเดียวกัน)
Flow Board (ITEM nodes) ──► Item→Part mapping      │
                              ▼                   │
                     DEMAND PLANNING ──► demand_plan_lines (priority, planQty)
                                                  │
Chicken Receiving (Monthly/Weekly) × Flow yields ─┤
   ──(คำนวณฝั่ง FE)──► mps_supplies               │
External RM ──► external_rm_supplies              │
Weight Distribution matrix + ProductSpec          │
                              ▼                   ▼
                       MPS AUTO-GENERATE ──► mps_production_transactions (+ locks)
                              │                    │
                              ├─► sync child Part supply (Toridas: BIL → BL) ──► mps_supplies(child)
                              ▼
     ┌──────────────┬─────────┴──────────┬───────────────────┐
     ▼              ▼                    ▼                   ▼
  DPS (sublot)   MANPOWER (คน/วัน)   MACHINE CAPACITY     Demand Planning
  dps_*          daily/actual_manpower  daily/actual_machine (สถานะ PARTIAL/COMPLETED)
     ▲
Daily Chicken Receiving (sublot)
```

`mps_production_transactions` คือ **ตารางกลาง** ที่ Manpower, Machine Capacity, DPS, Demand Planning และ Export ล้วนอ่าน

---

## 3. Workflows

### W1. ERP Sync (Item Master & Sale Order)
1. **ผู้ใช้**: กด Sync ใน `/erp/*` (`POST /api/v1/erp/{item-master|sale-orders}/sync`) หรือ **Cron อัตโนมัติ** ทุก `erp_sync_interval_minutes` (default 15) ตั้งตอน module init
2. **ตรวจสอบ** [ยืนยัน]: Oracle pool ต้องพร้อม; SO กรองด้วย `ORG_ID = erp_org_id`, Order type name `LIKE` prefixes ใน `erp_order_type_prefix`, สถานะ `BOOKED/ENTERED/CLOSED/CANCELLED` (CANCELLED_FLAG='Y' → `CANCELLED`), ship date ≥ `erp_min_ship_date` (default วันที่ 1 ของเดือนปัจจุบัน)
3. **ประมวลผล**: Stream จาก Oracle เป็น chunk 250 แถว → upsert; Delta sync ใช้ `erp_lookback_days`
4. **ตาราง**: `erp_sale_order_headers`, `erp_sale_order_lines`, `erp_item_master` (รวม `erpConversionRate` จาก `MTL_UOM_CLASS_CONVERSIONS`)
5. **ส่งต่อ**: Demand Planning อ่าน SO lines; MPS ใช้ `erpConversionRate` ปัดเป็น batch
6. **ผลลัพธ์**: ข้อมูล ERP ล่าสุดใน SQL Server

> ⚠️ [ยืนยัน] Item Master "Sync All"/delta **อัปเดตเฉพาะ Item ที่มีอยู่แล้วใน DB** — วิธีเพิ่ม Item ใหม่ครั้งแรกคือส่ง `itemCodes` ระบุ **[รอยืนยัน]** ว่าผู้ใช้ทำอย่างไรในทางปฏิบัติ

### W2. Demand Planning — จัดลำดับ Order ต่อ Part
ไฟล์: [demand-planning.service.ts](backend/src/modules/demand-planning/demand-planning.service.ts)
1. **ผู้ใช้**: เปิด `/demand-planning` เลือก Part + ช่วงวัน → `GET :partName/sales-orders?startDate&endDate`
2. **ตรวจสอบ/ดึงข้อมูล** [ยืนยัน]:
   - Item ของ Part จาก Flow Board; ไม่มี Item → คืน list ว่าง
   - SO lines ของ Item เหล่านั้น ไม่รวม header `CLOSED/CANCELLED` (เว้นแต่ `includeClosed`)
   - ช่วงวันขยาย **ย้อนหลัง 35 วัน** เพื่อจับ Backlog
3. **จัดลำดับ default** [ยืนยัน] ตามลำดับ:
   1. Ship date (เร็วก่อน, ไม่มีวันที่ไปท้าย)
   2. Product type ตาม setting `demand_planning_priority_order` (default `{chilled:1, freeze:2, others:3}`)
   3. Customer grade (A ก่อน Z) — ถ้า null ใช้ `demand_planning_null_grade_fallback` (default `Z`)
   4. Order date
   5. SO number
4. **Override**: ถ้ามีแถวใน `demand_plan_lines` (key = SO+Line+Item+ShipDate) ใช้ `priority`/`planQty` ที่บันทึกไว้
5. **คำนวณสถานะ** [ยืนยัน]:
   - `totalPlanned` = Σ `mps_production_transactions.plannedQty` ของ SO+Line+Item
   - `remainingQty = max(0, planQty − totalPlanned)`
   - `COMPLETED` ถ้า totalPlanned ≥ planQty > 0 · `PARTIAL` ถ้า > 0 · ไม่งั้น `UNPLANNED`
   - `isLate` = วันผลิตสุดท้าย > ship date · `leadDaysBuffer` = shipDate − วันผลิตสุดท้าย (วัน)
   - **Backlog** = shipDate ก่อน startDate และยังไม่ COMPLETED → ถูกดันขึ้นบนสุด แล้ว re-index priority 1..n
6. **บันทึก**: `POST :partName/sales-orders` → ลบ `demand_plan_lines` ของ Part ในช่วงวัน (เฉพาะ itemCode ใน payload) แล้ว `createMany` ใหม่ (transaction 60s)
7. **ผลลัพธ์**: แยก 3 กลุ่ม `product / coproduct / byproduct` → MPS ใช้เฉพาะ Order ที่ "ถูกเลือก" (มีใน `demand_plan_lines`)

### W3. Manual / Excel Order
1. **ผู้ใช้**: สร้าง Order เอง (`POST :partName/manual-orders`) หรือ Import Excel (`.../batch-import`)
2. **ตรวจสอบ** [ยืนยัน]: ต้องมี item ≥ 1, shipDate ถูกต้อง, qty > 0 (Manual: throw / Excel: ข้ามแถว), SO number ห้ามซ้ำ (Manual)
3. **ประมวลผล**: สร้าง SO เลขอัตโนมัติ `MO-<Part>-<yyMMdd>-<rand3>` / `MO-EXCEL-<Part|PLAN>-<yyMMdd>-<seq><rand>`; customer grade default `A`; status `BOOKED`; UOM `KG`; priority = max เดิม + 1; Excel resolve Part ของแต่ละ Item จาก Flow Board
4. **ตาราง**: `erp_sale_order_headers` (`erpOrderType = MANUAL|EXCEL`), `erp_sale_order_lines`, `demand_plan_lines` — ใน transaction เดียว
5. `overwriteExisting` (Excel) → ลบ EXCEL order เดิม **ที่ ship date ตรงกัน ทุก Part** รวม demand lines และ **MPS transactions** ของ SO นั้น
6. ลบ Manual order: ลบ demand line + MPS transactions + SO line/header (เฉพาะ type MANUAL/EXCEL)

### W4. สร้าง MPS Supply (RM ต่อวัน)
**⚠️ ตรรกะการคำนวณอยู่ฝั่ง Frontend** [ยืนยัน] [mps/page.tsx `handleCreateSupply`](frontend/src/app/(dashboard)/planning/[part]/mps/page.tsx)
1. **ผู้ใช้**: หน้า MPS → "สร้าง Supply"
2. **ตรวจสอบ**: หา Flow Board ของ Part; ต้องมี Node `MAIN` และ `PART`
3. **สูตร** [ยืนยัน]:
   ```
   baseWeight = Weekly totalWeight (ถ้า > 0) ไม่งั้น Monthly totalWeight
   supply(kg) = baseWeight × (MAIN yield% / 100) × (PART yield% / 100)
   ```
   (yield อ่านจาก key ใน `node.data` ที่มีคำว่า "yield"; ไม่พบ = 100)
4. **กรณี Sub-board** (ไม่มี MAIN แต่มี PART เช่น BL ใต้ BIL): เรียก `POST /mps/:part/sync-from-parent` → คำนวณจาก Toridas (W6)
5. **ตาราง**: `POST /mps/:part/supply` → `mps_supplies` (upsert รายวัน + **ลบวันในช่วง min–max ที่ไม่มีใน payload**)

### W5. MPS Auto-Generate (หัวใจของระบบ)
ไฟล์: [autoGeneratePlan.ts](backend/src/modules/mps/utils/autoGeneratePlan.ts), [mps.service.ts](backend/src/modules/mps/mps.service.ts)
1. **ผู้ใช้**: `POST /mps/:part/auto-generate { currentMonth }`
2. **ข้อมูลที่ดึง** [ยืนยัน]: supply ของเดือน (+7 วันถัดไป lookahead), demand lines (shipDate ตั้งแต่ เดือน−35 วัน ถึง เดือน+7 วัน), ProductSpec ทั้งหมด, Weight Distribution, Weekly/Monthly receiving, แผนเดิมของเดือน, Flow boards, External RM, Date locks, Item conversion rate, แผนย้อนหลัง 45 วัน, CAPACITY settings, ICUT machines
3. **กรองออก**: SO ที่ header `CLOSED/CANCELLED`
4. **Supply buckets ต่อวัน** [ยืนยัน]:
   - `avgWeight` (kg/ตัว) = Weekly Σweight/Σcount ถ้ามี ไม่งั้น Monthly averageWeight
   - หาแถว ChickenWeight ที่ `min ≤ round(avg,2) ≤ max` → แบ่ง supply เป็น RM size ตาม % (`bucket = % × supply`)
   - ไม่มี matrix ตรง → 1 bucket `Unsize` 100%
   - เพิ่ม External RM เป็น bucket แยก (`isExternal`)
5. **หักของที่ล็อก**: แผนที่ `isLocked` หรืออยู่ในวันที่ล็อก → หัก RM (`plannedQty ÷ yield%`) ออกจาก bucket (เฉพาะ product); วันที่ล็อกทั้งวัน → bucket = 0
6. **Co/By-product pools**: สร้างจาก Flow Board (RM output node, by-product ของ Machine node เช่น Toridas) — co/by-product ผลิตได้เท่าที่ product หลักสร้าง pool ไว้
7. **ลำดับ Demand** [ยืนยัน]: category (product → coproduct → byproduct) → (co/by: item ที่ผูก pool น้อยกว่าก่อน) → **Backlog ก่อน** → `priority` น้อยก่อน
8. **ต่อ Demand**:
   - `remaining = planQty − ผลิตย้อนหลัง 45 วัน − แผนล็อก − ที่เพิ่ง plan`; ≤ 0.01 → ข้าม
   - ไม่มี shipDate → ข้าม (`skipNoShipDate`)
   - **Lead window**: วันผลิต ∈ [shipDate − `leadMaxDays`, shipDate − `leadMinDays`] (default 3 / 1) เฉพาะวันในเดือนนั้นและไม่ล็อก
   - I-Cut item ที่ต้องใช้หลายวัน: `leadMaxDays = max(leadMaxDays, ceil(qty/speed/maxICutHrs) + leadMinDays)`
   - **Backlog** (shipDate < ต้นเดือน): ใช้วันแรก ๆ ของเดือนที่มี supply (จำนวน ≤ leadMaxDays)
   - **Chilled + leadMin = 1** และไม่มี supply ในหน้าต่าง → ถอยไปอีก 1 วัน (เช่น อาทิตย์ → เสาร์)
   - **วันอาทิตย์ = ไม่ผลิต** (สำหรับวันนอกเดือน); วันในเดือนนับว่า active เมื่อ supply > 0
   - ไม่มีวันที่ใช้ได้ → ข้าม (`skipOutMonth`)
9. **จัดสรร Product** [ยืนยัน]:
   - Bucket ที่ใช้ได้: ถ้า `rmSizesJson` ว่าง หรือมี `Unsize`/`All` → ใช้ได้ทุก bucket; ไม่งั้นต้องตรงกฎ (priority, rmSize, yield เฉพาะ size)
   - **External RM ใช้ได้เฉพาะ Item ที่ `isExternalRm = true`** (ระบุว่า "CRITICAL REQUIREMENT" ใน Code)
   - `requiredRM = qty ÷ (yield%/100)`; `rmTake = min(requiredRM, bucket, I-Cut cap)`
   - **ปัดเป็น batch**: ถ้า Item มี `erpConversionRate` > 0 → ปัดลงเป็นจำนวนเต็มของ batch; ไม่พอ 1 batch → ข้าม bucket
   - สร้าง transaction (`allocatedRmSize = bucket.id`, `splitIndex` เพิ่มทีละ 1 ต่อ วัน+SO+line+item)
   - สะสม co/by-product pool: `rmUsed × pool yield%`
10. **จัดสรร Co/By-product**: แบ่งตาม pool ที่มีมากที่สุดในวันนั้น (`allocatedRmSize = null`)
11. **บันทึก** (transaction 60s): ลบแผน **ที่ไม่ล็อก** ของเดือน (ยกเว้นวันที่ล็อก) → upsert แผนใหม่ → ลบแถว qty ≤ 0
12. **ส่งต่อ**: `syncChildPartsSupply` (W6) — error ถูก log แต่ไม่ fail
13. **ผลลัพธ์**: `{ generatedCount, stats: {skipNoShipDate, skipOutMonth, skipNoSupply}, childSyncResults }`

**I-Cut capacity/วัน** [ยืนยัน] = `icut_machines_count × icut_hours_per_shift × icut_max_shifts` (CAPACITY settings, ครบทั้ง 3 key) ไม่งั้น Σ MachineMaster(ICUT) `count × hrs × shifts` ไม่งั้นไม่จำกัด; I-Cut item = `ProductSpec.iCutSpeed > 0` หรือ item ปลายทางของ Machine node ชื่อมี "icut"/"i-cut" หรือ desc มี `BLK`/`I-CUT`/`ICUT`

### W6. Toridas — คำนวณ Supply ของ Part ลูก (BIL → BL)
ไฟล์: [toridasCapacity.ts](backend/src/modules/mps/utils/toridasCapacity.ts), `mps.service.ts#computeParentToridasDaily`
```
remainingParentRm = max(0, parentSupply − Σ(product plannedQty ÷ yield%))   // ต่อวัน
offeredKg        = remainingParentRm × inputSplitFactor (yield ของ RM node ต้นทาง)
pieceWeightKg    = max(0.1, avgWeightKg × legQuarterRatio% / 2)
offeredPieces    = round(offeredKg / pieceWeightKg)
capLinePerShift  = speedPcsHr × machinesPerLine × hoursPerShift
shifts           = offeredPieces > cap×lines ? 2 : 1
acceptedPieces   = min(offered, cap×lines×shifts)    // ส่วนเกิน = overflow (bone-in)
linesNeeded      = min(totalLines, ceil(pcsPerShift / capLinePerShift))
workersNeeded    = lines × workersPerLine × shifts
toridasInputKg   = accepted × pieceWeight
bonelessOutputKg = toridasInputKg × deboningYield%   → เขียนลง mps_supplies ของ Part ลูก
byProduct kg     = toridasInputKg × byProduct yield%
```
Defaults (CAPACITY settings): speed 1500 pcs/h, 4 เครื่อง/ไลน์, 3 ไลน์, 9.58 h/กะ, 5 คน/ไลน์, yield 80%, leg ratio 25%
**ไม่มี avgWeight → capacity = 0** และ flag `missingAvgWeight` (Code ระบุชัดว่าไม่ใช้ค่า fallback)
By-products default (hardcode): 111119187 กระดูก 20.6%, 111119118 หนัง 2.8%, 111119140 เศษ BL 0.4%, 111118201 เอ็น 0.8% — ถูกแทนด้วย by-product จาก Flow Board ถ้ามี

### W7. Lock แผน MPS
- **Date lock** (`POST /mps/:part/lock-date`) → `mps_date_locks`; **Transaction lock** (`.../transactions/:id/lock`, `batch-lock-transactions`) → `isLocked`, `lockedAt`, `lockedBy`
- กฎ [ยืนยัน]: Auto-generate ไม่ลบ/ไม่ใช้ RM ของวันที่ล็อก; `saveDailyProductionPlan` ปฏิเสธการแก้วันที่ล็อก และแถวล็อกที่ qty/size เปลี่ยน; `clearPlans` ข้ามวันที่ล็อก; `clearSupply` ตรวจ transaction ล็อกในช่วง

### W8. แก้แผนรายวันด้วยมือ (MPS calendar)
`POST /demand-planning/:part/daily-plans` → upsert `mps_production_transactions` (key: part+date+SO+line+item+splitIndex) และลบแถว qty ≤ 0 ที่ไม่ล็อก **ของทั้ง Part** (ไม่จำกัดช่วงวัน)

### W9. DPS — แผนรายวันระดับ Sublot
ไฟล์: [dps.service.ts](backend/src/modules/dps/dps.service.ts)
1. เลือกวัน → Supply modal (`getMpsSupply`) **[ยืนยันโดยผู้ใช้ 2026-11-24, แก้แล้ว]**:
   - **Part หลัก** (Board มี MAIN node เช่น BIL): `daily_chicken_receiving` ตาม `receiveDate` (แผนไก่เข้า Daily) รวมตาม sublot → `RM = น้ำหนักไก่ × MAIN yield% × PART yield%` (สูตรเดียวกับ MPS)
   - **Part ลูก** (Sub-board เช่น BL): ไม่ได้มาจากไก่เป็นโดยตรง แต่มาจาก **RM ที่เหลือใน DPS ของ Part แม่** ต่อ sublot (`supply − RM ที่ product ของแม่ใช้ ± RM transfer`) × input split → คำนวณ Toridas ระดับวัน → แบ่ง boneless output กลับให้แต่ละ sublot ตามสัดส่วน (ต้องสร้าง Supply/Allocation DPS ของ Part แม่ก่อน; EXT sublot ของแม่ไม่นับ)
   - `avgWeight` = น้ำหนักไก่เฉลี่ย (ใช้หา Weight Distribution), `supplyWeight`/`totalWeight` = RM ของ Part
   - External RM ของ Part เพิ่มเป็น sublot `EXT-...`
2. Demand modal: MPS transactions ของวันนั้น รวมตาม SO+Item
3. บันทึก Supply → `dps_supplies`; Demand ต่อ sublot → `dps_demand_transactions` (ลบของ sublot เดิมแล้วสร้างใหม่)
4. FE กระจาย sublot เป็น RM size ด้วย Weight Distribution matrix เดียวกับ MPS ([SublotWeightDistribution.tsx](frontend/src/features/planning/components/dps/SublotWeightDistribution.tsx))
5. RM Transfer IN/OUT ระหว่าง sublot/ปลายทาง → `dps_rm_transfers`; Location = PROCESS node ใน Flow Board
- **[รอยืนยัน]**: DPS ไม่ได้เขียนกลับไป MPS — ความสัมพันธ์ "แผนรายวันจริง" vs MPS ยังไม่ชัด

### W10. Manpower Planning
ไฟล์: [manpower.service.ts](backend/src/modules/manpower/manpower.service.ts) — Role แต่ละ Part มี `calculationType`:
| Type | สูตร [ยืนยัน] |
|---|---|
| `VARIABLE` (คนตัดแต่ง) | `ceil( Σ(plannedQty ÷ manSpeed) ÷ workingHoursPerShift )`; manSpeed จาก ProductSpec ไม่มีใช้ `standardSpeedKgHr` ของ Role; ไม่มีแผน = 0 |
| `MACHINE` | ถ้าเครื่อง (ตาม `machineType`) active ในวันนั้น: `ceil(baseWorkers × shifts)`; base = weeklyDefaults[วัน] → (TORIDAS) `toridas_workers_per_line × lines` → `defaultWorkers` |
| `FIXED_OVERRIDE` | weeklyDefaults[วัน] × shifts ถ้ามี; ไม่งั้นวันไม่มีผลิต = 0; มีผลิต = `round(defaultWorkers × shifts)` |
- Override รายวัน → `daily_manpower_records` (`isOverridden`), Actual (present/OT/absent/borrowed/loaned/output) → `actual_manpower_records` ต่อกะ
- Part ใหม่ที่ยังไม่มี Role → **seed Role default อัตโนมัติ** (`seedDefaultRoles`)

### W11. Machine Capacity
ไฟล์: [machine-capacity.service.ts](backend/src/modules/machine-capacity/machine-capacity.service.ts)
```
availableHours = shifts × workingHoursPerShift × machinesCount   (shifts จาก weeklyDefaults[วัน])
ICUT      : requiredHours = Σ(I-Cut item qty ÷ iCutSpeed)
TORIDAS   : ใช้ calculateToridasCapacity(supply ของ Part, avgWeight) → load = toridasInputKg,
            shifts = shiftsNeeded, requiredHours = utilization% × availableHours
            (ไม่มี supply: load = Σplan ÷ 0.8, speed default 2100)
BELT_GATE : load = Σplan ของ Part, speed default 1800 kg/h × count
อื่น ๆ    : load = Σplan, speed default 1000 kg/h × count
utilization% = requiredHours ÷ availableHours × 100
```
Override (shifts/availableHours/plannedLoadKg) → `daily_machine_records`; Actual + downtime 5 ประเภท → `actual_machine_records`

---

### W12. Machine Sizing (Belt Gate) → ProductSpec
[ยืนยัน] [machine-sizing.service.ts](backend/src/modules/master-data/machine-sizing/machine-sizing.service.ts): กฎ sizing ต่อ เครื่อง+Part เก็บเป็น JSON ใน `system_settings` (key ต่อ machineId/part, mapping Excel ที่ `sizing_rule_excel_mapping`) และเมื่อบันทึก **จะเขียนทับ `ProductSpec.rmSizesJson` / yield ของ Item ในกลุ่ม** → ส่งผลต่อ MPS Auto-generate โดยตรง (หน้า `/product-spec` และ `/machine` แก้ข้อมูลชุดเดียวกัน)

---

## 4. Business Rules สรุป (ยืนยันจาก Code)

| # | กฎ | ที่อยู่ |
|---|---|---|
| R1 | SO ที่ `CLOSED`/`CANCELLED` ไม่นำมาวางแผน | demand-planning, autoGeneratePlan |
| R2 | MPS วางแผนเฉพาะ Order ที่ถูกเลือก (มีใน `demand_plan_lines`) | autoGeneratePlan |
| R3 | Backlog (ship date ก่อนเดือน/ช่วง และยังผลิตไม่ครบ) ได้ลำดับก่อน | ทั้งสองที่ |
| R4 | Product วางก่อน Co-product ก่อน By-product; Co/By ผลิตได้ไม่เกิน pool ที่ Product สร้าง | autoGeneratePlan |
| R5 | ผลิตในหน้าต่าง Lead time [ship − max, ship − min] (default 3/1 วัน) | autoGeneratePlan |
| R6 | External RM ใช้ได้เฉพาะ Item `isExternalRm = true` (Product Spec) แผน MPS ทุกรายการระบุ `rmSource` INTERNAL/EXTERNAL; Internal กับ External เป็นกอง RM แยกกัน ใช้แทนกันไม่ได้; แผน EXTERNAL ไม่หัก RM ของไก่ (รวมถึงการคำนวณ Toridas BIL→BL) | autoGeneratePlan, saveDailyProductionPlan, MPS calendar |
| R7 | ปริมาณผลิตปัดลงเป็นจำนวนเต็มของ `erpConversionRate` (secondary UOM) | autoGeneratePlan |
| R8 | วันที่/แถวที่ล็อกห้ามแก้และ Auto-generate ไม่แตะ | mps, demand-planning |
| R9 | RM ที่ใช้ = qty ÷ yield% (yield ต่อ RM size ถ้ากำหนด) | ทั้ง FE/BE |
| R10 | วันอาทิตย์ไม่ผลิต (ใช้ในการตัดสินวันนอกเดือน) — วันในเดือนดูจาก supply > 0 | autoGeneratePlan |
| R11 | ไม่มีน้ำหนักไก่เฉลี่ย → Toridas capacity = 0 (ไม่เดา) | toridasCapacity |
| R12 | Manual/Excel order: grade default `A`, UOM `KG`, status `BOOKED` | demand-planning |

## 5. รอยืนยันจากฝ่ายธุรกิจ

1. ~~ความหมายของ Part~~ → **ตอบแล้ว**: BL เป็น Sub ของ BIL แยกเป็น Part เพื่อใช้ Module ได้ (ดูตาราง Domain Concepts) · ยังรอ: รายการ Part ทั้งหมด
2. ทำไม Supply ของ MPS ใช้ Weekly ก่อน Monthly (DPS ใช้แผนไก่เข้า Daily ตาม `receiveDate` — ยืนยันแล้ว)
3. **Lead time → ตอบแล้ว**: ผู้ใช้ตั้งค่า `leadMinDays`/`leadMaxDays` ใน Product Spec รายสินค้า — ค่า 1/3 ใน Code เป็นเพียง fallback เมื่อ Spec ว่าง (ควรตรวจว่ามีสินค้าใดยังไม่ได้ตั้งค่า) · ยังรอ: Toridas, I-Cut 2×9.25×2 (ปรับได้ใน Settings → Capacity), backlog 35 วัน, lookback 45 วัน (hardcode)
4. Customer grade fallback = `Z` (ต่ำสุด) แต่ Manual order = `A` (สูงสุด) — ตั้งใจหรือไม่
5. Belt Gate ใน Code มีคำอธิบาย "อกไก่สดคัดขนาด" (อก) แต่คิด load จาก Part ของเครื่อง — ใช้กับ Part ใด
6. ตาราง `chicken_yields` (Yield ต่อ Part) **ไม่ถูกใช้ในการคำนวณ Supply** (Supply ใช้ yield จาก Flow Board) — ต้องการให้ใช้หรือไม่
7. DPS ควรย้อนกลับไปปรับ MPS หรือไม่ → **มีข้อเสนอแล้ว (ยังไม่ตัดสินใจ)**: ไม่เขียนทับ MPS โดยตรง แต่ (a) DPS ที่ยืนยันแล้ว → ล็อกวันใน MPS, (b) แสดงส่วนต่าง DPS vs MPS, (c) ใช้ยอด DPS ที่ยืนยันของวันที่ผ่านไปแล้วคำนวณ remaining/backlog แทนยอดแผน MPS — **ผู้ใช้ให้เลื่อนไว้ทำเป็นส่วนเสริมช่วงท้ายโปรเจกต์ (2026-11-24) ห้ามเริ่มทำจนกว่าจะสั่ง**
8. `chicken_yields` และตาราง Legacy (7 ตาราง) — ผู้ใช้ไม่ทราบที่มา; ยังไม่ตัดสินใจว่าจะใช้หรือลบ
