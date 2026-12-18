# DATABASE_MAP — Sun Product Planner

> DB: **Microsoft SQL Server** ผ่าน Prisma 6 — แหล่งความจริง: [backend/prisma/schema.prisma](backend/prisma/schema.prisma) (49 models)
> สัญลักษณ์: **[ยืนยัน]** / **[อนุมาน]** / **[รอยืนยัน]**

---

## 1. ลักษณะสำคัญของ Data Model (อ่านก่อน)

1. **[ยืนยัน] ตารางธุรกิจส่วนใหญ่เชื่อมกันด้วย "Natural key" ไม่ใช่ Foreign Key**
   - `partName` (string) ใช้ทุกตารางวางแผน — ไม่มีตาราง Part master; ค่าต้องตรงกับชื่อ Node `PART` ใน Flow Board
   - `soNumber` + `lineNumber` + `itemCode` เชื่อม `demand_plan_lines` ↔ `mps_production_transactions` ↔ `erp_sale_order_*` — **ไม่มี FK**
   - `itemCode` ↔ `erp_item_master.erp_item_code` ↔ `product_specs.erp_item_code` — ไม่มี FK
   - ⇒ การเปลี่ยนชื่อ Part หรือลบ SO **ไม่ cascade** ต้องลบเองในโค้ด (ดูตัวอย่าง `deleteManualOrder`)
2. `lineNumber` ที่ไม่มีค่าใช้ `'-'` เป็นตัวแทน; key จับคู่ในโค้ดเป็น string `${so}_${line}_${item}` (มี fallback `${so}_-_${item}`)
3. วันที่ (`@db.Date`) ถูกสร้างจาก string `YYYY-MM-DD` ด้วย `new Date()` → **ระวัง timezone** (โค้ดผสม `toISOString`, `setHours`, `setUTCHours`, `format`)
4. ค่า config ซับซ้อนเก็บเป็น **JSON string** (`NVarChar(Max)`): `flow_nodes.data`, `product_specs.rm_sizes_json`, `*.weekly_defaults`, `system_settings.value`
5. PK แบบผสม: IAM/master ใช้ `Int autoincrement`, ตารางวางแผน/ERP ใช้ `uuid` string
6. Soft delete (`deletedAt`) มีเฉพาะ IAM และ `chicken_yields`; ตารางอื่น hard delete

---

## 2. กลุ่มตาราง

### <a id="iam"></a>A. IAM (Master) — ใช้งานจริง
| ตาราง (model) | PK | ความสัมพันธ์ | หมายเหตุ |
|---|---|---|---|
| `users` (User) | user_id | 1-N user_roles, user_sessions | `status` ACTIVE/…, `deletedAt`, unique `username`, `user_code` |
| `roles` (Role) | role_id | N-N permissions ผ่าน `role_permissions` | `role_code` unique; `SUPER_ADMIN` = bypass ทุกสิทธิ์ |
| `permissions` | perm_id | | code รูปแบบ `MODULE.ACTION` — catalog ใน [permission-catalog.ts](backend/src/modules/iam/permissions/permission-catalog.ts) |
| `user_roles` | id, unique(user,role) | FK user, role | |
| `role_permissions` | (role_id, perm_id) | FK | |
| `user_sessions` | session_id (uuid) | FK user | ผูกกับ refresh token |
| `role_scopes`, `user_role_scopes` | | FK | **[ยืนยัน] Schema มี และ FE มี ScopeTemplateEditor แต่ Guard ไม่ได้ใช้ scope กรองข้อมูล** |
| `organizations`, `plants`, `user_preferences` | | | **ไม่ถูกใช้ใน src** |

### B. ERP Mirror (Transaction จาก Oracle + Manual)
| ตาราง | Key | หมายเหตุ |
|---|---|---|
| `erp_item_master` | id uuid; unique `erp_item_id`, `erp_item_code` | `erp_conversion_rate` = ขนาด batch (secondary UOM) ใช้ใน MPS |
| `erp_sale_order_headers` | id uuid; unique `erp_order_header_id`, `erp_order_number` | `erp_order_type` = ชื่อ type ERP หรือ `MANUAL`/`EXCEL`; `erp_order_status`; `erp_customer_grade` |
| `erp_sale_order_lines` | id uuid; unique `erp_order_line_id` | **FK header (onDelete Cascade)** — FK จริงเพียงไม่กี่จุด; `schedule_ship_date`, `ordered_quantity`, `erp_line_number` |

### C. Master Data การผลิต
| ตาราง | หน้าที่ | ใช้โดย |
|---|---|---|
| `flow_boards` / `flow_nodes` / `flow_edges` | กราฟการผลิตต่อ Part (node.data = JSON: Items, yield, itemCategory, …) — FK board → Cascade | **แทบทุก module** (Item→Part, yield, I-Cut items, co/by pools, Toridas, DPS location, menu) |
| `flow_node_types` / `flow_node_type_fields` | ชนิด Node (`MAIN`, `PART`, `RM`, `PROCESS`, `MACHINE`, `ITEM`) และ field ไดนามิก | simulator |
| `product_specs` | ต่อ Item: `yield_percent`, `lead_min/max_days`, `rm_sizes_json` (กฎ size+priority+yield), `man_speed`, `i_cut_speed`, `is_external_rm`, `item_category`, `product_type` | Demand, MPS, Manpower, Machine |
| `chicken_weights` | ช่วงน้ำหนักไก่ (kg) | Weight distribution |
| `part_rm_sizes` | ขนาด RM ต่อ Part (min/max) | MPS, DPS, External supply (FK SetNull) |
| `part_weight_distributions` | % ของแต่ละ RM size ต่อช่วงน้ำหนักไก่ ต่อ Part — unique(part, cw, rm) — FK ทั้งสอง | MPS, DPS |
| `machine_masters` | เครื่องจักรต่อ Part: type (`ICUT`, `TORIDAS`, `BELT_GATE`, `SKINNER`, `FREEZER`, `XRAY`, `GENERAL`), count, speed, hours, shifts, weekly_defaults — unique(part, code) | Machine capacity, Manpower, MPS (I-Cut) |
| `manpower_roles` | ตำแหน่งงานต่อ Part + `calculation_type` | Manpower |
| `chicken_yields` | Yield % ต่อ Part code | **ใช้เฉพาะหน้า CRUD ของตัวเอง — ไม่อยู่ใน Sidebar, ไม่ถูกใช้ในการคำนวณ** |
| `system_settings` | key/value + category (`CAPACITY`, ERP, UI, …) — รวมถึง machine sizing JSON | ทุก module |

### D. Supply (Transaction)
| ตาราง | Key ธุรกิจ | หมายเหตุ |
|---|---|---|
| `monthly_chicken_receiving` | receive_date | count, total/avg weight (แผนรายเดือน) |
| `weekly_chicken_receiving` | receive_date + shift + farm… | ใช้ก่อน Monthly ในการคำนวณ Supply/avg weight |
| `daily_chicken_receiving` | receive_date + sublot | ใช้ใน DPS |
| `mps_supplies` | unique(part, plan_date) | RM kg/วัน ต่อ Part (คำนวณจาก FE หรือ Toridas sync) |
| `external_rm_supplies` | (part, date) index | RM ซื้อภายนอก; FK part_rm_size SetNull |

### E. Planning (Transaction — Critical)
| ตาราง | Unique key | ความหมาย |
|---|---|---|
| `demand_plan_lines` | (part, so, line, item, ship_date) | Order ที่ "ถูกเลือก" ให้วางแผน + priority + planQty override |
| **`mps_production_transactions`** | `unique_plan_line` (part, plan_date, so, line, item, split_index) | **แผนผลิตรายวัน — ตารางกลางของระบบ**; `allocated_rm_size` (id ของ part_rm_sizes หรือชื่อ), `rm_source` (`INTERNAL`=RM จากไก่ / `EXTERNAL`=RM ซื้อจาก Supplier, default INTERNAL — เพิ่ม 2026-11-25), `is_locked`, `locked_by` |
| `mps_date_locks` | (part, plan_date) | ล็อกทั้งวัน |
| `dps_supplies` | (part, date, sublot) | supply ต่อ sublot |
| `dps_demand_transactions` | (part, date, so, item, sublot, split) | งานต่อ sublot (ไม่มี lineNumber) |
| `dps_rm_transfers` | — | โอน RM IN/OUT |

### F. Capacity / Actual (Transaction)
| ตาราง | Unique | FK |
|---|---|---|
| `daily_manpower_records` | (part, date, role) | manpower_roles Cascade — ค่า override |
| `actual_manpower_records` | (part, date, role, shift) | Cascade |
| `daily_machine_records` | (part, date, machine) | machine_masters Cascade — override |
| `actual_machine_records` | (part, date, machine, shift) | Cascade — downtime แยก 5 ประเภท |

### G. Legacy / ไม่ได้ใช้ — [ยืนยัน] ไม่พบการอ้างอิงใน `backend/src`
`Product`, `Demand`, `Mps`, `ProductionOrder`, `YieldRecord`, `Inventory`, `StockMovement` (ใช้ชื่อตารางแบบ PascalCase ไม่มี `@@map`) — [อนุมาน] เป็น schema รุ่นแรกที่ถูกแทนด้วยตาราง `mps_*`/`demand_plan_lines`

---

## 3. ความสัมพันธ์หลัก (เชิงตรรกะ)

```
erp_sale_order_headers 1─N erp_sale_order_lines        (FK จริง)
        │ erp_order_number = so_number (logical)
        ▼
demand_plan_lines ──(so,line,item)──► mps_production_transactions ◄── mps_date_locks (part,date)
        │ item_code                          │ item_code            │ (part,date)
        ▼                                    ▼                      ▼
product_specs / erp_item_master      dps_demand_transactions   mps_supplies ◄── chicken_receiving (×yield)
                                                                    ▲
flow_boards 1─N flow_nodes (JSON Items → item_code, PART name → part_name)
part_rm_sizes 1─N part_weight_distributions N─1 chicken_weights   (FK จริง)
machine_masters 1─N daily/actual_machine_records                 (FK จริง)
manpower_roles 1─N daily/actual_manpower_records                 (FK จริง)
```

## 4. ตารางตาม Module

| Module | อ่าน | เขียน |
|---|---|---|
| ERP sync | Oracle | erp_item_master, erp_sale_order_* |
| Demand Planning | erp_sale_order_*, flow_*, product_specs, demand_plan_lines, mps_production_transactions, system_settings | demand_plan_lines, erp_sale_order_* (Manual/Excel), mps_production_transactions (daily plans, ลบตอนลบ order) |
| MPS | เกือบทั้งหมดในกลุ่ม C, D, E | mps_supplies, mps_production_transactions, mps_date_locks |
| DPS | daily_chicken_receiving, external_rm_supplies, mps_production_transactions, flow_*, part_rm_sizes | dps_* |
| Manpower | manpower_roles, mps_production_transactions, product_specs, machine_masters, daily_machine_records, system_settings | manpower_roles (seed), daily/actual_manpower_records |
| Machine Capacity | machine_masters, mps_production_transactions, mps_supplies, chicken receiving, product_specs, system_settings | machine_masters (seed), daily/actual_machine_records |
| Machine Sizing | system_settings, product_specs | system_settings, **product_specs** |
| Simulator | flow_*, chicken_weights, part_rm_sizes, part_weight_distributions | ตารางเดียวกัน |

## 5. Transaction & Data Integrity

- **[ยืนยัน] ใช้ `prisma.$transaction`** ใน: save demand plans (timeout 60s), manual/excel order, delete manual order, MPS auto-generate (delete+upsert, 60s), save supply, child supply sync (upsert ทีละแถวเพื่อเลี่ยง deadlock ของ SQL Server), daily plan save, DPS save, flow board save (ลบ node/edge ทั้งหมดแล้วสร้างใหม่)
- **ความเสี่ยง**:
  - ไม่มี FK ระหว่างแผนกับ SO → ถ้า SO ถูก CLOSED/ลบใน ERP แผนเก่ายังอยู่ (Auto-generate จะไม่สร้างใหม่ แต่ไม่ลบแถวที่ล็อก)
  - Flow board save แบบ delete-all + recreate → Node id เปลี่ยนได้ถ้า FE ไม่ส่ง id เดิม
  - เปลี่ยนชื่อ Part ใน Flow Board ⇒ ข้อมูลเดิมทุกตาราง (`part_name`) กลายเป็นกำพร้า
  - `saveDailyProductionPlan` ลบแถว qty ≤ 0 ทั้ง Part ไม่จำกัดช่วงวัน
- **Migration** [ยืนยัน]: `prisma/migrations/` มี migration เดียว (`20260623140140_init_iam_refactor`) สร้าง **17 ตาราง** (IAM + Legacy) — ตารางธุรกิจอีก ~32 ตาราง **ไม่มีใน migration** ⇒ [อนุมาน] DB ถูกจัดการด้วย `prisma db push`; `backend/init.sql` เป็นไฟล์ว่าง; มี index เพิ่มเติมที่ [prisma/sqlserver-indexes.sql](backend/prisma/sqlserver-indexes.sql)

## 6. ข้อมูลสำคัญที่สุด (Critical Business Data)
1. `mps_production_transactions` (+ locks) — แผนผลิตที่อนุมัติแล้ว
2. `demand_plan_lines` — การเลือก/priority ของ Order
3. `flow_nodes.data` — Master การผลิต (ผิดพลาด = ทุกการคำนวณผิด)
4. `product_specs` — yield / lead time / size rules
5. `part_weight_distributions` + receiving tables — ที่มาของ Supply
