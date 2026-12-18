# SYSTEM_OVERVIEW — Sun Product Planner

> เอกสารส่งมอบสำหรับ AI Developer ที่รับช่วงพัฒนาต่อ (วิเคราะห์จาก Source Code ณ 2026-11-24)
> สัญลักษณ์: **[ยืนยัน]** = พบใน Code/เอกสาร · **[อนุมาน]** = วิเคราะห์จากรูปแบบ Code · **[รอยืนยัน]** = ข้อมูลไม่พอ

---

## 1. ภาพรวมระบบ

**[ยืนยัน]** ระบบวางแผนการผลิตสำหรับโรงงานแปรรูปไก่ (Poultry Processing) ของ Sun Group (`allowedDevOrigins: smartweb.sungroup.co.th` ใน [frontend/next.config.ts](frontend/next.config.ts)) โดยครอบคลุม:

1. ดึง Sale Order / Item Master จาก **Oracle EBS ERP** มาเก็บใน SQL Server
2. **Demand Planning** – จัดลำดับความสำคัญ (Priority) ของ Order ต่อ "Part" (ชิ้นส่วนไก่ เช่น BIL, BL, Fillet)
3. **Supply** – คำนวณวัตถุดิบ (RM) จากข้อมูลรับไก่เป็น (Chicken Receiving) × Yield และกระจายตามขนาด (Weight Distribution)
4. **MPS (Master Production Schedule)** – Auto-generate แผนผลิตรายวันระดับเดือน จับคู่ Demand กับ Supply ตาม Lead time, RM size, I-Cut capacity
5. **DPS (Daily Production Schedule)** – แผนรายวันระดับ Sublot (ล็อตไก่ที่รับเข้า)
6. **Manpower / Machine Capacity** – คำนวณจำนวนคน/ชั่วโมงเครื่องจักรจากแผน MPS และบันทึก Actual เพื่อเทียบ Plan vs Actual
7. **Production Flow Simulator** – Flow Board (กราฟ Node/Edge) ซึ่งเป็น **Master Data หลัก** ที่กำหนดว่า Item ใดอยู่ Part ใด, Yield, เครื่องจักร, Co/By-product

**[อนุมาน]** ผู้ใช้หลักคือฝ่ายวางแผนการผลิต (Production Planner) ของโรงงาน UI และข้อความ Error ส่วนใหญ่เป็นภาษาไทย

---

## 2. Technology Stack

| Layer | เทคโนโลยี | หลักฐาน |
|---|---|---|
| Frontend | Next.js **16.2.6** (App Router), React 19.2, TypeScript, Tailwind v4 | [frontend/package.json](frontend/package.json) |
| UI/Grid | AG Grid Enterprise 35, ECharts, @xyflow/react (Flow board) + dagre, Radix UI, framer-motion | package.json |
| State/Data | Zustand (auth/layout store), TanStack Query (เฉพาะ feature IAM / chicken-yields), axios, nuqs (URL state), react-hook-form + zod | `src/store`, `src/features` |
| Excel | `xlsx` (FE import), `exceljs` (BE export MPS) | |
| Backend | NestJS 11, TypeScript, Passport-JWT, class-validator, helmet, compression, throttler, cache-manager (in-memory), @nestjs/schedule (cron) | [backend/package.json](backend/package.json) |
| ORM / DB | Prisma 6 → **Microsoft SQL Server** (docker: mssql 2022) | [backend/prisma/schema.prisma](backend/prisma/schema.prisma), [docker-compose.yml](docker-compose.yml) |
| ERP | `oracledb` 6 → Oracle EBS (OE_ORDER_*, MTL_SYSTEM_ITEMS_B) | [backend/src/modules/oracle/oracle.service.ts](backend/src/modules/oracle/oracle.service.ts) |
| Deploy | Dockerfile ทั้ง FE/BE (FE `output: 'standalone'`, `basePath: '/sun-product-planner'`) | |

**[ยืนยัน]** มี dependency `bullmq`, `ioredis` แต่ **ไม่พบการใช้งาน** ใน `src` (ติดตั้งไว้แต่ไม่ได้ใช้)

> ⚠️ [frontend/AGENTS.md](frontend/AGENTS.md): Next.js เวอร์ชันนี้มี breaking changes — ให้อ่าน `node_modules/next/dist/docs/` ก่อนเขียนโค้ด Frontend

---

## 3. System Architecture

```
┌──────────────── Browser ────────────────┐
│ Next.js 16 (basePath /sun-product-planner)│
│  - AuthGuard (client-side, Zustand)      │
│  - pages ใน src/app/(dashboard)/...      │
│  - ตรรกะคำนวณบางส่วนอยู่ฝั่ง FE (Supply) │
└──────────────┬──────────────────────────┘
               │ axios  Bearer accessToken (localStorage)
               │        refresh_token (HttpOnly cookie)
               ▼
┌──────────── NestJS API :3001 ───────────┐
│ Global guards: Throttler → JwtAuthGuard  │
│                → PermissionsGuard        │
│ Modules: auth, iam, master-data, mps,    │
│ dps, demand-planning, manpower,          │
│ machine-capacity, simulator, ...         │
│ Cron: ERP delta sync ทุก N นาที          │
└───────┬───────────────────────┬─────────┘
        │ Prisma                │ oracledb pool
        ▼                       ▼
  SQL Server               Oracle EBS (read-only)
```

- **Base URL ของ API (FE)** [ยืนยัน] [frontend/src/lib/api.ts](frontend/src/lib/api.ts): ใช้ `NEXT_PUBLIC_API_URL` ถ้ามี ไม่งั้นใช้ `${hostname}:3001`
- **Route prefix** [ยืนยัน]: เกือบทั้งหมดเป็น `/api/v1/...` **ยกเว้น** `chicken-receiving` ที่เป็น `/chicken-receiving/...` (ไม่มี prefix)
- **การตอบกลับ**: ไม่มี response envelope ที่เป็นมาตรฐาน — FE ใช้ `res.data?.data || res.data` (อนุมาน: เคยมีการเปลี่ยนรูปแบบ)
- **Global ValidationPipe** `whitelist + forbidNonWhitelisted` → DTO ที่ใช้ class ต้องประกาศทุก field ไม่งั้น 400 (แต่หลาย Controller รับ `any` / array ซึ่งไม่ถูก validate)
- Body limit 50MB (รองรับ import Excel ขนาดใหญ่)

---

## 4. Authentication & Authorization

**[ยืนยัน]** [backend/src/modules/auth/auth.service.ts](backend/src/modules/auth/auth.service.ts)
- Login: username + bcrypt password, user ต้อง `status = 'ACTIVE'` และ `deletedAt = null`
- ออก **Access token (2h)** มี `permissions[]` + `sid` และ **Refresh token (7d)** ผูกกับ `user_sessions.session_id`
- Refresh: ตรวจ session ยังอยู่ + user ACTIVE → ออก token ใหม่ (ไม่ rotate session id)
- Logout: ลบ session
- Secrets: `JWT_SECRET` (ห้ามเป็น `super-secret`), `JWT_REFRESH_SECRET` (dev fallback = `${JWT_SECRET}:refresh`) — [jwt-config.ts](backend/src/modules/auth/jwt-config.ts)

**Authorization** [ยืนยัน] [backend/src/core/guards/permissions.guard.ts](backend/src/core/guards/permissions.guard.ts)
- Guard เป็น Global (`APP_GUARD`) ทุก route ต้องมี JWT ยกเว้น `@Public()`
- `@RequirePermissions('X.VIEW')` → guard **โหลดสิทธิ์สดจาก DB ทุก request** (ไม่เชื่อ JWT) ต้องมี **ครบทุกตัว**
- Role `SUPER_ADMIN` → ผ่านทุกสิทธิ์
- Route ที่ **ไม่มี** `@RequirePermissions` → ผู้ใช้ที่ login แล้วทุกคนเข้าได้: `GET /api/v1/system-settings`, `GET /api/v1/search`, `GET /api/v1/notifications/summary`, `GET /api/v1/simulator/boards/menu`, `POST /api/v1/users/change-password`

**Frontend** [ยืนยัน]: [AuthGuard.tsx](frontend/src/core/auth/AuthGuard.tsx) ครอบทั้ง `(dashboard)/layout.tsx` ตรวจเพียง "login แล้วหรือไม่"; `PermissionGate` ใช้เฉพาะปุ่ม Create ในหน้า IAM/Chicken Yields; **Sidebar ไม่กรองเมนูตามสิทธิ์** → การป้องกันจริงอยู่ที่ Backend

รายละเอียด Role/Permission ดู [DATABASE_MAP.md](DATABASE_MAP.md#iam) และ [permission-catalog.ts](backend/src/modules/iam/permissions/permission-catalog.ts)

---

## 5. Module Overview

### Backend (`backend/src/modules/`)

| Module | Route | หน้าที่ | Permission |
|---|---|---|---|
| `auth` | `/api/v1/auth` | login / refresh / logout | Public |
| `iam/users, roles, permissions` | `/api/v1/users`, `/roles`, `/permissions` | จัดการผู้ใช้/บทบาท/สิทธิ์ | USER.*, ROLE.*, PERMISSION.VIEW |
| `oracle` | – | Connection pool Oracle EBS (`executeQuery`, `getStream`) | – |
| `master-data/erp-item-master` | `/api/v1/erp/item-master` | Sync Item จาก `MTL_SYSTEM_ITEMS_B` + UOM conversion, cron delta | ERP_SYNC.* |
| `master-data/erp-sale-order` | `/api/v1/erp/sale-orders` | Sync SO header/line จาก `OE_ORDER_*`, cron delta | ERP_SYNC.* |
| `master-data/chicken-receiving` | `/chicken-receiving` | ข้อมูลรับไก่ Monthly / Weekly / Daily (sublot) | CHICKEN_RECEIVING.* |
| `master-data/chicken-yields` | `/api/v1/master-data/chicken-yields` | Yield % ต่อ Part (CRUD) | CHICKEN_YIELD.* |
| `master-data/product-spec` | `/api/v1/product-spec` | Spec ต่อ Item: yield, lead time, RM sizes, man/I-Cut speed, category | PRODUCT_SPEC.* |
| `master-data/machine-sizing` | `/api/v1/machine-sizing` | Matrix Belt Gate sizing ต่อเครื่อง/Part | MACHINE_SIZING.* |
| `simulator/flow-boards, flow-node-types` | `/api/v1/simulator/...` | Production Flow board (Node/Edge) + menu Part | SIMULATOR.* |
| `simulator/chicken-weights, part-rm-sizes, weight-distribution` | `/api/v1/...` | Matrix: ช่วงน้ำหนักไก่ × RM Size → % | SIMULATOR.* |
| `demand-planning` | `/api/v1/demand-planning` | จัดลำดับ SO, Manual/Excel order, บันทึกแผนผลิตรายวัน | DEMAND_PLANNING.* |
| `external-supply` | `/api/v1/external-supply` | RM ซื้อจากภายนอก (kg/size/supplier) | EXTERNAL_SUPPLY.* |
| `mps` | `/api/v1/mps` | Supply, Auto-generate, Lock, Toridas/I-Cut metrics, Export Excel | MPS.* |
| `dps` | `/api/v1/dps` | Daily schedule ระดับ sublot + RM transfer | DPS.* |
| `manpower` | `/api/v1/manpower` | คำนวณคน + override + actual + plan vs actual | MANPOWER.* |
| `machine-capacity` | `/api/v1/machine-capacity` | Machine master, load/hours, override, actual, downtime | MACHINE_CAPACITY.* |
| `system-settings` | `/api/v1/system-settings` | Key/Value settings (ERP, CAPACITY, UI, priority) | SYSTEM_SETTING.EDIT (POST) |
| `topbar` | `/api/v1/search`, `/notifications/summary` | Global search, notification | (none) |

### Frontend (`frontend/src/app/(dashboard)/`)

| เมนู (Sidebar) | Route | Backend หลัก |
|---|---|---|
| Dashboard | `/` | — (**เป็นหน้าตัวอย่าง UI component ยังไม่ใช่ Dashboard จริง**) |
| Sale Orders | `/sale-orders`, `/sale-orders/[id]` | erp/sale-orders |
| Demand Planning | `/demand-planning` | demand-planning |
| External RM Supply | `/external-supply` | external-supply |
| Chicken Receiving | `/chicken-receiving/{monthly,weekly,daily}` | chicken-receiving |
| Manpower Planning | `/manpower-planning` | manpower |
| Machine Capacity | `/machine-capacity` | machine-capacity |
| Product Spec / Production Flow / Weight Distribution / Machine | `/product-spec`, `/production-flow`, `/weight-distribution`, `/machine` | product-spec, simulator, machine-sizing |
| ERP Data | `/erp/item-master`, `/erp/sale-orders` | erp-* |
| Administration | `/iam/users`, `/iam/roles`, `/iam/permissions` | iam |
| **Planning (dynamic)** | `/planning/[part]/mps`, `/planning/[part]/dps` | mps, dps — รายชื่อ Part มาจาก `GET /simulator/boards/menu` (Node type `PART`) ลบด้วย setting `ui_hidden_planning_parts` |
| Settings | `/settings` | system-settings (ERP / Capacity / Simulator / UI) |

โครงสร้าง FE มี 2 แบบปนกัน **[ยืนยัน]**: แบบใหม่ `src/features/<domain>/{api,components,hooks,stores,schemas}` (IAM, chicken-yields, planning บางส่วน) และแบบเก่าเขียนรวมใน `page.tsx` ขนาดใหญ่ (เช่น MPS page ~2,100 บรรทัด)

---

## 6. การเชื่อมต่อระหว่างระบบ

| ระบบ | ทิศทาง | วิธี | Config |
|---|---|---|---|
| Oracle EBS | อ่านอย่างเดียว → SQL Server | `oracledb` pool (min 2 / max 10); Cron delta sync + manual `POST .../sync` | `ORACLE_DB_*` env; settings `erp_org_id` (default 82), `erp_order_type_prefix` (default `SFO%SO, SFO%F, SFO%SLH`), `erp_min_ship_date`, `erp_lookback_days` (30), `erp_sync_interval_minutes` (15) |
| SQL Server | อ่าน/เขียน | Prisma | `DATABASE_URL` |
| Excel | นำเข้า (FE parse ด้วย `xlsx` → ส่ง JSON) / ส่งออก (BE `exceljs` MPS schedule) | | |

**[ยืนยัน]** ถ้า Oracle env ไม่ครบ ระบบยัง start ได้ (log error) แต่ sync จะล้มเหลว

ตัวแปรสภาพแวดล้อม: ดู [backend/.env.example](backend/.env.example), [frontend/.env.example](frontend/.env.example)

---

## 7. วิธีรัน (จากไฟล์ config)

```bash
docker compose up -d                 # SQL Server (sa / YourStrong!Passw0rd — dev only)
cd backend && npm i && npx prisma generate
# ⚠️ migration มีแค่ 17 ตาราง (ดู DEVELOPMENT_STATUS) — DB จริงน่าจะสร้างด้วย `prisma db push` [อนุมาน]
npx ts-node prisma/seed.ts           # SUPER_ADMIN, ADMIN, user admin / admin123
npm run start:dev                    # :3001
cd ../frontend && npm i && npm run dev   # :3000/sun-product-planner
```
