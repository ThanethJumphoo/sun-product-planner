# DEVELOPMENT_STATUS — Sun Product Planner

> ประเมินจาก Source Code (ไม่ได้รัน test/ระบบจริง) ณ 2026-11-24
> สถานะ: ✅ เสร็จ (ใช้งานได้ครบ flow) · 🟡 อยู่ระหว่างพัฒนา/บางส่วน · ⬜ ยังไม่พัฒนา · 🔴 พบข้อผิดพลาด/ข้อจำกัด · ❔ ยืนยันไม่ได้

---

## 1. สถานะ Repository (สำคัญ)

**[ยืนยัน] Working tree มีงานจำนวนมากที่ยังไม่ commit** (`git status`):
- Staged delete: `backend/.env`, `backend/.env.production`, `backend/dist/**` (กำลังเอาไฟล์ลับ/ไฟล์ build ออกจาก git)
- Modified: แทบทุก controller/service ของ backend, `prisma/seed.ts`, `package.json`
- Untracked ใหม่: `.gitignore`, `.env.example`, Dockerfile ทั้งสองฝั่ง, `public.decorator.ts`, `all-exceptions.filter.ts`, `jwt-config.ts`, `permission-catalog.ts`, `topbar/` module, unit tests (`*.spec.ts`), FE `ChangePasswordModal`, `GlobalSearchBar`, `NotificationBell`, `UserMenuDropdown`
- [อนุมาน] AI ตัวก่อนกำลังทำ **Security hardening + Refactor IAM** ค้างไว้ — **ควรให้เจ้าของ Repo commit/ตรวจสอบก่อนเริ่มงานใหม่**
- ⚠️ ไฟล์ `.env` เคยถูก commit → secrets อยู่ใน git history แล้ว **ควร rotate รหัส Oracle/DB/JWT**
- Commit message ไม่สื่อความหมาย ("update project") — ใช้ประวัติ git ช่วยเข้าใจได้น้อย
- `scratch/` (ignored) มีสคริปต์ debug/แก้ข้อมูลกว่า 40 ไฟล์ (เช่น `fix_chicken_receiving.js`, `sync_oracle_statuses.js`, `reindex_demand_priorities.js`) → [อนุมาน] เคยมีการแก้ข้อมูลใน DB ด้วยมือ

---

## 2. สถานะราย Module

| Module | สถานะ | หลักฐาน / หมายเหตุ |
|---|---|---|
| Auth (JWT + refresh session) | ✅ | มี unit test; refresh token ใน HttpOnly cookie |
| IAM Users / Roles / Permissions | ✅ / 🟡 | CRUD + permission matrix ครบ; **Role/User scope ไม่ถูกบังคับใช้** ฝั่ง Backend |
| ERP Item Master sync | ✅ 🔴 | Cron + manual ใช้งานได้; Sync All อัปเดตเฉพาะ Item ที่มีอยู่แล้ว |
| ERP Sale Order sync | ✅ | Stream + chunk, delta sync |
| Chicken Receiving (M/W/D) | ✅ | CRUD + bulk + clear; route ไม่มี prefix `/api/v1` |
| Chicken Yields | 🟡 | CRUD สมบูรณ์ แต่ **ไม่อยู่ใน Sidebar และไม่ถูกใช้คำนวณ** |
| Product Spec | ✅ | ใช้ `@ts-ignore` กับ Prisma |
| Production Flow Simulator | ✅ | Board/Node/Edge, lock board, sub-board sync |
| Weight Distribution | ✅ | |
| Machine Sizing (Belt Gate) | ✅ | เก็บใน system_settings + เขียนทับ ProductSpec |
| Demand Planning | ✅ | Priority, backlog, manual/excel order |
| External RM Supply | ✅ | |
| **MPS** (supply, auto-generate, lock, Toridas/I-Cut, export) | ✅ 🔴 | ฟีเจอร์ครบ; มีจุดเสี่ยงหลายข้อ (ดูข้อ 3); unit test `autoGeneratePlan.spec.ts` ใหม่ยังไม่ commit |
| DPS (sublot) | ✅ 🟡 | ปรับปรุง 2026-11-24 (D1–D10): Supply คูณ Yield / Part ลูกมาจาก DPS ของ Part แม่ผ่าน Toridas, Auto Allocate ย้ายไป Backend ใช้กฎเดียวกับ MPS (`mps/utils/allocationRules.ts`) + นับ RM Transfer, ไม่บันทึกยอดที่ RM ไม่พอ, แยก lineNumber, เก็บ RM size เป็น id, แจ้งเตือนเมื่อ MPS เปลี่ยน — ต้องรัน `backend/prisma/manual-migrations/2026-11-24_dps_demand_line_number.sql`; ยังไม่เชื่อมกลับ MPS (เลื่อนไว้) |
| Manpower Planning | ✅ | Plan, override, actual, plan-vs-actual, weekly defaults |
| Machine Capacity | ✅ | Plan, override, actual + downtime, analytics; มีทั้ง route แบบ global และ `:partName` |
| System Settings | ✅ | ERP / Capacity / Simulator / UI tabs |
| Topbar (search / notifications) | 🟡 | ใหม่ ยังไม่ commit |
| **Dashboard `/`** | ⬜ | เป็นหน้า showcase ปุ่ม/การ์ด (placeholder) ไม่มีข้อมูลจริง |
| Legacy models (Product/Demand/Mps/ProductionOrder/Inventory/StockMovement/YieldRecord) | ⬜ | มีใน schema แต่ไม่มีโค้ดใช้ |
| Organization / Plant (multi-plant) | ⬜ | มีตารางแต่ไม่มีการใช้งาน |
| BullMQ / Redis queue | ⬜ | ติดตั้ง package แต่ไม่ได้ใช้ |
| Tests | 🟡 ❔ | มี unit spec 13 ไฟล์ + e2e 1 ไฟล์ (auth, guard, mps, autoGeneratePlan, flow-boards, flow-node-types, erp-item) — **ไม่ได้รันในการวิเคราะห์นี้**; ไม่มี test ฝั่ง Frontend |

TODO/FIXME: [ยืนยัน] **ไม่พบ** `TODO`/`FIXME` ใน `src`; พบเพียง `@ts-ignore` ใน [product-spec.service.ts](backend/src/modules/master-data/product-spec/product-spec.service.ts) และ `@deprecated KNOWN_ICUT_ITEM_CODES` ใน [icutCapacity.ts](backend/src/modules/mps/utils/icutCapacity.ts)

---

## 3. Known Issues (พบจาก Code — ยังไม่ได้ทดสอบยืนยัน)

| # | ระดับ | ปัญหา | ตำแหน่ง |
|---|---|---|---|
| K1 | สูง | **ตรรกะคำนวณ MPS Supply อยู่ฝั่ง Frontend** (`handleCreateSupply`) — Backend รับค่า kg มาเก็บโดยไม่ตรวจ; ผู้มีสิทธิ์ `MPS.EDIT` ส่งค่าอะไรก็ได้ | `frontend/.../mps/page.tsx` ~L921 |
| K2 | สูง | `saveMpsSupply` **ลบ supply ทุกวันในช่วง min–max ของ payload ที่ไม่อยู่ใน payload** — payload ไม่ครบ = ข้อมูลหาย | `mps.service.ts#saveMpsSupply` |
| K3 | สูง | `saveDailyProductionPlan` ลบแถว qty ≤ 0 (ไม่ล็อก) **ของทั้ง Part ไม่จำกัดวัน** | `demand-planning.service.ts` L1184 |
| K4 | กลาง | Excel import `overwriteExisting` ลบ EXCEL order ตาม ship date **ข้ามทุก Part** รวม MPS transactions | `batchImportExcelOrders` |
| K5 | กลาง | การหา Flow Board ใช้ชื่อแบบ fuzzy (`contains partName`, fallback `Master Production Flow`) — Part ชื่อซ้อนกัน (เช่น `BL` อยู่ใน `BIL`) อาจได้ Board ผิด | `autoGeneratePlan.ts` L136, MPS page L938 |
| K6 | กลาง | Timezone: ผสม `setHours` (local) / `setUTCHours` / `toISOString().split('T')` บน `@db.Date` → เสี่ยงวันเลื่อน ±1 ถ้า server ไม่ใช่ UTC | หลายจุด |
| K7 | กลาง | ไม่มี FK ระหว่าง SO ↔ demand ↔ MPS และ `partName` เป็น string อิสระ → ข้อมูลกำพร้าเมื่อลบ/เปลี่ยนชื่อ | schema |
| K8 | กลาง | Migration ไม่ครอบคลุม ~32 ตาราง — ติดตั้ง DB ใหม่ด้วย `migrate deploy` จะไม่ได้ตารางธุรกิจ | `prisma/migrations` |
| K9 | กลาง | Logic ซ้ำ: Toridas/I-Cut/yield/RM ถูกคำนวณทั้งใน FE (MPS page) และ BE (mps, machine-capacity, manpower); `frontend/.../mps/utils/autoGeneratePlan.ts` เป็น **dead code** (ไม่มีการ import) | |
| K10 | กลาง | ค่า default hardcode กระจายหลายที่ (I-Cut 500 kg/h, Toridas 1500 pcs/h, Belt 1800, generic 1000, Toridas fallback ÷0.8 / 2100, by-product item codes) — ไม่ตรงกันในบางจุด (เช่น override ใช้ default speed 500) | machine-capacity, toridasCapacity |
| K11 | ต่ำ | Sidebar ไม่ซ่อนเมนูตามสิทธิ์ → ผู้ใช้เห็นเมนูแล้วเจอ 403 | `Sidebar.tsx` |
| K12 | ต่ำ | `GET /system-settings`, `/search`, `/notifications/summary`, `/simulator/boards/menu` ไม่ต้องใช้สิทธิ์ใด (แค่ login) | controllers |
| K13 | ต่ำ | Controller จำนวนมากรับ `any`/array → ValidationPipe ไม่ได้ตรวจ | demand-planning, mps, dps |
| K14 | ต่ำ | Customer grade fallback `Z` แต่ Manual/Excel default `A` → Manual order ได้ priority สูงกว่าโดยปริยาย (รอยืนยันว่าเจตนา) | demand-planning |
| K15 | ต่ำ | `PermissionsGuard` กลืน error DB แล้ว fallback ไปใช้สิทธิ์ใน JWT (comment บอกว่าเพื่อ unit test) | permissions.guard.ts |
| K16 | ต่ำ | Manual SO number สุ่ม 3 หลัก → มีโอกาสชนกัน (จะได้ unique error) | `createManualOrder` |
| K17 | ต่ำ | Access token เก็บใน `localStorage` (เสี่ยง XSS) | `frontend/src/lib/api.ts` |
| K18 | ต่ำ | `docker-compose.yml` มีรหัส SA แบบ hardcode (dev) | |

---

## 4. Technical Debt

1. **Frontend page ขนาดใหญ่**: MPS page ~2,100 บรรทัด, DPS ~780 — logic, API call, state ปนกัน; โครงสร้าง `features/` ใช้เพียงบางส่วน
2. **Service ขนาดใหญ่**: manpower (~1,500), machine-capacity (~1,430), autoGeneratePlan (~1,350), mps (~1,320), demand-planning (~1,200)
3. Prisma ใช้แบบ singleton import (`lib/prisma.ts`) แทน DI → test ต้อง spyOn ตัวกลาง
4. ไม่มี response format มาตรฐาน (`res.data?.data || res.data`)
5. ระบุตัวตน Node type แบบ heuristic (`nodeTypeId === 1003 || 2004`, ชื่อมีคำว่า "machine"/"toridas"/"icut")
6. State store ซ้ำ: `src/store/auth.ts` (ใช้จริง) vs `src/stores/auth.store.ts` (ไม่มีการ import)
7. Dependency ไม่ได้ใช้: `bullmq`, `ioredis`; `@prisma/config` v7 กับ `prisma` v6 ต่างเวอร์ชัน
8. Cache เป็น in-memory (ไม่รองรับหลาย instance)
9. ไม่มี audit trail (createdBy/updatedBy ไม่ถูกเติมในตารางวางแผน, มีเฉพาะ `lockedBy`)

---

## 5. สิ่งที่ควรพัฒนาต่อ (ข้อเสนอ — ต้องยืนยันกับเจ้าของงานก่อน)

**ก่อนเริ่มงานใดๆ**
1. ให้เจ้าของ repo commit งานค้าง / ยืนยันว่าการเปลี่ยนแปลงที่ยังไม่ commit ใช้ได้, รัน `npm test` ฝั่ง backend
2. Rotate secrets ที่เคยหลุดใน git history
3. สร้าง migration baseline ให้ตรงกับ schema ปัจจุบัน (หรือยืนยันว่าใช้ `db push`)

**ความถูกต้องของข้อมูล**
4. ย้ายการคำนวณ Supply (K1) ไป Backend และแก้ K2/K3/K4 ให้จำกัดขอบเขตการลบ
5. ทำ Board lookup ให้ match ชื่อ Part แบบ exact (K5) และกำหนดมาตรฐานการจัดการวันที่ (K6)

**ฟีเจอร์ที่ยังขาด**
6. Dashboard จริง (KPI: supply vs demand, late orders, capacity utilization)
7. บังคับใช้ Role/User scope (ถ้าต้องการจำกัดตาม Part/Plant)
8. Sidebar กรองตามสิทธิ์
9. ตัดสินใจเรื่อง `chicken_yields` และตาราง Legacy (ใช้หรือลบ)

**ส่วนเสริม — เลื่อนไว้ทำช่วงท้าย (ตามที่ผู้ใช้สั่ง 2026-11-24)**
10. DPS ส่งผลกลับไปที่ MPS: (a) ล็อกวันใน MPS เมื่อ DPS ยืนยัน, (b) แสดงส่วนต่าง DPS vs MPS, (c) ใช้ยอด DPS ที่ยืนยันคำนวณ remaining/backlog — ต้องเพิ่ม `lineNumber` ใน `dps_demand_transactions` และสถานะ "ยืนยัน" ของ DPS ก่อน (รายละเอียดใน [BUSINESS_LOGIC.md](BUSINESS_LOGIC.md) หัวข้อ 5)

## 6. บันทึกการแก้ไข 2026-11-25

| หัวข้อ | สิ่งที่เปลี่ยน |
|---|---|
| External RM ใน MPS | แผนมี `rm_source` (INTERNAL/EXTERNAL); ปฏิทิน/Supply Summary/Generate modal แยก Internal กับ External; คอลัมน์ RM Type ในแผนรายวัน (เฉพาะสินค้า Allow External RM); Toridas BIL→BL ไม่หักแผน EXTERNAL; endpoint `GET /api/v1/mps/:part/external-supply` |
| บั๊ก Auto-generate | ไม่หัก RM ของแผนที่ไม่ล็อก (จะถูกสร้างใหม่) และไม่หักแผนล็อกซ้ำ — กดซ้ำได้ผลเท่าเดิม |
| E3 | `GET /api/v1/external-supply/record/:id/impact` + ยืนยันก่อนแก้/ลบ External RM ที่ MPS/DPS ใช้แล้ว |
| E4 | ชื่อ EXT sublot คงที่ (`EXT-<size>[-<supplier>]`, ซ้ำค่อยต่อ `#<id>`), อ่านชื่อเก่า `#n` ได้, Auto Allocate ข้าม/เตือน sublot ที่ External RM ต้นทางถูกลบ |
| E5 | Batch save ของ External RM ตรวจวันที่/Size/จำนวน และตรวจว่ารายการเป็นของ Part นั้น |
| E6 | บันทึกแผนเองแบบ EXTERNAL เกิน External RM ของวันนั้นไม่ได้ |
| DPS | ตรวจ input ทุก endpoint (`dps.validation.ts`); โหมดดูอย่างเดียวเมื่อไม่มี `DPS.EDIT`; encode partName ใน URL |
| สิทธิ์ | Login ส่ง `*` ให้ SUPER_ADMIN และ `usePermissions` ถือว่ามีทุกสิทธิ์ (ตรงกับ PermissionsGuard ฝั่ง server) |
| Flow board | เลือกบอร์ดด้วย `pickFlowBoardForPart` (ลำดับชัดเจน ไม่จับชื่อที่บังเอิญมีตัวอักษรซ้ำ) |
| Deploy | `start:prod` → `dist/src/main`; `backend/.npmrc` (legacy-peer-deps); `backend/ecosystem.config.js` |
| Migration | `prisma/manual-migrations/2026-11-25_mps_rm_source.sql` (ต้องรันก่อน deploy) |
| Auto Create Batch | การ์ดใน DPS เปิด Batch ใน Oracle EBS (รายละเอียด `AUTO_BATCH_DESIGN.md`); migration `2026-11-25_dps_auto_batch.sql` |
| Oracle connection | ตั้งค่าได้ที่ Settings → ERP Integration (fallback `.env`, password เข้ารหัส, Test ก่อน Save) |
| RM Transfer ข้ามวัน | ส่ง `Next Day` ได้เฉพาะ Sublot สุดท้าย; ไปเข้า Sublot แรกของ "วันผลิตถัดไป" (วันถัดไปที่มี Internal Supply) อัตโนมัติ; ถ้ามียอดอัตโนมัติ รายการ `Previous Day` ที่กรอกเองจะไม่ถูกนับ; ใช้ใน Auto Allocate, Toridas parent, Weight Distribution (`dps/rmTransferRules.ts`, `GET :part/transfers/cross-day`) |
| Auto Transfer เนื้อเหลือ | หลัง Auto Allocate (และปุ่ม "ส่งเนื้อเหลือไปวันถัดไป") ระบบสร้าง Transfer อัตโนมัติ: Sublot อื่น → Sublot สุดท้าย → `Next Day`; เฉพาะ Internal RM; กันส่วนที่ Part ลูก (Toridas) ใช้ก่อน; แถว Auto (`is_auto_leftover`) อ่านอย่างเดียว ถูกสร้างใหม่เมื่อบันทึก Allocation/Transfer ของวันนั้น; Clear All Allocation ล้าง Auto ด้วย; migration `2026-11-25_dps_rm_transfer_auto.sql` |
| DPS Generated Outputs | Toridas by-products แยกตาม Sublot จาก DPS (`GET :part/toridas-outputs`) แทนยอดทั้งวันจาก MPS ที่เคยแสดงซ้ำทุก Sublot; ใช้ได้กับทุก Part แม่ที่มี Toridas (ไม่ hard-code BIL) — หน้า MPS ยังใช้ยอดรายวันเหมือนเดิม |
| Co/By-product ตาม Product Spec | % และ Item ของ RM co/by ตั้งได้รายสินค้า main ในหน้า Product Spec (แยกตาม Process/เครื่อง) ค่าที่ไม่แก้ใช้ตาม Flow Board อัตโนมัติ (`product_output_rules`, `outputRules.ts`) — ใช้ใน MPS Generate, DPS Auto Allocate (co/by จำกัดตาม pool ต่อ sublot) และ Generated Outputs; เครื่องที่ไม่มี main ใต้เครื่อง (Toridas) ยังใช้ Flow Board |
| BIL → BL อัตโนมัติ | Auto Allocate (และปุ่มส่งเนื้อเหลือ) ของ Part แม่ บันทึก DPS Supply ของ Part ลูกที่ต่อผ่านเครื่อง (เช่น BL) ให้ทันที จาก RM ที่แม่เหลือผ่าน Toridas; เก็บ EXT sublot ของลูกไว้; Sublot ที่ลูกมีอยู่แล้วไม่ถูกลบ (Allocation ไม่หาย) แต่ถ้าลูกมี Allocation อยู่แล้วจะแจ้งให้ Auto Allocate ลูกใหม่ (`pushSupplyToChildParts`) |
| RM Transfer จัดแนว + แหล่งที่มา | Incoming/Outgoing ใช้คอลัมน์เดียวกัน (RM Size · Qty · Date · Sublot) แถวตรงกัน, หมายเหตุย้ายไปใต้ตาราง; ต้นทาง/ปลายทางแสดงเป็น `dd/MM · Sublot x` (cross-day ใช้ `previousLastSublot` / `nextFirstSublot` จาก `GET :part/transfers/cross-day`) |
| Auto Create Batch: Batch No | หลังส่งสำเร็จ/ตรวจสถานะ แสดงหน้าต่างผลลัพธ์พร้อม Batch No ของ EBS ต่อสินค้า + toast แสดงเลข Batch; ประวัติเน้นเลข Batch |
| กะใน DPS | Supply ของ DPS แสดงกะ/ฟาร์มจากรับไก่รายวัน (`getSublotShifts`, กะที่มีไก่มากสุดของ Sublot) บนแท็บ Sublot, การ์ด Supply และหน้าต่าง Supply — ไม่เก็บซ้ำในตาราง DPS |
| DPS Export Excel | `GET /api/v1/dps/:part/export?date=` (`DpsExportService`): สรุปรายกะ (Demand vs จัดสรร, ผลผลิตรายกะ + แพ็ค + Batch No, กำลังคนรายกะ), RM ราย Sublot (+ RM Transfer วันที่·Sublot), Allocation, Generated Outputs (Part แม่) — แพ็คจาก ERP secondary UOM; กำลังคนใช้ Manpower roles + `calcDpsManpower` |
| MPS Demand modal | บันทึกแบบ selection (`POST :part/sales-orders/selection`): เอารายการที่ยกเลิกเลือกออกจริง (เฉพาะแถวที่แสดงในหน้าต่าง), บันทึกได้แม้ไม่เลือกเลย, เตือนถ้าแถวที่เอาออกมีแผน MPS แล้ว; Clear Demand ลบเฉพาะเดือนที่เปิดอยู่ (`DELETE ?startDate&endDate`); Target Qty แก้ได้ในตาราง (> 0, คำนวณ Remaining/สถานะใหม่และเลือกแถวให้) — หน้า Demand Planning ยังใช้ API เดิม |
| RM Transfer CRUD | การ์ด RM Transfer เพิ่ม/แก้/ลบทีละแถว บันทึกทันที (`POST/PUT/DELETE :part/transfers/rows`, `mutateTransferRow`) — แถวเดียว = ต้นทางและปลายทาง; แก้/ลบรายการขาเข้าได้จากฝั่งปลายทาง (รวมเนื้อยกมาจากวันก่อน); แก้/ลบแถว Auto ครั้งแรก → แถว Auto ทั้งวันเป็นรายการปกติ; หลังบันทึก rebuild Auto ของวัน, refresh วันผลิตถัดไปเมื่อแตะ Next Day, ส่ง RM ให้ Part ลูก — ปุ่ม Save Transfers เดิมเลิกใช้ (API เดิมยังอยู่) |
| RM ส่งให้ Part ลูก (BIL → BL) | แถว RM Transfer ขาออก `Part <ลูก>` ของ Part แม่ (แสดง "DPS BL (Toridas)") **คือ input ของลูกโดยตรง** — `toridasFromParentDps` ใช้ยอดแถวเหล่านี้ต่อ Sublot → Toridas → Supply ลูก; ไม่มีแถว = ลูกไม่ได้ RM. แถว Auto เขียนตอน Auto Allocate / Auto Transfer (`reserveRmForChildParts` + `buildLeftoverTransfers`), เพิ่ม/แก้/ลบเองได้ (แตะแถว Auto = ทั้งวันออกจาก Auto เหมือนแถวอื่น); แถวที่ไม่ใช่ Auto ถูกนับเป็น OUT ของ Sublot และ Auto Transfer จะไม่จองให้ลูกนั้นซ้ำ. Sync ไปลูก (`pushSupplyToChildParts`) ทุกครั้งที่ Auto Allocate / Auto Transfer / Clear Auto / CRUD RM Transfer / บันทึกหรือล้าง Supply ของแม่ — Sublot ลูกที่ไม่ได้ RM ถูกลบ (เว้นมี Allocation), แม่ไม่มี Supply = ล้าง Sublot ภายในของลูก (EXT คงไว้) |
| Mapping ไซซ์ Part แม่ → ลูก | ตาราง `part_rm_size_mappings` (migration `2026-12-02_rm_size_mapping.sql`, + `mps_supplies.size_breakdown`) ตั้งที่หน้า Weight Distribution ของ Part ลูก (`RmSizeMappingManager`, ปุ่มจับคู่ตามลำดับ; API `GET/PUT /api/v1/part-rm-sizes/mapping`) 1 ไซซ์แม่ → 1 ไซซ์ลูก — **DPS**: ไซซ์ของ BL ต่อ Sublot = แถว `Part BL` ของ BIL (ตามไซซ์ BIL) → Mapping (`childSizeSplit`; Auto Allocate + การ์ด Weight Distribution ผ่าน `sizeBreakdown` ใน supply) — **MPS**: RM ที่ BIL เหลือรายวันต่อไซซ์ (Weight Distribution BIL − แผนตาม `allocatedRmSize`) → Toridas → Mapping เก็บใน `size_breakdown` ของ BL (`computeParentToridasDaily`), ใช้ใน Auto Generate Plan / Supply Summary (`/mps/:part/supply-sizes`) / Export — ไซซ์ที่ไม่จับคู่หรือแถว `All` → Unsize; ไม่มี Mapping = ใช้ Weight Distribution ของลูกแบบเดิม |
