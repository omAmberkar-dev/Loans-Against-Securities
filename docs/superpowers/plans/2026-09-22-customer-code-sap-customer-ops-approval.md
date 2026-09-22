# Customer Code, SAP Customer Creation, Operations Approval and DSA Typography — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every LAS customer a business code and a real SAP customer number, create that customer in S/4HANA through `API_BUSINESS_PARTNER` at a new operations-team approval, and bring LAS typography onto the DSA application's scale.

**Architecture:** The customer record gains a LAS-issued `customerCode` (allocated when a checker verifies KYC) and an SAP `sapCustomer` number (allocated when operations approves). SAP creation ports the transport, idempotency and failure handling already proven against NIIF DS4 by the sibling DSA application, changing the object from vendor (`FLVN00`, `to_Supplier`) to customer (`FLCU00`, `to_Customer`). Because `command()` is synchronous inside `BEGIN IMMEDIATE`, the SAP call runs in a new `prepare()` hook *before* the transaction opens.

**Tech Stack:** Node 24.13+ ESM, `node --test`, SQLite via `node:sqlite`, React 19 + Vite, OData V2 over `node:https`. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-09-22-customer-code-sap-customer-ops-approval-design.md`

## Global Constraints

- Node `>=24.13`. No new entries in `package.json` dependencies or devDependencies.
- `npm.cmd test` and `npm.cmd run build` must both pass at the end of every task.
- **No test may open a socket to DS4.** All SAP tests run against the local fake in `tests/helpers/`.
- **No credential in any committed file.** Passwords come from `process.env` only, named by `passwordEnv`.
- `SAP_MODE` defaults to `simulation`. `live` with a missing service or unset password fails 503 — never a silent fallback to simulation.
- **502 is the only status meaning "the request never completed."** Every other status means SAP answered.
- A failed dedupe query throws. It is never treated as "no existing customer."
- `POLICY_VERSION` is bumped once, to `3`, in Task 1. No later task bumps it again.
- Existing tests stay green. Where one asserts the old `Verified` end state or `sapRef`, update it deliberately and say so in the commit message.
- Prettier is the formatter already in devDependencies; match surrounding file style (`server/*.mjs` is prose-commented and formatted, `src/*.jsx` is Prettier-formatted).

---

### Task 0: Put the project under version control

The project is not a git repository, so no later task can commit or revert. This task exists because every other task ends in a commit.

**Files:**
- Create: `.gitignore` (verify existing content covers `node_modules`, `data/`, `dist/`, `.env`)

- [ ] **Step 1: Confirm the repository is absent**

Run: `git rev-parse --is-inside-work-tree`
Expected: `fatal: not a git repository`

- [ ] **Step 2: Check what the existing .gitignore covers**

Run: `cat .gitignore`

- [ ] **Step 3: Ensure secrets and build output are ignored**

`.gitignore` must contain at least these lines. Add any that are missing; do not remove existing lines.

```gitignore
node_modules/
dist/
data/
.env
.playwright-mcp/
```

- [ ] **Step 4: Initialise and make the baseline commit**

```bash
git init
git add -A
git commit -m "chore: baseline before customer code and SAP customer work"
```

- [ ] **Step 5: Verify the secret files are untracked**

Run: `git ls-files | grep -E '^\.env$|^data/' ; echo "exit=$?"`
Expected: no output, `exit=1`

---

### Task 1: Customer data model, migration and seed

Adds every new customer field, the sequential code counter, the migration for saved workspaces, and the matching seed changes. No behaviour change yet — `customerApprove` still ends at `Verified`.

**Files:**
- Modify: `server/domain.mjs` (`POLICY_VERSION` line 70, `migrate` lines 71-89, `customerCreate` case lines 678-719)
- Modify: `server/seed.mjs` (customers block, lines 65-95)
- Test: `tests/domain.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `POLICY_VERSION === 3`
  - `allocateCustomerCode(s) -> string` — module-private in `server/domain.mjs`, returns `LASC-000001`, `LASC-000002`, … reading and incrementing `s.counters.customerCode`
  - Customer record fields: `customerCode: string`, `sapCustomer: string`, `verifiedBy: string`, `opsApprovedBy: string`, `city: string`, `state: string`, `pincode: string`
  - `s.counters: { customerCode: number }`

- [ ] **Step 1: Write the failing migration test**

Add to `tests/domain.test.mjs`:

```javascript
test("a workspace saved before the customer code fields loads and migrates", () => {
  const s = seed();
  // Force the shape an older workspace had: no counters, sapRef not sapCustomer,
  // Verified as the terminal onboarding status.
  delete s.counters;
  s.policyVersion = 2;
  s.customers = [
    {
      id: "CUS-OLD00001",
      name: "Legacy Holdings",
      pan: "AAACL1234M",
      type: "Corporate",
      email: "legacy@example.com",
      phone: "9876500001",
      address: "1 Old Street",
      gst: "",
      tan: "",
      lei: "",
      dematBank: "Legacy Bank",
      dpId: "IN300001",
      dematId: "10000001",
      status: "Verified",
      dedupe: "Clear",
      documents: [],
      createdBy: "maker",
      createdAt: today(),
      sapRef: "SIM-BP-9999",
    },
  ];

  migrate(s);
  const c = s.customers[0];

  assert.equal(s.policyVersion, 3);
  assert.equal(c.sapCustomer, "SIM-BP-9999", "sapRef carries over");
  assert.equal(c.sapRef, undefined, "sapRef is removed, not left alongside");
  assert.equal(c.status, "Ops approved", "Verified is promoted past the new gate");
  assert.equal(c.opsApprovedBy, "migrated");
  assert.match(c.customerCode, /^LASC-\d{6}$/, "a code is allocated");
  assert.equal(c.city, "");
  assert.equal(c.state, "");
  assert.equal(c.pincode, "");
});

test("migration allocates a distinct code to every customer", () => {
  const s = seed();
  s.policyVersion = 2;
  delete s.counters;
  for (const c of s.customers) delete c.customerCode;

  migrate(s);
  const codes = s.customers.map((c) => c.customerCode);
  assert.equal(new Set(codes).size, codes.length, "no duplicate codes");
});
```

Add `migrate` to the existing import from `../server/domain.mjs` in that file.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm.cmd test -- --test-name-pattern="saved before the customer code"`
Expected: FAIL — `migrate` is not exported, or `policyVersion` is 2 not 3.

- [ ] **Step 3: Bump the policy version and extend migrate**

In `server/domain.mjs`, change line 70:

```javascript
export const POLICY_VERSION = 3;
```

Add the code allocator above `migrate`:

```javascript
/* The customer's own business identifier, sequential because people read it out and
   quote it — unlike `id()`, which is random and stays the internal key and the SAP
   idempotency token. The counter lives in the workspace so the allocation is inside
   whichever transaction is already open, and two customers cannot take one code. */
function allocateCustomerCode(s) {
  s.counters.customerCode += 1;
  return `LASC-${String(s.counters.customerCode).padStart(6, "0")}`;
}
```

Inside `migrate`, before `s.policyVersion = POLICY_VERSION;`:

```javascript
  if (!s.counters) s.counters = { customerCode: 0 };
  if (s.counters.customerCode === undefined) s.counters.customerCode = 0;
  for (const c of s.customers) {
    if (c.sapCustomer === undefined) c.sapCustomer = c.sapRef ?? "";
    delete c.sapRef;
    /* "Verified" was the end of onboarding before the operations gate existed. A
       workspace saved then has customers that no historical user could have walked
       through a stage that did not exist, so they are promoted rather than stranded. */
    if (c.status === "Verified") {
      c.status = "Ops approved";
      c.opsApprovedBy ??= "migrated";
    }
    c.verifiedBy ??= "";
    c.opsApprovedBy ??= "";
    for (const k of ["city", "state", "pincode"]) if (c[k] === undefined) c[k] = "";
    if (!c.customerCode) c.customerCode = allocateCustomerCode(s);
  }
```

Export `migrate` if it is not already exported.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm.cmd test -- --test-name-pattern="saved before the customer code"`
Expected: PASS (both new tests)

- [ ] **Step 5: Write the failing test for the new creation fields**

Add to `tests/domain.test.mjs`:

```javascript
test("a new customer captures city, state and pincode", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  const r = command(s, maker, "customerCreate", {
    name: "Probe Industries",
    pan: "AAACP1234N",
    type: "Corporate",
    email: "probe@example.com",
    phone: "9876500002",
    address: "4 New Street",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400001",
    dematBank: "Probe Bank",
    dpId: "IN300002",
    dematId: "10000002",
  });
  const c = s.customers.find((x) => x.id === r.id);
  assert.equal(c.city, "Mumbai");
  assert.equal(c.state, "Maharashtra");
  assert.equal(c.pincode, "400001");
  assert.equal(c.customerCode, "", "no code until a checker verifies");
  assert.equal(c.sapCustomer, "", "no SAP customer until operations approves");
});

test("a pincode must be six digits", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  assert.throws(
    () =>
      command(s, maker, "customerCreate", {
        name: "Bad Pincode Ltd",
        pan: "AAACB1234P",
        type: "Corporate",
        email: "bad@example.com",
        phone: "9876500003",
        address: "9 Wrong Street",
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "4000",
        dematBank: "Bank",
        dpId: "IN300003",
        dematId: "10000003",
      }),
    /six-digit/i,
  );
});
```

- [ ] **Step 6: Run to verify it fails**

Run: `npm.cmd test -- --test-name-pattern="captures city, state and pincode"`
Expected: FAIL — `c.city` is `undefined`.

- [ ] **Step 7: Add the fields to customerCreate**

In the `customerCreate` case in `server/domain.mjs`, after the existing phone check add:

```javascript
      check(/^\d{6}$/.test(b.pincode || ""), "Enter a six-digit pincode.");
```

and in the object literal, after `address:`:

```javascript
        city: text(b.city, "City"),
        state: text(b.state, "State"),
        pincode: b.pincode,
```

and alongside `status`/`dedupe`:

```javascript
        customerCode: "",
        sapCustomer: "",
        verifiedBy: "",
        opsApprovedBy: "",
```

- [ ] **Step 8: Run to verify it passes**

Run: `npm.cmd test -- --test-name-pattern="captures city, state|pincode must be six"`
Expected: PASS

- [ ] **Step 9: Update the seed**

In `server/seed.mjs`, in the customers block, replace `status:` and `sapRef:` and add the new fields. The states used must be ones `config/sap-regions.json` will map in Task 3 — use Maharashtra, Karnataka and Gujarat.

```javascript
    status: i < 3 ? "Ops approved" : "Draft",
    dedupe: i < 3 ? "Clear" : "Pending",
    customerCode: i < 3 ? `LASC-${String(i + 1).padStart(6, "0")}` : "",
    sapCustomer: i < 3 ? `SIM-C-100${i + 1}` : "",
    verifiedBy: i < 3 ? "seed-checker" : "",
    opsApprovedBy: i < 3 ? "seed-operations" : "",
    city: ["Mumbai", "Bengaluru", "Ahmedabad", "Pune", "Surat"][i % 5],
    state: ["Maharashtra", "Karnataka", "Gujarat", "Maharashtra", "Gujarat"][i % 5],
    pincode: ["400001", "560001", "380001", "411001", "395003"][i % 5],
```

Remove the old `sapRef` line. In the returned workspace object add:

```javascript
    /* Seeded past the three codes the seed itself allocates, so the first customer
       created in the UI does not collide with a seeded one. */
    counters: { customerCode: 3 },
```

- [ ] **Step 10: Run the full suite**

Run: `npm.cmd test`
Expected: PASS. If a test asserts `sapRef` or a `Verified` end state, update it to the new field and status and note the change in the commit message.

- [ ] **Step 11: Commit**

```bash
git add server/domain.mjs server/seed.mjs tests/domain.test.mjs
git commit -m "feat: add customer code, SAP customer and address fields with migration

Bumps POLICY_VERSION to 3. Existing Verified customers migrate to Ops approved
ahead of the operations gate added in the next task; sapRef becomes sapCustomer."
```

---

### Task 2: Operations role and approval commands

Adds the fifth role and the new stage, still entirely local — `customerOpsApprove` writes a `SIM-C-` reference. SAP is wired in at Task 5.

**Files:**
- Modify: `server/domain.mjs` (`permissions` map lines 580-613, `customerApprove` case lines 800-808, new cases)
- Modify: `server/index.mjs:20` (roles array)
- Modify: `src/login.jsx:248` (role buttons)
- Modify: `README.md` (demo user table)
- Test: `tests/policy.test.mjs`

**Interfaces:**
- Consumes: `allocateCustomerCode(s)`, the customer fields, and `POLICY_VERSION === 3` from Task 1.
- Produces:
  - Commands `customerOpsApprove` and `customerOpsReject`, both permitted to `["operations", "admin"]`
  - Customer status values: `"Draft"`, `"In review"`, `"Verified"`, `"Ops approved"`
  - `customerApprove` now sets `verifiedBy` and `customerCode` and no longer writes any SAP reference
  - `command(s, u, action, b, pre)` — a fifth parameter, `undefined` for every action but `customerOpsApprove`, consumed in Task 5. It is added here so Task 5 changes only the call site.

- [ ] **Step 1: Write the failing role and flow tests**

Add to `tests/policy.test.mjs`:

```javascript
const operations = { username: "ops", role: "operations" };

function verifiedCustomer(s) {
  const maker = { username: "maker", role: "maker" };
  const checker = { username: "checker", role: "checker" };
  const r = command(s, maker, "customerCreate", {
    name: "Gate Test Ltd",
    pan: "AAACG1234Q",
    type: "Corporate",
    email: "gate@example.com",
    phone: "9876500010",
    address: "2 Gate Street",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400001",
    dematBank: "Gate Bank",
    dpId: "IN300010",
    dematId: "10000010",
  });
  command(s, maker, "customerDedupe", { id: r.id });
  for (const type of ["PAN", "Address proof", "COI", "MOA"])
    command(s, maker, "documentAdd", {
      id: r.id,
      name: `${type}.pdf`,
      type,
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  command(s, maker, "customerSubmit", { id: r.id });
  command(s, checker, "customerApprove", { id: r.id });
  return s.customers.find((c) => c.id === r.id);
}

test("a checker verification allocates the customer code but no SAP customer", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  assert.equal(c.status, "Verified");
  assert.equal(c.verifiedBy, "checker");
  assert.match(c.customerCode, /^LASC-\d{6}$/);
  assert.equal(c.sapCustomer, "", "SAP creation belongs to the operations stage");
});

test("only operations and admin may approve onboarding", () => {
  for (const role of ["maker", "checker", "auditor"]) {
    const s = seed();
    const c = verifiedCustomer(s);
    assert.throws(
      () => command(s, { username: "x", role }, "customerOpsApprove", { id: c.id }),
      /role cannot perform/i,
      `${role} must not approve`,
    );
  }
});

test("operations approval completes onboarding", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  command(s, operations, "customerOpsApprove", { id: c.id });
  const after = s.customers.find((x) => x.id === c.id);
  assert.equal(after.status, "Ops approved");
  assert.equal(after.opsApprovedBy, "ops");
  assert.equal(after.sapCustomer, `SIM-C-${c.id}`);
});

test("the maker and the verifying checker may not approve as operations", () => {
  for (const username of ["maker", "checker"]) {
    const s = seed();
    const c = verifiedCustomer(s);
    assert.throws(
      () =>
        command(s, { username, role: "operations" }, "customerOpsApprove", {
          id: c.id,
        }),
      /different users|four eyes/i,
      `${username} must not approve their own work`,
    );
  }
});

test("operations may reject with a reason, returning the customer to draft", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  command(s, operations, "customerOpsReject", {
    id: c.id,
    reason: "Address proof is illegible",
  });
  const after = s.customers.find((x) => x.id === c.id);
  assert.equal(after.status, "Draft");
  assert.ok(
    s.audit.some((a) => a.action === "customerOpsReject" && /illegible/.test(a.detail)),
    "the reason is recorded",
  );
});

test("an operations rejection requires a reason", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  assert.throws(
    () => command(s, operations, "customerOpsReject", { id: c.id, reason: "no" }),
    /reason/i,
  );
});

test("onboarding cannot skip the checker", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  const r = command(s, maker, "customerCreate", {
    name: "Skip Ltd",
    pan: "AAACS1234R",
    type: "Corporate",
    email: "skip@example.com",
    phone: "9876500011",
    address: "3 Skip Street",
    city: "Pune",
    state: "Maharashtra",
    pincode: "411001",
    dematBank: "Skip Bank",
    dpId: "IN300011",
    dematId: "10000011",
  });
  assert.throws(
    () => command(s, operations, "customerOpsApprove", { id: r.id }),
    /verified/i,
  );
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm.cmd test -- --test-name-pattern="operations"`
Expected: FAIL — `Your role cannot perform this action.` for every case, because `customerOpsApprove` is not in `permissions`.

- [ ] **Step 3: Add the role, permissions and commands**

`server/index.mjs:20`:

```javascript
const roles = ["maker", "checker", "operations", "auditor", "admin"];
```

`server/domain.mjs`, in the `permissions` map next to the other customer entries:

```javascript
  customerOpsApprove: ["operations", "admin"],
  customerOpsReject: ["operations", "admin"],
```

Replace the existing `customerApprove` case:

```javascript
    case "customerApprove": {
      const c = find(s.customers, b.id);
      own(u, c);
      check(c.status === "In review", "Customer must be in review.");
      c.status = "Verified";
      c.verifiedBy = u.username;
      /* The code is the customer's own commercial identifier and is allocated here,
         not at creation: a draft that never passes KYC should not consume one. */
      if (!c.customerCode) c.customerCode = allocateCustomerCode(s);
      break;
    }
```

Add the two new cases after it:

```javascript
    /*
     * The operations team's own acceptance, independent of the credit checker's KYC
     * review. This is the stage that creates the customer in SAP; `pre` carries the
     * result of that call, which `prepare` in server/index.mjs made before the
     * transaction opened, because a 30-second network round trip must not be held
     * inside BEGIN IMMEDIATE. In simulation `pre` is undefined and a local reference
     * is written instead.
     */
    case "customerOpsApprove": {
      const c = find(s.customers, b.id);
      check(c.status === "Verified", "Customer must be verified by a checker first.");
      check(
        u.username !== c.createdBy && u.username !== c.verifiedBy,
        "Maker, checker and operations approver must be different users.",
      );
      c.status = "Ops approved";
      c.opsApprovedBy = u.username;
      c.sapCustomer = pre?.sapCustomer || `SIM-C-${c.id}`;
      break;
    }
    case "customerOpsReject": {
      const c = find(s.customers, b.id);
      check(c.status === "Verified", "Only a verified customer can be rejected here.");
      check(
        text(b.reason, "Rejection reason").length >= 5,
        "Enter a rejection reason of at least five characters.",
      );
      c.status = "Draft";
      c.dedupe = "Pending";
      c.verifiedBy = "";
      break;
    }
```

Change the `command` signature to accept `pre`:

```javascript
export function command(s, u, action, b, pre) {
```

- [ ] **Step 4: Run to verify it passes**

Run: `npm.cmd test -- --test-name-pattern="operations|checker verification allocates"`
Expected: PASS

- [ ] **Step 5: Add the role to the login page**

`src/login.jsx:248` — add `"operations"` to the role button list:

```jsx
              {["maker", "checker", "operations", "auditor", "admin"].map((role) => (
```

- [ ] **Step 6: Document the role**

In `README.md`, add a row to the demo user table between `checker` and `auditor`:

```markdown
| operations | LasDemo!2026 | Operations acceptance of onboarded customers; creates the SAP customer |
```

and change the `checker` row's description to end at KYC verification rather than implying it completes onboarding.

- [ ] **Step 7: Run the full suite and build**

Run: `npm.cmd test && npm.cmd run build`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add server/domain.mjs server/index.mjs src/login.jsx README.md tests/policy.test.mjs
git commit -m "feat: add operations role and onboarding approval stage

customerApprove now ends at Verified and allocates the customer code;
customerOpsApprove completes onboarding. SAP creation is wired in later;
this stage writes a local SIM-C- reference for now."
```

---

### Task 3: SAP transport, configuration and the fake SAP test double

Ports DSA's verified transport into LAS. No LAS code calls it yet.

**Files:**
- Create: `server/sap.mjs`
- Create: `config/sap-services.json`
- Create: `config/sap-regions.json`
- Create: `tests/helpers/fake-sap.mjs`
- Create: `tests/sap-transport.test.mjs`
- Modify: `.env.example`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `loadServices(configPath?) -> Map<string, Service>` where `Service = { key, base, client, authHeader, rejectUnauthorized, timeoutMs, description, unavailable? }`
  - `sapRequest(service, method, path, query = "", body = undefined) -> Promise<{ status: number, body: object }>`
  - `resetSession(key) -> void`
  - `UNREACHABLE_MESSAGE`, `NON_JSON_MESSAGE` — exported strings
  - `startFakeSap(options?) -> Promise<{ url, state, close }>` from `tests/helpers/fake-sap.mjs`

- [ ] **Step 1: Port the transport**

Copy `D:/SAP Tool/SAP - DSA Application/server/sap.mjs` to `server/sap.mjs` **verbatim**. Every rule in it was learned from a real DS4 failure; do not simplify it. The only edit: `loadServices`'s default path already resolves `config/sap-services.json` relative to the process working directory, which is correct for LAS too.

- [ ] **Step 2: Write the LAS service registry**

Create `config/sap-services.json`. LAS needs only the business-partner service.

```json
{
  "$comment": [
    "Backend registry for LAS. One entry per reachable backend.",
    "No secret belongs in this file. 'passwordEnv' names an environment variable;",
    "a service whose variable is unset is marked unavailable, not fatal.",
    "The host resolves only on the NIIF network (hosts entry 10.40.1.33) and only",
    "while the VPN tunnel is up; off the tunnel every request reports status 502."
  ],
  "auth": {
    "sap-ds4": {
      "kind": "basic",
      "systemId": "DS4_100_NIIF",
      "user": "FS_DEV3",
      "passwordEnv": "SAP_DS4_100_NIIF_PASSWORD"
    }
  },
  "services": {
    "bp": {
      "kind": "odata",
      "auth": "sap-ds4",
      "client": "100",
      "tlsVerify": false,
      "base": "https://vhnlqds4ap01.sap.niififl.in:44300/sap/opu/odata/SAP/API_BUSINESS_PARTNER",
      "description": "API_BUSINESS_PARTNER (OData V2) — business partner and FI customer creation"
    }
  }
}
```

- [ ] **Step 3: Write the region registry**

Create `config/sap-regions.json`. These are SAP T005S keys for country IN, **not** GST state codes — Maharashtra is `13` in SAP and `27` in a GSTIN. Seed it with the codes observed in live DS4 address data, plus the states the LAS seed uses.

```json
{
  "$comment": [
    "LAS free-text state -> SAP region key (T005S, country IN).",
    "Seeded from codes observed in live DS4 address data. An unlisted state fails",
    "loudly rather than defaulting: a wrong region puts the customer in the wrong",
    "tax jurisdiction. Complete this from T005S before go-live."
  ],
  "regions": {
    "Gujarat": "06",
    "Haryana": "07",
    "Karnataka": "10",
    "Kerala": "11",
    "Maharashtra": "13",
    "Odisha": "15",
    "Punjab": "16",
    "Rajasthan": "17",
    "Tamil Nadu": "19",
    "Telangana": "25",
    "Uttar Pradesh": "21",
    "West Bengal": "24"
  }
}
```

If a state above is not confirmed against T005S on DS4, remove it rather than guess — an absent state fails loudly, a wrong one does not.

- [ ] **Step 4: Port the fake SAP**

Copy `D:/SAP Tool/SAP - DSA Application/tests/helpers/fake-sap.mjs` to `tests/helpers/fake-sap.mjs`. It lives in `tests/helpers/` so `node --test tests/*.test.mjs` does not treat it as a suite.

- [ ] **Step 5: Write the transport tests**

Create `tests/sap-transport.test.mjs`:

```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import {
  loadServices,
  sapRequest,
  resetSession,
  UNREACHABLE_MESSAGE,
  NON_JSON_MESSAGE,
} from "../server/sap.mjs";

async function registry(base, extra = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sap-"));
  const file = path.join(dir, "services.json");
  await writeFile(
    file,
    JSON.stringify({
      auth: { t: { kind: "basic", user: "u", passwordEnv: "LAS_TEST_SAP_PASSWORD" } },
      services: {
        bp: { kind: "odata", auth: "t", client: "100", base, timeoutMs: 1500, ...extra },
      },
    }),
  );
  return file;
}

test("a write fetches a CSRF token first and retries once on 403", async () => {
  process.env.LAS_TEST_SAP_PASSWORD = "secret";
  const fake = await startFakeSap({ rejectFirstWrite: true });
  try {
    const file = await registry(fake.url);
    const bp = loadServices(file).get("bp");
    resetSession("bp");
    const res = await sapRequest(bp, "POST", "A_BusinessPartner", "", { x: 1 });
    assert.equal(res.status, 201);
    assert.equal(fake.state.csrfFetches, 2, "fetched, rejected, refetched");
  } finally {
    await fake.close();
  }
});

test("an unreachable service reports 502 and never leaks the host", async () => {
  process.env.LAS_TEST_SAP_PASSWORD = "secret";
  // Port 1 is reserved and refuses immediately.
  const file = await registry("http://127.0.0.1:1");
  const bp = loadServices(file).get("bp");
  resetSession("bp");
  const res = await sapRequest(bp, "GET", "A_BusinessPartner", "$format=json");
  assert.equal(res.status, 502, "502 is the only status meaning never completed");
  assert.equal(res.body.error.message.value, UNREACHABLE_MESSAGE);
  assert.doesNotMatch(JSON.stringify(res.body), /127\.0\.0\.1|ECONN/);
});

test("a non-JSON body is replaced with a fixed sentence", async () => {
  process.env.LAS_TEST_SAP_PASSWORD = "secret";
  const fake = await startFakeSap({ failWith: { status: 500, raw: "<html>SAP logon vhnlqds4ap01</html>" } });
  try {
    const file = await registry(fake.url);
    const bp = loadServices(file).get("bp");
    resetSession("bp");
    const res = await sapRequest(bp, "GET", "A_BusinessPartner", "$format=json");
    assert.equal(res.body.error.message.value, NON_JSON_MESSAGE);
    assert.doesNotMatch(JSON.stringify(res.body), /vhnlqds4ap01/);
  } finally {
    await fake.close();
  }
});

test("a service whose password is unset is unavailable, not fatal", async () => {
  delete process.env.LAS_TEST_SAP_PASSWORD;
  const file = await registry("http://127.0.0.1:1");
  const bp = loadServices(file).get("bp");
  assert.ok(bp.unavailable, "marked unavailable");
  assert.match(bp.unavailable, /LAS_TEST_SAP_PASSWORD/);
});
```

If the ported `fake-sap.mjs` does not support a `failWith: { status, raw }` shape, extend it to serve a raw non-JSON body for that case, keeping its existing options working.

- [ ] **Step 6: Run the transport tests**

Run: `npm.cmd test -- --test-name-pattern="CSRF|unreachable|non-JSON|password is unset"`
Expected: PASS

- [ ] **Step 7: Document the environment variables**

Append to `.env.example`:

```bash
# SAP integration. Leave SAP_MODE=simulation for local and demo use; onboarding then
# writes a SIM-C- reference and opens no socket. SAP_MODE=live creates a real customer
# in S/4HANA and requires the password below plus the NIIF VPN tunnel.
SAP_MODE=simulation
# SAP_DS4_100_NIIF_PASSWORD=
```

- [ ] **Step 8: Verify no secret is staged**

Run: `git status --porcelain && grep -rn "passwordEnv" config/`
Expected: `.env` is not listed; `config/sap-services.json` names the variable and contains no password.

- [ ] **Step 9: Commit**

```bash
git add server/sap.mjs config/ tests/helpers/fake-sap.mjs tests/sap-transport.test.mjs .env.example
git commit -m "feat: port verified SAP OData transport and service registry

Ported from the DSA application, which verified this transport against NIIF DS4.
502 remains the only status meaning the request never completed; non-JSON bodies
are logged rather than returned. No LAS code calls it yet."
```

---

### Task 4: The SAP customer adapter

The customer analogue of DSA's `vendor.mjs`. Pure module — still not wired into any command.

**Files:**
- Create: `server/customer-sap.mjs`
- Create: `tests/sap-customer.test.mjs`

**Interfaces:**
- Consumes: `loadServices`, `sapRequest` from `server/sap.mjs` (Task 3); the customer record shape from Task 1.
- Produces:
  - `loadRegions(configPath?) -> Map<string,string>`
  - `regionFor(state) -> string` — throws `DomainError` naming the state and the config file when unmapped
  - `externalId(id) -> string` — `String(id).slice(0, 20)`
  - `buildCustomerPayload(customer) -> object`
  - `sapCustomerService(configPath?) -> Service | undefined` — `undefined` unless `SAP_MODE === "live"`; throws 503 when live but unconfigured
  - `createCustomer(customer, service) -> Promise<{ sapCustomer: string, adopted: boolean }>`
  - `sapErrorMessage(body) -> string`
  - `PERSON_GROUPING` — exported so a test can assert the individual refusal

- [ ] **Step 1: Write the failing payload tests**

Create `tests/sap-customer.test.mjs`:

```javascript
import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { buildCustomerPayload, createCustomer, regionFor } from "../server/customer-sap.mjs";

const org = {
  id: "CUS-4A2F9C11",
  name: "Reliance Holdings Private Limited",
  type: "Corporate",
  pan: "AAACR5055K",
  gst: "27AAACR5055K1ZW",
  email: "treasury@example.com",
  phone: "9876500020",
  address: "1 Maker Chambers",
  city: "Mumbai",
  state: "Maharashtra",
  pincode: "400021",
};
const person = { ...org, id: "CUS-8B31D0E2", name: "Anita Sharma", type: "Individual", gst: "" };

test("an organisation payload matches the values observed on DS4", () => {
  const p = buildCustomerPayload(org);
  assert.equal(p.BusinessPartnerCategory, "2");
  assert.equal(p.BusinessPartnerGrouping, "7000");
  assert.equal(p.OrganizationBPName1, "Reliance Holdings Private Limited".slice(0, 40));
  assert.equal(p.BusinessPartnerIDByExtSystem, "CUS-4A2F9C11");
  assert.equal(p.SearchTerm1, "CUS-4A2F9C11");
  assert.deepEqual(p.to_BusinessPartnerRole.results, [{ BusinessPartnerRole: "FLCU00" }]);

  const company = p.to_Customer.to_CustomerCompany.results[0];
  assert.equal(company.CompanyCode, "1000");
  assert.equal(company.ReconciliationAccount, "106040");

  const address = p.to_BusinessPartnerAddress.results[0];
  assert.equal(address.Country, "IN");
  assert.equal(address.Region, "13", "Maharashtra is 13 in SAP, not the GST code 27");
  assert.equal(address.CityName, "Mumbai");
  assert.equal(address.PostalCode, "400021");

  assert.deepEqual(p.to_BusinessPartnerTax.results, [
    { BPTaxType: "IN2", BPTaxNumber: "AAACR5055K" },
    { BPTaxType: "IN3", BPTaxNumber: "27AAACR5055K1ZW" },
  ]);

  assert.equal(p.to_BusinessPartnerBank, undefined, "LAS holds demat details, not a bank account");
  assert.equal(p.to_CustomerSalesArea, undefined, "these customers are FI-only");
  assert.equal(p.CustomerAccountGroup, undefined, "SAP derives it from the grouping");
});

test("a customer with no GST sends only the PAN tax number", () => {
  const p = buildCustomerPayload({ ...org, gst: "" });
  assert.deepEqual(p.to_BusinessPartnerTax.results, [
    { BPTaxType: "IN2", BPTaxNumber: "AAACR5055K" },
  ]);
});

test("a person payload splits the name across FirstName and LastName", () => {
  const p = buildCustomerPayload(person);
  assert.equal(p.BusinessPartnerCategory, "1");
  assert.equal(p.FirstName, "Anita");
  assert.equal(p.LastName, "Sharma");
  assert.equal(p.OrganizationBPName1, undefined);
});

test("an unmapped state is refused by name", () => {
  assert.throws(() => regionFor("Atlantis"), /Atlantis.*sap-regions\.json/s);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm.cmd test -- --test-name-pattern="organisation payload matches"`
Expected: FAIL — cannot find `../server/customer-sap.mjs`.

- [ ] **Step 3: Write the adapter**

Create `server/customer-sap.mjs`:

```javascript
import { readFileSync } from "node:fs";
import { DomainError } from "./domain.mjs";
import { loadServices, sapRequest } from "./sap.mjs";

/*
 * Company-code and grouping data for DS4/100, read from that system on 2026-09-22 by a
 * read-only probe. These are OBSERVED values, not an approved FI design — see
 * docs/SAP-INTEGRATION.md. Changing any of them changes which number range, account
 * group and reconciliation account a real customer is created under.
 */
const COMPANY = { CompanyCode: "1000", ReconciliationAccount: "106040" };
const CUSTOMER_ROLE = "FLCU00";
const ORGANISATION_GROUPING = "7000";
/*
 * UNCONFIRMED. Of 22 natural-person business partners on DS4, none carries a customer
 * role, so there is no observed grouping for an individual customer. 3000 is what person
 * BPs use generally and what the DSA application uses for individual *vendors*, but that
 * is an inference about a different role. An SAP business partner can be blocked or
 * archived and never deleted, so creating an individual under a guessed grouping is not
 * reversible. Live creation of individuals is refused until the SAP team confirms this,
 * at which point delete the refusal in createCustomer.
 */
export const PERSON_GROUPING = "3000";
export const PERSON_GROUPING_CONFIRMED = false;

let regions;
export function loadRegions(configPath) {
  if (configPath) return parseRegions(readFileSync(configPath, "utf8"), configPath);
  if (!regions)
    regions = parseRegions(
      readFileSync(new URL("../config/sap-regions.json", import.meta.url), "utf8"),
      "config/sap-regions.json",
    );
  return regions;
}
function parseRegions(raw, label) {
  const parsed = JSON.parse(raw).regions;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.keys(parsed).length)
    throw new Error(`${label} must define a non-empty "regions" object of state -> SAP region key.`);
  for (const [state, key] of Object.entries(parsed))
    if (typeof key !== "string" || !key.trim())
      throw new Error(`${label}: state "${state}" has no SAP region key.`);
  // State is free text on the LAS form, so match on a trimmed, case-folded key. An
  // unlisted state still fails loudly — the omissions in that file are deliberate.
  return new Map(Object.entries(parsed).map(([s, k]) => [s.trim().toLowerCase(), k]));
}

export function regionFor(state) {
  const key = String(state ?? "").trim();
  const region = loadRegions().get(key.toLowerCase());
  if (!region)
    throw new DomainError(
      `State "${key}" is not mapped to an SAP region. Add it to config/sap-regions.json from T005S.`,
    );
  return region;
}

/* The LAS customer id exactly as it is written to — and filtered on — in
   BusinessPartnerIDByExtSystem, which SAP caps at 20 characters. Both sides must use
   this same value: writing a truncated id while filtering on the full one would make
   the dedupe query never match, so every retry would create a duplicate customer. */
export const externalId = (id) => String(id ?? "").slice(0, 20);

const str = (v) => String(v ?? "").trim();

/** Splits a name across the four 40-character organisation name fields SAP provides. */
function organisationNames(name) {
  const out = {};
  for (let i = 0; i < 4; i++) {
    const part = name.slice(i * 40, (i + 1) * 40);
    if (part) out[`OrganizationBPName${i + 1}`] = part;
  }
  return out;
}

export function buildCustomerPayload(customer) {
  const isPerson = customer.type === "Individual";
  const name = str(customer.name);
  const [first, ...rest] = name.split(/\s+/);
  const tax = [{ BPTaxType: "IN2", BPTaxNumber: str(customer.pan) }];
  if (str(customer.gst)) tax.push({ BPTaxType: "IN3", BPTaxNumber: str(customer.gst) });
  return {
    BusinessPartnerCategory: isPerson ? "1" : "2",
    BusinessPartnerGrouping: isPerson ? PERSON_GROUPING : ORGANISATION_GROUPING,
    ...(isPerson
      ? { FirstName: first.slice(0, 40), LastName: (rest.join(" ") || first).slice(0, 40) }
      : organisationNames(name)),
    SearchTerm1: externalId(customer.id),
    BusinessPartnerIDByExtSystem: externalId(customer.id),
    CorrespondenceLanguage: "EN",
    to_BusinessPartnerRole: { results: [{ BusinessPartnerRole: CUSTOMER_ROLE }] },
    to_BusinessPartnerAddress: {
      results: [
        {
          Country: "IN",
          Region: regionFor(customer.state),
          CityName: str(customer.city).slice(0, 40),
          PostalCode: str(customer.pincode).slice(0, 10),
          StreetName: str(customer.address).slice(0, 60),
          Language: "EN",
          to_EmailAddress: {
            results: [
              { EmailAddress: str(customer.email).slice(0, 241), IsDefaultEmailAddress: true },
            ],
          },
          to_MobilePhoneNumber: {
            results: [
              {
                DestinationLocationCountry: "IN",
                PhoneNumber: str(customer.phone).slice(0, 30),
                IsDefaultPhoneNumber: true,
              },
            ],
          },
        },
      ],
    },
    to_BusinessPartnerTax: { results: tax },
    to_Customer: { to_CustomerCompany: { results: [{ ...COMPANY }] } },
  };
}

export function sapErrorMessage(body) {
  const error = body?.error;
  const details = error?.innererror?.errordetails;
  if (Array.isArray(details) && details.length && details[0]?.message)
    return String(details[0].message);
  const value = error?.message?.value ?? error?.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  return "SAP rejected the customer creation without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).";
}

let registry;
export function sapCustomerService(configPath) {
  if (process.env.SAP_MODE !== "live") return undefined;
  const services = configPath ? loadServices(configPath) : (registry ??= loadServices());
  const service = services.get("bp");
  if (!service)
    throw new DomainError('SAP service "bp" is not defined in config/sap-services.json', 503);
  if (service.unavailable)
    throw new DomainError(`SAP is not configured. ${service.unavailable}`, 503);
  return service;
}

/*
 * Looks up the business partner already carrying this LAS customer id. Returns the
 * BusinessPartner number, or null when SAP answered with no matching row.
 *
 * A failed query (any non-200, including a 502 transport failure) THROWS rather than
 * returning null: "the query failed" must never be treated as "the customer does not
 * exist", or a failed dedupe check would fall through to a duplicate-creating POST.
 */
async function findByExternalId(customerId, service) {
  const id = externalId(customerId);
  const literal = id.replace(/'/g, "''");
  const query = `$filter=BusinessPartnerIDByExtSystem eq '${encodeURIComponent(literal)}'&$select=BusinessPartner&$format=json`;
  const res = await sapRequest(service, "GET", "A_BusinessPartner", query);
  if (res.status !== 200)
    throw new DomainError(
      `Could not check whether this customer already exists in SAP: ${sapErrorMessage(res.body)}`,
      503,
    );
  const results = res.body?.d?.results ?? [];
  // The idempotency design rests on "one LAS id => at most one business partner". If a
  // hand-created BP or a partially completed earlier run has broken that, picking one
  // arbitrarily would report success against a customer nobody chose. Stop and name both.
  if (results.length > 1)
    throw new DomainError(
      `SAP holds ${results.length} business partners for LAS customer ${id} (${results
        .map((r) => r.BusinessPartner)
        .join(", ")}). Resolve the duplicate in SAP before retrying — LAS will not choose between them.`,
      409,
    );
  return results[0]?.BusinessPartner ?? null;
}

/**
 * Creates the SAP customer for a LAS customer, exactly once.
 *
 * Idempotency: the LAS customer id travels in BusinessPartnerIDByExtSystem, so an
 * uncertain outcome is resolved by asking SAP what it committed rather than by
 * reposting. This is why a timeout is safe — a blind retry could create a duplicate.
 */
export async function createCustomer(customer, service) {
  if (customer.type === "Individual" && !PERSON_GROUPING_CONFIRMED)
    throw new DomainError(
      "The SAP business partner grouping for an individual customer is not confirmed, so LAS will not create one. Confirm the grouping with the SAP team (see docs/SAP-INTEGRATION.md), then enable it in server/customer-sap.mjs. Organisations are unaffected.",
      501,
    );

  const existing = await findByExternalId(customer.id, service);
  if (existing) return { sapCustomer: String(existing), adopted: true };

  const res = await sapRequest(
    service,
    "POST",
    "A_BusinessPartner",
    "",
    buildCustomerPayload(customer),
  );

  if (res.status === 201) {
    const number = res.body?.d?.BusinessPartner;
    if (!number)
      throw new DomainError(
        "SAP returned 201 without a business partner number in the response body",
        500,
      );
    return { sapCustomer: String(number), adopted: false };
  }

  // The request never completed. SAP may or may not have committed; ask rather than
  // repost. A failed reconciliation must not be read as "nothing was committed" either.
  if (res.status === 502) {
    let committed = null;
    try {
      committed = await findByExternalId(customer.id, service);
    } catch {
      committed = null;
    }
    if (committed) return { sapCustomer: String(committed), adopted: true };
    throw new DomainError(
      `SAP could not be reached: ${sapErrorMessage(res.body)} A customer may already have been created in SAP — verify before retrying.`,
      503,
    );
  }
  throw new DomainError(sapErrorMessage(res.body));
}
```

`DomainError` is already exported from `server/domain.mjs:9` as `constructor(message, status = 400)`, and `server/index.mjs` already reads `.status` when building the response, so the 404/409/501/503 codes above surface correctly with no further change.

- [ ] **Step 4: Run the payload tests**

Run: `npm.cmd test -- --test-name-pattern="payload|unmapped state"`
Expected: PASS

- [ ] **Step 5: Write the failing idempotency tests**

Append to `tests/sap-customer.test.mjs`:

```javascript
import { loadServices } from "../server/sap.mjs";
import { writeFile, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function service(base, opts = {}) {
  process.env.LAS_TEST_SAP_PASSWORD = "secret";
  const dir = await mkdtemp(path.join(os.tmpdir(), "las-sapc-"));
  const file = path.join(dir, "services.json");
  await writeFile(
    file,
    JSON.stringify({
      auth: { t: { kind: "basic", user: "u", passwordEnv: "LAS_TEST_SAP_PASSWORD" } },
      services: { bp: { kind: "odata", auth: "t", client: "100", base, timeoutMs: 1500, ...opts } },
    }),
  );
  return loadServices(file).get("bp");
}

test("a new customer is created with exactly one POST", async () => {
  const fake = await startFakeSap();
  try {
    const r = await createCustomer(org, await service(fake.url));
    assert.equal(r.adopted, false);
    assert.equal(fake.state.posts.length, 1);
    assert.ok(r.sapCustomer);
  } finally {
    await fake.close();
  }
});

test("an existing partner is adopted without a POST", async () => {
  const fake = await startFakeSap({
    existing: [{ BusinessPartner: "700000042", BusinessPartnerIDByExtSystem: org.id }],
  });
  try {
    const r = await createCustomer(org, await service(fake.url));
    assert.equal(r.adopted, true);
    assert.equal(r.sapCustomer, "700000042");
    assert.equal(fake.state.posts.length, 0, "no POST when one already exists");
  } finally {
    await fake.close();
  }
});

test("two partners for one LAS id stop the run naming both", async () => {
  const fake = await startFakeSap({
    existing: [
      { BusinessPartner: "700000042", BusinessPartnerIDByExtSystem: org.id },
      { BusinessPartner: "700000043", BusinessPartnerIDByExtSystem: org.id },
    ],
  });
  try {
    await assert.rejects(() => createCustomer(org, service(fake.url).then((s) => s)), /700000042.*700000043/s);
    assert.equal(fake.state.posts.length, 0);
  } finally {
    await fake.close();
  }
});

test("a failed dedupe query throws and sends no POST", async () => {
  // Unreachable: the GET returns 502, which must not be read as "no existing customer".
  const svc = await service("http://127.0.0.1:1");
  await assert.rejects(() => createCustomer(org, svc), /Could not check whether/i);
});

test("an individual is refused while the person grouping is unconfirmed", async () => {
  const fake = await startFakeSap();
  try {
    await assert.rejects(
      () => createCustomer(person, service(fake.url).then((s) => s)),
      /grouping for an individual/i,
    );
    assert.equal(fake.state.posts.length, 0);
  } finally {
    await fake.close();
  }
});
```

Where a test passes `service(...)` as a promise, await it into a variable first; the inline form above is shorthand — resolve it before calling `createCustomer`.

- [ ] **Step 6: Run the idempotency tests**

Run: `npm.cmd test -- --test-name-pattern="exactly one POST|adopted|two partners|failed dedupe|individual is refused"`
Expected: PASS. If the ported fake does not expose `existing` or `posts` in the shape used, adapt the *test* to the fake's actual API rather than weakening the assertions.

- [ ] **Step 7: Run the full suite**

Run: `npm.cmd test`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add server/customer-sap.mjs tests/sap-customer.test.mjs
git commit -m "feat: add SAP customer adapter for API_BUSINESS_PARTNER

FLCU00 role, to_Customer deep insert, company 1000 / recon 106040 as observed on
DS4. Dedupes on BusinessPartnerIDByExtSystem and reconciles on timeout rather than
reposting. Individuals are refused in live mode until the person grouping is
confirmed; no natural person on DS4 carries a customer role."
```

---

### Task 5: Wire SAP creation into the operations approval

Adds the pre-transaction hook, the in-flight claim and the audit rows. This is where the feature becomes real.

**Files:**
- Modify: `server/index.mjs` (the `/api/command` block, lines 144-159)
- Modify: `server/domain.mjs` (export a `prepare` helper, or create it in index.mjs — see step 3)
- Modify: `README.md` (server environment list)
- Test: `tests/sap-customer.test.mjs`, `tests/api.test.mjs`

**Interfaces:**
- Consumes: `createCustomer`, `sapCustomerService` (Task 4); `command(s, u, action, b, pre)` (Task 2).
- Produces:
  - `prepareCommand(s, u, action, b) -> Promise<undefined | { sapCustomer, adopted }>` exported from `server/customer-sap.mjs`
  - Audit actions `SAP_CUSTOMER_CREATED`, `SAP_CUSTOMER_FAILED`, `SAP_CUSTOMER_ORPHANED`

- [ ] **Step 1: Write the failing integration tests**

Append to `tests/sap-customer.test.mjs`:

```javascript
import { prepareCommand } from "../server/customer-sap.mjs";

test("simulation mode opens no socket and returns no SAP result", async () => {
  process.env.SAP_MODE = "simulation";
  const s = seed();
  const c = verifiedCustomerFixture(s);
  const pre = await prepareCommand(s, { username: "ops", role: "operations" }, "customerOpsApprove", { id: c.id });
  assert.equal(pre, undefined, "no SAP call in simulation");
});

test("live mode without a password refuses rather than falling back", async () => {
  process.env.SAP_MODE = "live";
  delete process.env.SAP_DS4_100_NIIF_PASSWORD;
  const s = seed();
  const c = verifiedCustomerFixture(s);
  await assert.rejects(
    () => prepareCommand(s, { username: "ops", role: "operations" }, "customerOpsApprove", { id: c.id }),
    /not configured|SAP_DS4_100_NIIF_PASSWORD/i,
  );
  process.env.SAP_MODE = "simulation";
});

test("a second concurrent approval is refused while one is in flight", async () => {
  process.env.SAP_MODE = "live";
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const fake = await startFakeSap({ hangPost: true });
  try {
    const s = seed();
    const c = verifiedCustomerFixture(s);
    const u = { username: "ops", role: "operations" };
    const first = prepareCommand(s, u, "customerOpsApprove", { id: c.id }, fake.url);
    await assert.rejects(
      () => prepareCommand(s, u, "customerOpsApprove", { id: c.id }, fake.url),
      /already in progress/i,
    );
    fake.state.hangPost = false;
    await first.catch(() => {});
  } finally {
    await fake.close();
    process.env.SAP_MODE = "simulation";
  }
});
```

Add a `verifiedCustomerFixture(s)` helper to this file, building a customer through `customerCreate` → `customerDedupe` → `documentAdd` × 4 → `customerSubmit` → `customerApprove`, identical in shape to `verifiedCustomer` in `tests/policy.test.mjs`. Repeat it rather than sharing it across suites; the two files are read independently.

`prepareCommand` takes an optional final `configPath` argument so a test can point it at a temporary registry without touching `config/sap-services.json`.

- [ ] **Step 2: Run to verify it fails**

Run: `npm.cmd test -- --test-name-pattern="simulation mode opens no socket"`
Expected: FAIL — `prepareCommand` is not exported.

- [ ] **Step 3: Write the prepare hook**

Append to `server/customer-sap.mjs`:

```javascript
/*
 * Guards a customer for the duration of an in-flight SAP creation. Deliberately a
 * per-process, in-memory Set rather than a persisted flag: LAS runs as a single Node
 * process, and unlike a persisted marker this clears itself on restart, so a crash
 * mid-call can never wedge a customer permanently. A persisted claim would need its own
 * expiry logic and would trade this problem for a worse one. If LAS is ever run
 * multi-process, this must become a database-level claim.
 */
const inFlight = new Set();

/**
 * Runs the slow, outward-facing part of a command BEFORE the SQLite transaction opens.
 * `command()` is synchronous and runs inside BEGIN IMMEDIATE; holding that open across a
 * 30-second SAP round trip would block every other writer.
 *
 * Returns undefined for every action that does not talk to SAP, and in simulation mode,
 * so the caller's fast path is unchanged.
 */
export async function prepareCommand(s, u, action, b, configPath) {
  if (action !== "customerOpsApprove") return undefined;
  const service = sapCustomerService(configPath);
  if (!service) return undefined;

  const customer = s.customers.find((c) => c.id === b.id);
  if (!customer) throw new DomainError("Record not found.", 404);
  // Re-check the gate before spending a SAP call. command() checks it again inside the
  // transaction; this one only avoids a pointless round trip.
  if (customer.status !== "Verified")
    throw new DomainError("Customer must be verified by a checker first.");

  // Claim before the network call: two overlapping approvals (a double-click on a slow
  // SAP call is the realistic trigger) would otherwise both pass the checks above and
  // both reach SAP, creating two business partners for one LAS customer.
  if (inFlight.has(b.id))
    throw new DomainError("SAP customer creation is already in progress for this customer.", 409);
  inFlight.add(b.id);
  try {
    return await createCustomer(customer, service);
  } finally {
    inFlight.delete(b.id);
  }
}
```

- [ ] **Step 4: Run the integration tests**

Run: `npm.cmd test -- --test-name-pattern="simulation mode opens no socket|without a password refuses|concurrent approval"`
Expected: PASS

- [ ] **Step 5: Call the hook from the request path**

In `server/index.mjs`, import at the top:

```javascript
import { prepareCommand } from "./customer-sap.mjs";
```

Replace the `/api/command` block body (lines 144-159) with:

```javascript
      if (route === "/api/command" && req.method === "POST") {
        const b = await body(req);
        /* The SAP call happens here, before the transaction opens: command() is
           synchronous and runs inside BEGIN IMMEDIATE, and holding a SQLite write
           transaction open across a network round trip would block every other writer.
           prepareCommand returns undefined for every action that does not talk to SAP. */
        const pre = await prepareCommand(read(), u, b.action, b.payload || {});
        db.exec("BEGIN IMMEDIATE");
        try {
          const s = read();
          const result = command(s, u, b.action, b.payload || {}, pre);
          db.prepare("UPDATE workspace SET state=? WHERE id=1").run(JSON.stringify(s));
          db.exec("COMMIT");
          return send(res, 200, { ok: true, ...result });
        } catch (e) {
          db.exec("ROLLBACK");
          /* SAP committed but the local transaction did not. That customer now exists in
             SAP and must never be invisible to LAS, so record it in its own transaction
             before the error propagates. An SAP business partner cannot be deleted. */
          if (pre?.sapCustomer) {
            db.exec("BEGIN IMMEDIATE");
            try {
              const s = read();
              const c = s.customers.find((x) => x.id === b.payload?.id);
              if (c) c.sapCustomerOrphaned = pre.sapCustomer;
              s.audit.unshift({
                id: `AUD-${randomUUID().slice(0, 8).toUpperCase()}`,
                at: new Date().toISOString(),
                actor: u.username,
                action: "SAP_CUSTOMER_ORPHANED",
                entity: b.payload?.id || "Workspace",
                detail: `SAP customer ${pre.sapCustomer} ${pre.adopted ? "already existed and was adopted" : "was created"} but the approval was not committed: ${e.message}`,
              });
              db.prepare("UPDATE workspace SET state=? WHERE id=1").run(JSON.stringify(s));
              db.exec("COMMIT");
            } catch {
              db.exec("ROLLBACK");
            }
          }
          throw e;
        }
      }
```

Ensure `randomUUID` is imported in `server/index.mjs` from `node:crypto`.

- [ ] **Step 6: Record the success and failure audit rows**

In `server/domain.mjs`, in the `customerOpsApprove` case, after setting `c.sapCustomer`:

```javascript
      if (pre?.sapCustomer)
        audit(
          s,
          u,
          "SAP_CUSTOMER_CREATED",
          c.id,
          `${pre.sapCustomer}${pre.adopted ? " (existing partner adopted)" : ""}`,
        );
```

In `prepareCommand`, wrap the `createCustomer` call so a failure is visible. Because `prepareCommand` runs outside any transaction and has no writer, it cannot append to the audit itself; instead it re-throws after logging:

```javascript
    try {
      return await createCustomer(customer, service);
    } catch (error) {
      console.error(`SAP_CUSTOMER_FAILED ${b.id}: ${error.message}`);
      throw error;
    }
```

- [ ] **Step 7: Verify an existing command is unaffected**

Run: `npm.cmd test -- tests/api.test.mjs`
Expected: PASS — `prepareCommand` returns `undefined` for every other action, so the request path is unchanged.

- [ ] **Step 8: Document the environment**

In `README.md`, in the server environment sentence, add `SAP_MODE` and `SAP_DS4_100_NIIF_PASSWORD` alongside `PORT`, `LAS_DATA_DIR` and `LAS_DEMO_PASSWORD`, and state that `simulation` is the default and that live mode needs the NIIF VPN.

- [ ] **Step 9: Run the full suite and build**

Run: `npm.cmd test && npm.cmd run build`
Expected: PASS

- [ ] **Step 10: Commit**

```bash
git add server/index.mjs server/customer-sap.mjs server/domain.mjs README.md tests/sap-customer.test.mjs
git commit -m "feat: create the SAP customer at the operations approval

The SAP call runs before BEGIN IMMEDIATE so a 30s round trip cannot block other
writers. An in-flight claim stops a double-click creating two business partners,
and a commit that fails after SAP succeeded records SAP_CUSTOMER_ORPHANED."
```

---

### Task 6: Customer code and SAP customer columns

**Files:**
- Modify: `src/main.jsx` — column sets at lines 412 (`mc`), 448 (`cc`), 476 (`lc`), 522 (`cols`); inline `label: "Customer"` definitions at lines 1026, 1095, 1180, 1239, 1436, 1497, 1550, 3086; the customer detail modal around line 2038
- Modify: `src/reports.jsx` — the local `customerName` helper, lines 85-133
- Test: `tests/ui.test.mjs`

**Interfaces:**
- Consumes: `customerCode` and `sapCustomer` on every customer (Task 1).
- Produces: a `customerCode` value on the row objects returned by `customerRows`, `proposalRows`, `colRows` and the loan rows, so every table can render it.

- [ ] **Step 1: Write the failing render assertion**

`tests/ui.test.mjs` is a single JSDOM + esbuild test that navigates by setting
`dom.window.location.hash` and waits with its own `until(fn)` helper. There is no
`renderApp` helper — extend the existing test rather than adding a new one.

Inside that test, immediately after the existing `for (const hash of [...])` loop that
visits every screen, insert:

```javascript
  // The customer code and the SAP customer number are separate columns from the
  // internal id, and from each other.
  dom.window.location.hash = "customers";
  await until(() => doc.querySelector(".panel table th"));
  const customerHeaders = [...doc.querySelectorAll(".panel table th")].map((th) =>
    th.textContent.trim(),
  );
  for (const label of ["Customer ID", "Customer code", "SAP customer"])
    assert.ok(
      customerHeaders.includes(label),
      `${label} column missing; saw ${customerHeaders.join(", ")}`,
    );

  // A seeded, fully onboarded customer shows both codes rather than a dash.
  const firstRow = [...doc.querySelectorAll(".panel table tbody tr")][0];
  const cells = [...firstRow.querySelectorAll("td")].map((td) => td.textContent.trim());
  assert.ok(
    cells.some((v) => /^LASC-\d{6}$/.test(v)),
    `no customer code in the first row: ${cells.join(" | ")}`,
  );
  assert.ok(
    cells.some((v) => v.startsWith("SIM-C-")),
    `no SAP customer in the first row: ${cells.join(" | ")}`,
  );
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm.cmd test -- tests/ui.test.mjs`
Expected: FAIL — `Customer code column missing; saw Customer ID, Customer, Type, PAN, …`

- [ ] **Step 3: Add both columns to the customers column set**

In `src/main.jsx`, in `const cc = [` (line 448), insert after the `id` entry:

```javascript
    { key: "customerCode", label: "Customer code", render: (r) => r.customerCode || "—" },
    { key: "sapCustomer", label: "SAP customer", render: (r) => r.sapCustomer || "—" },
```

- [ ] **Step 4: Expose the code on the other row builders**

Extend the existing helper near line 182:

```javascript
  const customerFor = (pid) => customer(proposal(pid)?.customerId),
    customerCodeOf = (pid) => customerFor(pid)?.customerCode || "—";
```

In `proposalRows` (line 379) add `customerCode: customer(p.customerId)?.customerCode || "—",`.
In `colRows` (line 387) add `customerCode: customerCodeOf(c.proposalId),`.
In the loan rows (line 404) add `customerCode: customerCodeOf(l.proposalId),`.

- [ ] **Step 5: Add the column to the eleven remaining tables**

Immediately after each `{ ... label: "Customer" ... }` entry at lines 412 (`mc`), 476 (`lc`), 522 (`cols`), 1026, 1095, 1180, 1239, 1436, 1497, 1550 and 3086, insert:

```javascript
                  { key: "customerCode", label: "Customer code" },
```

matching each site's indentation. Where a table's rows are not one of the four builders above, add `customerCode: customerCodeOf(r.proposalId)` to that table's own row mapping so the key resolves; a column whose key is absent renders blank, which would be a silent failure.

- [ ] **Step 6: Add the chips to the detail modal**

In the customer modal (around line 2038), replace the `sub` assignment and add the codes to the heading:

```jsx
      sub = `${c.id} · Customer onboarding`;
      body = (
        <>
          <div className="detail-heading">
            {c.customerCode && <span className="mono">Code {c.customerCode}</span>}
            {c.sapCustomer && <span className="mono">SAP {c.sapCustomer}</span>}
            <Badge>{c.status}</Badge>
            <Badge>{c.dedupe}</Badge>
          </div>
```

In the `details([...])` list, replace `["SAP reference", c.sapRef]` with:

```javascript
            ["Customer code", c.customerCode],
            ["SAP customer", c.sapCustomer],
            ["Verified by", c.verifiedBy],
            ["Operations approval", c.opsApprovedBy],
            ["City / State / Pincode", [c.city, c.state, c.pincode].filter(Boolean).join(" / ")],
```

- [ ] **Step 7: Add the code to the reports**

In `src/reports.jsx`, extend the local helper (line 85) to resolve the record rather than only the name:

```javascript
  const customerOf = (pid) =>
    data.customers.find(
      (c) => c.id === data.proposals.find((p) => p.id === pid)?.customerId,
    );
  const customerName = (pid) => customerOf(pid)?.name;
  const customerCode = (pid) => customerOf(pid)?.customerCode || "—";
```

Add `customerCode: customerCode(r.proposalId),` beside each existing `customer:` assignment (lines 91, 96, 113, 129), and `customerCode: c.customerCode || "—",` in the `reconciliation` map (line 133). Add a `{ key: "customerCode", label: "Customer code" }` column to each of those report definitions.

- [ ] **Step 8: Run the tests and build**

Run: `npm.cmd test && npm.cmd run build`
Expected: PASS

- [ ] **Step 9: Verify in the running app**

Run: `npm.cmd start`, open http://127.0.0.1:3016, log in as `maker`, and confirm the customers table shows Customer ID, Customer code and SAP customer as three columns, and that the collateral, applications and loan tables each show a Customer code column with a real value rather than blanks.

- [ ] **Step 10: Commit**

```bash
git add src/main.jsx src/reports.jsx tests/ui.test.mjs
git commit -m "feat: show the customer code and SAP customer as separate columns

Both in the customers table and the customer master report, and the LAS code in
every other table that shows a customer."
```

---

### Task 7: DSA typography

The broadest visual change and the one CSS cannot verify by reading. Accepted on screenshots.

**Files:**
- Modify: `src/styles.css`, `src/shell.css`, `src/login.css`

**Interfaces:**
- Consumes: nothing. Produces nothing consumed by other tasks.

- [ ] **Step 1: Capture the before screenshots**

With the app running (`npm.cmd start`, http://127.0.0.1:3016), capture each main screen — Overview, Customers, Applications, Collateral, Loans, Reports, Settings — in **both** light and dark mode, into `.playwright-mcp/` with a `before-` prefix.

- [ ] **Step 2: Record the current distribution**

Run:

```bash
cat src/styles.css src/shell.css src/login.css | grep -o "font-size: *[0-9.]*px" | tr -d ' ' | sed 's/font-size://' | sort | uniq -c | sort -rn
```

Expected, matching the spec: 38 at 10px, 31 at 11px, 19 at 9px, 18 at 12px, 7 at 8px, 3 each at 9.5px and 10.5px.

- [ ] **Step 3: Apply the named rule changes**

In `src/styles.css`:

| Selector | From | To |
| --- | --- | --- |
| `h1` | `font-size: 24px` | `font-size: 23px` |
| `h2` | `font-size: 21px` | `font-size: 18px` |
| `table` | `font-size: 11px` | `font-size: 12px` |
| `th` | `font-size: 9px` | `font-size: 10px` |
| `th` | `padding: 12px 16px` | `padding: 9px 14px` |
| `td` | `padding: 15px 16px` | `padding: 10px 14px` |
| `input, select, textarea` | `min-height: 36px` | `min-height: 32px` |

Leave the 13px root size, the Inter family, `h3` at 13px and `small` at 11px untouched — they already match DSA.

- [ ] **Step 4: Shift the remaining small-text scale**

Apply to every **remaining** `font-size` declaration in `src/styles.css`, `src/shell.css` and `src/login.css` — that is, every one not already changed in step 3:

| From | To |
| --- | --- |
| `8px` | `10px` |
| `9px` | `10px` |
| `9.5px` | `10.5px` |
| `10px` | `11px` |
| `10.5px` | `11.5px` |

Sizes of 11px and above are unchanged. `src/reports.css` has no declaration below 11px and is not touched.

Apply the larger values first (10.5 → 11.5, then 10 → 11, then 9.5 → 10.5, then 9 → 10, then 8 → 10) so a value is not shifted twice by a later rule.

- [ ] **Step 5: Verify the resulting distribution**

Run the command from step 2 again.
Expected: 26 at 10px, 11 at 10.5px, 69 at 11px, 7 at 11.5px — against DSA's 24 / 8 / 61 / 20. Numbers within a few of these are correct; a count of 0 at 10px, or any remaining 8px or 9px value, means a substitution was missed.

Run: `grep -n "font-size: *[89]\(\.5\)\?px" src/styles.css src/shell.css src/login.css`
Expected: no output.

- [ ] **Step 6: Build**

Run: `npm.cmd run build`
Expected: PASS

- [ ] **Step 7: Capture the after screenshots and compare**

Capture the same seven screens in both modes with an `after-` prefix. Compare each pair. Look specifically for: table rows that now overflow their container, badges or stat captions whose text wraps where it did not, buttons whose label no longer fits, and the sidebar rail at its collapsed width. Fix any regression by adjusting that specific rule, not by reverting the scale.

- [ ] **Step 8: Run the full suite**

Run: `npm.cmd test`
Expected: PASS

- [ ] **Step 9: Commit**

```bash
git add src/styles.css src/shell.css src/login.css
git commit -m "style: bring typography onto the DSA scale

Table, heading and input sizes matched to the DSA application, and the small-text
scale shifted one step so the distribution matches DSA's rather than sitting a
step below it. Verified on before/after screenshots in both themes."
```

---

### Task 8: Correct the integration-boundary claims

`docs/integrations.md` currently promises that no code in the application sends customer information to an external service. That stops being true at Task 5. This task is separate because it is one reviewable claim about truthfulness, not a code change.

**Files:**
- Create: `docs/SAP-INTEGRATION.md`
- Modify: `docs/integrations.md` (opening paragraph and the SAP S/4HANA row)
- Modify: `docs/requirements.md` (the LAS Process A3:C9 row)

- [ ] **Step 1: Write the SAP integration record**

Create `docs/SAP-INTEGRATION.md` recording, at minimum:

- The target system: `https://vhnlqds4ap01.sap.niififl.in:44300/sap/opu/odata/SAP/API_BUSINESS_PARTNER`, NIIF DS4, client 100, OData V2, basic auth, self-signed TLS. It resolves only via the `hosts` entry `10.40.1.33` and only while the NIIF VPN tunnel is up; off the tunnel every request reports 502.
- The probe findings of 2026-09-22, copied from spec section 1.1 — `A_Customer` is `sap:creatable="false"`; role `FLCU00`; grouping and account group `7000`; company code `1000`; reconciliation account `106040`; PAN as `IN2` and GSTIN as `IN3`.
- That `1000` and `106040` are **observed** values, not an approved FI design.
- The open decision: no natural person on DS4 carries a customer role, so `PERSON_GROUPING` is unconfirmed and individual customers are refused in live mode. Name what is needed to close it and where the one-line change is (`PERSON_GROUPING_CONFIRMED` in `server/customer-sap.mjs`).
- That `config/sap-regions.json` holds SAP T005S region keys, not GST state codes, and that it is incomplete by design.

- [ ] **Step 2: Correct the integrations guarantee**

In `docs/integrations.md`, the opening sentence — "No code in this application sends customer information or financial instructions to an external service" — is now false. Replace it with a statement that customer creation posts to SAP `API_BUSINESS_PARTNER` when `SAP_MODE=live`, that this is the only outbound integration, and that every other provider in the table remains a local simulation.

Update the SAP S/4HANA row: local behavior becomes "Live FI customer creation via API_BUSINESS_PARTNER under SAP_MODE=live; journal postings remain local SIM references". Leave the "required for live implementation" column's remaining items — the FI design, idempotency and reconciliation contract for *postings* are still open.

- [ ] **Step 3: Correct the requirements traceability**

In `docs/requirements.md`, the LAS Process A3:C9 row says "simulated SAP business partner reference. API verification is not connected." Both clauses are now false for customer creation. Rewrite the row to describe the live customer creation, the operations approval stage, and the customer code, and note that individuals are not yet creatable in live mode.

- [ ] **Step 4: Check no other document makes the old claim**

Run: `grep -rn "no code\|No code\|not connected\|SIM-BP" README.md docs/ --include=*.md`
Expected: every hit is either corrected or genuinely still true. `README.md`'s closing paragraph about production readiness stays; its "All financial operations in this build are local simulations" sentence must be narrowed to exclude customer creation.

- [ ] **Step 5: Commit**

```bash
git add docs/
git commit -m "docs: correct the integration boundary for live SAP customer creation

integrations.md promised that no code sends customer information to an external
service. That is no longer true, so it is rewritten rather than left standing.
Adds docs/SAP-INTEGRATION.md with the probe findings and the open person-grouping
decision."
```

---

## Self-Review

**1. Spec coverage**

| Spec section | Task |
| --- | --- |
| 1.1 Probe findings | Recorded in Task 8 step 1; values used in Task 4 step 3 |
| 1.2 Reachability | Task 3 step 2 config comment; Task 8 step 1 |
| 2 Scope | Global Constraints; no task gates `proposalCreate` |
| 3.1 New fields | Task 1 steps 3, 7 |
| 3.2 Code allocation | Task 1 step 3 (`allocateCustomerCode`); Task 2 step 3 (allocation site) |
| 3.3 Address fields | Task 1 steps 7; Task 3 step 3 (regions) |
| 3.4 Migration | Task 1 steps 1-4 |
| 3.5 Seed data | Task 1 step 9 |
| 4.1 Files | Tasks 3 and 4 |
| 4.2 Transport | Task 3 steps 1, 5 |
| 4.3 Payload | Task 4 steps 1, 3 |
| 4.4 Idempotency | Task 4 steps 3, 5 |
| 4.5 Person grouping | Task 4 step 3 (`PERSON_GROUPING_CONFIRMED`), step 5 test |
| 4.6 Modes | Task 3 step 7; Task 5 step 1 tests |
| 4.7 Concurrency | Task 5 steps 3, 5 |
| 4.8 Audit | Task 5 steps 5, 6 |
| 5.1-5.2 Ops flow and commands | Task 2 step 3 |
| 5.3 User interface | Task 6 step 6 |
| 6 Columns | Task 6 |
| 7 Typography | Task 7 |
| 8 Testing | Distributed across every task; fake SAP in Task 3 step 4 |
| 9 Documentation | Task 2 step 6, Task 3 step 7, Task 5 step 8, Task 8 |
| 10 Risks | Handled in the tasks named in the spec's own table |
| 11 Not a git repository | Task 0 |

No gap.

**2. Placeholder scan**

No "TBD", "implement later", "handle edge cases" or "similar to Task N". Every code step carries the actual code.

Two steps deliberately instruct adaptation rather than prescribing exact text — Task 3 step 5 (extend the fake if it lacks a `failWith: { status, raw }` shape) and Task 4 step 6 (adapt the tests to the fake's real API) — because both depend on `tests/helpers/fake-sap.mjs`, a file ported in Task 3 whose exact option names are read at implementation time. Each states what must not be weakened: the assertions stay, the fake bends.

Everything else is resolved against the real code rather than deferred: `DomainError(message, status = 400)` is confirmed at `server/domain.mjs:9`, and Task 6's render assertion is written against `tests/ui.test.mjs`'s actual JSDOM/hash-navigation harness rather than an invented helper.

**3. Type consistency**

- `allocateCustomerCode(s)` — defined Task 1 step 3, used Task 2 step 3. Consistent.
- `command(s, u, action, b, pre)` — fifth parameter added Task 2 step 3, supplied Task 5 step 5. Consistent.
- `createCustomer` returns `{ sapCustomer, adopted }` — Task 4 step 3; read as `pre?.sapCustomer` and `pre.adopted` in Task 5 steps 5, 6, and as `r.adopted` in Task 4 step 5. Consistent. Note it does **not** return `bankPending`, unlike DSA's `createVendor`, because LAS sends no bank node.
- `prepareCommand(s, u, action, b, configPath)` — defined Task 5 step 3, called with four arguments from `server/index.mjs` (step 5) and five from the tests (step 1). The fifth is optional. Consistent.
- `sapCustomerService(configPath)` — defined Task 4 step 3, called Task 5 step 3. Consistent.
- Customer field names `customerCode`, `sapCustomer`, `verifiedBy`, `opsApprovedBy`, `city`, `state`, `pincode` — identical in Tasks 1, 2, 4, 6. `sapRef` appears only as the migration source in Task 1 and as text to remove in Tasks 6 and 8.
- Status strings `"Draft"`, `"In review"`, `"Verified"`, `"Ops approved"` — identical in Tasks 1, 2, 5.
- Audit action names `SAP_CUSTOMER_CREATED` / `_FAILED` / `_ORPHANED` — Task 5 steps 5, 6 and the spec's 4.8. Consistent.
