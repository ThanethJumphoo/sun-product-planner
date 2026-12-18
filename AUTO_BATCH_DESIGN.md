# AUTO_BATCH_DESIGN — Auto Create Batch (DPS → Oracle EBS)

> วิเคราะห์จากโปรเจกต์เก่า `sun-planner` และออกแบบใหม่ให้เข้ากับ `sun-product-planner`
> แท็ก: **[ยืนยัน]** = เห็นจากโค้ด · **[อนุมาน]** = ตีความจากโค้ด · **[รอยืนยัน]** = ต้องถามเจ้าของงาน/ทีม ERP
> วันที่: 2026-11-25 · สถานะ: **implement แล้ว** (ยังไม่ได้ทดสอบกับ Oracle จริง) — ดูหัวข้อ 5

---

## 1. ระบบเก่าทำงานอย่างไร

### 1.1 ไฟล์ที่เกี่ยวข้อง (ระบบเก่า)
| ไฟล์ | หน้าที่ |
|---|---|
| `backend/src/oracle-integration.service.ts` (`getRecipesByItemCode`, `createAutoBatch`, `getBatchLogs`) | ดึง Recipe, ส่ง Batch, อ่าน Log |
| `backend/src/scripts/auto-batch-plsql.ts` | PL/SQL block ที่เรียก `GME_API_PUB.CREATE_BATCH` |
| `backend/src/dps-auto-batch-log.entity.ts` | ตาราง `dps_auto_batch_logs` (SQL ฝั่งเรา) |
| `backend/src/erp-integration.controller.ts` | `GET /api/erp/recipes/:itemCode`, `POST /api/erp/batch-auto`, `GET /api/erp/batch-logs/:partId/:planDate` |
| `backend/src/dps.controller.ts` (~L318) | Export Excel ของ DPS แสดงเลข Batch ต่อ Item |
| `frontend/src/pages/DPSPlan.tsx` (~L185–346, L2184–2327), `BlDpsPlan.tsx` | การ์ด "Batch Auto" ในหน้า DPS |

### 1.2 Flow [ยืนยัน]
```
หน้า DPS (ต่อวัน) ─ การ์ดต่อ Item ของ Order วันนั้น
  1. กด "Find Recipes"  → GET /api/erp/recipes/:itemCode
       Oracle: GMD_RECIPES ⨝ FM_FORM_MST ⨝ FM_MATL_DTL
               WHERE OWNER_ORGANIZATION_ID = 122 AND RECIPE_STATUS = 700
                 AND FORMULA_STATUS = 700 AND FDTL.INVENTORY_ITEM_ID = :itemId
  2. เลือก Recipe No → Version → กด Confirm (เก็บใน state ของ browser เท่านั้น)
  3. กด "Send to Batch Auto" → modal เลือก Item → POST /api/erp/batch-auto
       { recipes:[{recipeNo, recipeVersion, itemCode}], partId, planDate }

Backend createAutoBatch
  a. ตั้งชื่อ BATCH_NAME = DPS-<PART>-<YYYYMMDD>-<NN>
       NN = MAX(BATCH_NAME) ใน SG_GME_BATCH_INF ของ prefix เดียวกัน + 1
  b. INSERT SG_GME_BATCH_INF (RECIPE_NO, RECIPE_VERSION, FLAG='N', BATCH_NAME)
       — ตัด Recipe ซ้ำ (1 Recipe = 1 แถว แม้หลาย Item) → COMMIT
  c. รัน PL/SQL: วนแถว FLAG='N' ของ BATCH_NAME นี้
       FND_GLOBAL.APPS_INITIALIZE(user 1228, resp 51637, appl 552)
       GME_API_PUB.CREATE_BATCH(org 'PRD', batch size 100 KG, mode RECIPE,
           plan start = planDate, complete/due = planDate + PROMISEDAY (SG_GME_BATCH_DAY ตาม Routing, ค่าเริ่มต้น 3 วัน),
           ATTRIBUTE1='INTERFACE', ATTRIBUTE2=BATCH_NAME)
       สำเร็จ → FLAG='Y'  |  ล้มเหลว → FLAG='E', ERROR_MSG
  d. อ่าน BATCH_NO จาก GME_BATCH_HEADER (ATTRIBUTE2 = BATCH_NAME) + แถวที่ FLAG='E'
  e. บันทึก dps_auto_batch_logs ต่อ Item (สถานะ SUCCESS/ERROR/PENDING, batchNo, errorMsg)
หน้า DPS แสดง "Batch Created" + Batch No ต่อ Item และ Export Excel ใส่ Batch No
```

### 1.3 ปัญหาในระบบเก่าที่ไม่ควรยกมา
| # | ปัญหา | ระดับ |
|---|---|---|
| P1 | **Batch size ตายตัว 100 KG** (`L_BATCH_SIZE := 100`) ไม่ได้ใช้ Plan Qty ของ DPS เลย [ยืนยัน] — ตั้งใจให้ไปแก้ใน EBS ภายหลังหรือไม่ [รอยืนยัน] | สูง |
| P2 | Query Recipe ไม่กรอง `FM_MATL_DTL.LINE_TYPE` → อาจได้ Recipe ที่ Item เป็น **วัตถุดิบ** ไม่ใช่ผลผลิต [อนุมาน] | สูง |
| P3 | Cursor ใน PL/SQL กรอง `PREFERENCE='1'`, `RECIPE_USE='0'`, `END_DATE IS NULL` — Recipe ที่ไม่มี Validity Rule แบบนี้ **ถูกข้ามเงียบๆ** แถวค้าง FLAG='N' สถานะเป็น PENDING ตลอด ไม่มี error [ยืนยัน] | สูง |
| P4 | เลขลำดับ Batch Name ใช้ `MAX()+1` ไม่มี lock → กดพร้อมกัน 2 คนได้ชื่อซ้ำ [อนุมาน] | กลาง |
| P5 | ค่า ERP ฝังในโค้ด: user 1228, resp 51637/552, org `PRD`, owner org 122 [ยืนยัน] | กลาง |
| P6 | Recipe ที่เลือก/Confirm อยู่ใน browser — refresh แล้วหาย ต้องเลือกใหม่ทุกวัน [ยืนยัน] | กลาง |
| P7 | ไม่มีกันส่งซ้ำ — กดส่ง Item เดิมซ้ำได้ → Batch ซ้ำใน EBS [ยืนยัน] | สูง |
| P8 | Endpoint ไม่มีสิทธิ์/Auth และไม่มีบันทึกว่าใครส่ง (`created_by` ว่าง) [ยืนยัน] | สูง |
| P9 | `retcode/errbuf` เก็บเฉพาะ error ล่าสุด; จับคู่ผลด้วย Recipe No อย่างเดียว [ยืนยัน] | ต่ำ |
| P10 | หน้าเก่าซ่อน Order id `211113001`, `L-9999992` แบบ hard-code [ยืนยัน] | ต่ำ |

---

## 2. ออกแบบใหม่สำหรับ sun-product-planner

### 2.1 หลักการ
- ใช้ **กลไกเดิมฝั่ง Oracle** (`SG_GME_BATCH_INF` + `GME_API_PUB.CREATE_BATCH`) เพราะใช้งานจริงแล้ว — เปลี่ยนเฉพาะฝั่งเรา
- ยอดผลิตมาจาก **DPS allocation ที่บันทึกแล้ว** (`dps_demand_transactions`, sublot ≠ GLOBAL) ไม่ใช่ข้อมูลบนหน้าจอที่ยังไม่บันทึก
- ทุกการส่งมี **ประวัติ คนส่ง และกันส่งซ้ำ**
- ค่า ERP ทั้งหมดอยู่ใน **System Settings** และมีสวิตช์เปิด/ปิดฟีเจอร์

### 2.2 ข้อมูล (SQL Server — ตารางใหม่)
```prisma
model DpsBatchRequest {              // 1 ครั้งที่กดส่ง
  id         String   @id @default(uuid())
  partName   String   @map("part_name") @db.NVarChar(100)
  planDate   DateTime @map("plan_date") @db.Date
  batchName  String   @unique @map("batch_name") @db.NVarChar(100) // DPS-<PART>-<YYYYMMDD>-<NN>
  status     String   @db.NVarChar(20)   // SENDING | DONE | PARTIAL | FAILED
  retcode    String?  @db.NVarChar(10)
  errbuf     String?  @db.NVarChar(Max)
  requestedBy Int?    @map("requested_by")
  createdAt  DateTime @default(now()) @map("created_at")
  updatedAt  DateTime @updatedAt @map("updated_at")
  lines      DpsBatchRequestLine[]
  @@index([partName, planDate])
  @@map("dps_batch_requests")
}

model DpsBatchRequestLine {          // 1 Item ในการส่ง
  id            String  @id @default(uuid())
  requestId     String  @map("request_id")
  itemCode      String  @map("item_code") @db.NVarChar(50)
  itemName      String? @map("item_name") @db.NVarChar(255)
  plannedQty    Decimal @map("planned_qty") @db.Decimal(15, 2)   // ยอดจาก DPS ตอนส่ง (ข้อมูลอ้างอิงเท่านั้น)
  recipeNo      String  @map("recipe_no") @db.NVarChar(50)
  recipeVersion String  @map("recipe_version") @db.NVarChar(10)
  status        String  @db.NVarChar(20)   // PENDING | SUCCESS | ERROR
  batchNo       String? @map("batch_no") @db.NVarChar(50)
  errorMsg      String? @map("error_msg") @db.NVarChar(Max)
  request       DpsBatchRequest @relation(fields: [requestId], references: [id], onDelete: Cascade)
  @@index([requestId])
  @@map("dps_batch_request_lines")
}
```
+ เพิ่มใน `ProductSpec`: `defaultRecipeNo`, `defaultRecipeVersion` — จำ Recipe ที่ใช้ล่าสุดของ Item (แก้ P6)

### 2.3 System Settings (category `ERP_BATCH`) — แก้ P5
| key | ค่าเดิมในโค้ดเก่า |
|---|---|
| `erp_batch_enabled` | — (ใหม่, ค่าเริ่มต้น `false`) |
| `erp_batch_user_id` | 1228 |
| `erp_batch_resp_id` / `erp_batch_resp_appl_id` | 51637 / 552 |
| `erp_batch_org_code` | PRD |
| `erp_recipe_owner_org_id` | 122 |

### 2.4 Backend
**OracleService** — เพิ่ม `withTransaction(fn)` ให้หลายคำสั่งใช้ connection เดียวและ commit/rollback ได้
(`executeQuery` ปัจจุบันไม่ commit จึงใช้ INSERT ไม่ได้) [ยืนยัน]

**Module ใหม่ `dps-batch`** (ใช้ OracleService + DPS data)
| Endpoint | สิทธิ์ | หน้าที่ |
|---|---|---|
| `GET /api/v1/dps/:part/batch/candidates?date=` | DPS.VIEW | Item ของวันนั้นจาก DPS allocation (รวมทุก sublot, เฉพาะ product) + ยอด + Recipe เริ่มต้น + สถานะ Batch ล่าสุด |
| `GET /api/v1/erp/recipes/:itemCode` | DPS.VIEW | Recipe ที่ Item เป็น **ผลผลิต** (`LINE_TYPE = 1`) และมี Validity Rule ที่ใช้ได้ (แก้ P2, P3 ล่วงหน้า) |
| `POST /api/v1/dps/:part/batch?date=` | **DPS_BATCH.CREATE** (ใหม่) | ส่ง Batch (ด้านล่าง) |
| `GET /api/v1/dps/:part/batch?date=` | DPS.VIEW | ประวัติการส่งของวัน |

**ขั้นตอน POST**
1. ตรวจ: ฟีเจอร์เปิดอยู่, วันที่ถูกต้อง, ทุก Item มีใน DPS ของวันนั้น, มี Recipe
2. **กันส่งซ้ำ (P7):** Item ที่มี line สถานะ SUCCESS ของ part+วันเดียวกันแล้ว → ปฏิเสธ (ยกเว้นส่ง `force: true` พร้อมเหตุผล — ใช้กรณียกเลิก Batch ใน EBS แล้ว)
3. **ตั้งชื่อ Batch (P4):** สร้าง `DpsBatchRequest` ใน SQL Server ใน transaction (unique `batchName`) — ลำดับ = max(ฝั่งเรา, ฝั่ง Oracle)+1, ถ้าชนให้ลองใหม่
4. Oracle transaction: INSERT `SG_GME_BATCH_INF` → COMMIT → รัน PL/SQL (ค่าจาก Settings)
5. อ่านผล: BATCH_NO จาก `GME_BATCH_HEADER.ATTRIBUTE2`, แถว FLAG='E' → ERROR,
   **แถวที่ยัง FLAG='N' → ERROR "ไม่พบ Recipe Validity Rule (Preference 1) ที่ใช้งานได้"** (แก้ P3)
6. อัปเดต line + request (DONE / PARTIAL / FAILED), `requestedBy` = ผู้ใช้ (แก้ P8)
7. Recipe ที่ส่งสำเร็จ → บันทึกเป็น `defaultRecipe` ของ Item

PL/SQL ย้ายไปไฟล์ `backend/src/modules/dps-batch/sql/create-batch.plsql.ts` และรับ `user/resp/org/batch size` เป็น bind แทนค่าฝัง

### 2.5 Frontend (หน้า DPS)
- การ์ด/แท็บใหม่ **"Auto Create Batch"** ใต้ Production Allocation
- ตาราง 1 แถวต่อ Item: Item · Description · ยอดจาก DPS (kg) · Recipe No ▾ · Version ▾ (เติมจาก default อัตโนมัติ) · สถานะ/Batch No · ☐ เลือก
- ปุ่ม **"ส่งสร้าง Batch ใน ERP"** → modal สรุป (วันที่, Batch size, Item, Recipe) → ยืนยัน → แสดงผลต่อแถว
- ประวัติการส่งของวัน (ใครส่ง เวลา ผล)
- ซ่อนปุ่มส่งถ้าไม่มี `DPS_BATCH.CREATE` หรือ `erp_batch_enabled = false`
- เตือน/บล็อกถ้า DPS ยังมีการแก้ไขที่ไม่ได้บันทึก หรือแถบ "MPS เปลี่ยน" กำลังแสดง
- (ทำต่อได้) แสดง Batch No ใน Export ของ DPS แบบระบบเก่า

### 2.6 ความเสี่ยง
- **ฟีเจอร์นี้เขียนข้อมูลลง ERP จริง** (`.env` ชี้ `ORACLE_DB_SERVICE=PROD`) และ Batch ที่สร้างแล้วต้องยกเลิกใน EBS เอง → ต้องทดสอบกับ EBS test instance ก่อน และเปิดใช้ด้วย `erp_batch_enabled`
- User ที่ใช้ต่อ Oracle ต้องมีสิทธิ์ INSERT `SG_GME_BATCH_INF` และ EXECUTE `GME_API_PUB` [รอยืนยัน]
- Org ของ Item Master ในระบบใหม่ใช้ `erp_org_id` (ค่าเริ่มต้น 82) แต่ Recipe ใช้ owner org 122 — ต้องยืนยันว่า `erp_item_id` ใช้ข้าม org ได้ [รอยืนยัน]

---

## 3. คำถามที่ต้องตอบก่อนเริ่มทำ
| # | คำถาม | ผลต่อการออกแบบ |
|---|---|---|
| Q1 | Batch size ควรเป็น **100 KG ตายตัวแบบเดิม** หรือ **ยอดจาก DPS** | ถ้าใช้ยอด DPS ต้องเพิ่มคอลัมน์ qty ใน `SG_GME_BATCH_INF` และแก้ PL/SQL (ฝั่ง ERP) |
| Q2 | 1 Batch ต่อ Item ต่อ **วัน** หรือต่อ **Sublot** | ต่อวัน = รวมทุก sublot (แบบเดิม) |
| Q3 | Item หลายตัวที่ใช้ Recipe เดียวกัน → สร้าง **Batch เดียว** แบบเดิมถูกต้องไหม (Recipe เดียวออกหลายผลผลิต) | ถ้าใช่ ยอด Batch = ผลรวมหรือค่าของ Item หลัก |
| Q4 | มี **EBS test instance** ให้ทดสอบไหม | ถ้าไม่มี ต้องทดสอบบน PROD ด้วย Item/วันที่ทดลองและยกเลิก Batch เอง |
| Q5 | ใครมีสิทธิ์ส่ง (Role ไหนได้ `DPS_BATCH.CREATE`) | ตั้งค่าใน IAM |
| Q6 | Co-product / By-product ต้องสร้าง Batch ด้วยไหม | ค่าเริ่มต้นออกแบบไว้เฉพาะ product |
| Q7 | Part BL (Toridas) ใช้ Auto Batch เหมือน BIL ไหม (ระบบเก่ามี log ของ `bl`) | ถ้าใช่ ใช้ flow เดียวกันได้ |

## 4. ขอบเขตงานโดยประมาณ
| ส่วน | งาน |
|---|---|
| DB | 2 ตารางใหม่ + 2 ฟิลด์ใน product_specs + manual migration SQL + settings `ERP_BATCH` + permission `DPS_BATCH.CREATE` |
| Backend | `OracleService.withTransaction`, module `dps-batch` (4 endpoints), PL/SQL แบบ parameter, unit test (mock Oracle) |
| Frontend | การ์ด Auto Create Batch, modal ยืนยัน, ประวัติ, หน้า Settings ERP_BATCH |
| ทดสอบ | บน EBS test instance (หรือ PROD แบบควบคุม) |

---

## 5. การตัดสินใจ (ผู้ใช้ตอบ 2026-11-25) และสิ่งที่ทำแล้ว
| # | คำตอบ | ผลในระบบ |
|---|---|---|
| Q1 | ไม่ต้องกำหนด Batch size — ระบบมีหน้าที่แค่เปิด Batch, หน้างานกรอกจำนวนเอง | ไม่ส่งจำนวน; PL/SQL ยังใส่ 100 KG เป็นค่าที่ API บังคับ (แบบเดิม) |
| Q2 | 1 สินค้า = 1 Batch ต่อวัน (รวมทุก Sublot) ห้ามเปิดซ้ำ | กันซ้ำในระบบ (สถานะ SUCCESS/PENDING); ส่งใหม่ได้เฉพาะรายการที่ ERROR |
| Q3 | สินค้าที่ใช้ Recipe เดียวกัน → Batch เดียว | ส่ง 1 แถวต่อ Recipe; ถ้า Recipe นั้นเปิด Batch แล้ววันนี้ สินค้าใหม่ใช้ Batch เดิม (ไม่เรียก Oracle) |
| Q4 | ไม่มี EBS test instance | ทดสอบบน PROD โดยตรง — มีสวิตช์ `erp_batch_enabled` ไว้ปิด |
| Q5 | ทุกคนเปิดได้ไปก่อน | Endpoint ใช้ `DPS.VIEW`; เพิ่ม `DPS_BATCH.CREATE` ใน catalog ไว้แล้ว เปลี่ยนที่ `BATCH_CREATE_PERMISSION` ใน controller |
| Q6 | เฉพาะ Product | Co-/By-product ไม่แสดงในรายการ |
| Q7 | BL ใช้แบบเดียวกับ BIL | การ์ดอยู่ในหน้า DPS ของทุก Part |

**ไฟล์ที่ทำ**
- Backend: `src/modules/dps-batch/` (service, controller, module, `create-batch.plsql.ts`, spec 7 tests), `OracleService.withConnection`, `permission-catalog.ts`
- DB: `prisma/schema.prisma` + `prisma/manual-migrations/2026-11-25_dps_auto_batch.sql`
- Frontend: `features/planning/components/dps/DpsAutoBatch.tsx` (การ์ดในหน้า DPS), `settings/components/ErpBatchSettings.tsx` (แท็บ ERP)
- Endpoint: `GET /api/v1/dps/:part/batch/candidates|recipes`, `GET/POST /api/v1/dps/:part/batch`, `POST /api/v1/dps/:part/batch/:requestId/refresh`

**ยังต้องยืนยันตอนทดสอบจริง**
- ผลของการกรอง `LINE_TYPE = 1` (ถ้า Item ไม่ใช่ผลผลิตใน Recipe ใดเลย ระบบจะแสดง Recipe อื่นพร้อมคำเตือน)
- Oracle user ของระบบมีสิทธิ์ INSERT `SG_GME_BATCH_INF` / EXECUTE `GME_API_PUB`
- `erp_item_id` ของ Item Master (org 82) ใช้ค้น Recipe owner org 122 ได้


### 5.x เพิ่มเติม (2026-11-25)
- **Oracle connection ตั้งค่าได้จากหน้าจอ**: Settings → ERP Integration → "Oracle EBS Connection" (`GET/PUT /api/v1/oracle/connection`, `POST .../test`)
  - ค่าที่ไม่ได้บันทึกจะใช้ `ORACLE_DB_*` ใน `.env` (ค่าเดิม) — badge "From .env" / "Saved"
  - บันทึก = ทดสอบเชื่อมต่อก่อน สำเร็จจึงเก็บลง `system_settings` (`oracle_db_*`, category ORACLE_DB) และสลับ pool ทันทีไม่ต้อง restart
  - Password เข้ารหัส AES-256-GCM ด้วย `SETTINGS_ENCRYPTION_KEY` (ถ้าไม่มีใช้ `JWT_SECRET`) — ถ้าเปลี่ยน key จะถอดไม่ได้และกลับไปใช้ `ORACLE_DB_PASS`
  - `GET /api/v1/system-settings` ไม่คืนค่า `oracle_db_*` และห้ามแก้ผ่าน endpoint ทั่วไป
  - ปุ่ม Test ตรวจสิทธิ์ SG_GME_BATCH_INF / GME_BATCH_HEADER / GMD_RECIPES / GME_API_PUB
- **Org 82 vs 122**: 82 = Master org, 122 = org ผลิต (เจ้าของ Recipe). `INVENTORY_ITEM_ID` ใน EBS เป็นค่าเดียวกันทุก org จึงใช้ id จาก Item Master (org 82) ค้นใน FM_MATL_DTL ของ org 122 ได้ตรง ไม่ต้องแปลง
