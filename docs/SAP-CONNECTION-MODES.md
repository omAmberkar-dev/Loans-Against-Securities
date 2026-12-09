# SAP connection modes: direct | bridge | relay

Status: **agreed design, not yet implemented** (2026-12-08; decisions at the end). Replaces `SAP_TRANSPORT` and the browser-side SAP code
described in `SAP-RELAY-ARCHITECTURE.md` (retired in phase 1; in git history).

Goal: every SAP call goes `Frontend ⇄ Backend ⇄ (connector) ⇄ SAP`, with the connector chosen by one setting:

```
SAP_CONNECTION_MODE=direct   backend ──https──▶ SAP                                  (deployed inside SAP's network)
SAP_CONNECTION_MODE=bridge   backend ──WebSocket (opened by the laptop)──▶ SAP Bridge.exe ──VPN──▶ SAP
SAP_CONNECTION_MODE=relay    backend ──http──▶ sap-relay.exe (same machine / network) ──VPN──▶ SAP
```

The browser never talks to SAP, to the relay or to the bridge, and never holds an SAP credential.

---

## Part 1. Every SAP network exchange today

### 1.1 Where the code runs today (`SAP_TRANSPORT=relay`, the current `.env`)

| Caller | Runs in | Road to SAP | SAP login comes from |
|---|---|---|---|
| The 65 "SAP routes" (`server/routes/sap-paths.mjs`) | **the browser** (`src/local-api/router.js` runs the server's handlers, built into the bundle by `vite.config.mjs`) | `fetch` → `http://localhost:3001` (relay) → SAP | `registry.mjs` **built-in password, shipped in the JS bundle** |
| VPN/relay health bar (`src/sap/relayHealth.js`) | browser | `fetch` → relay → SAP service root, no login | none |
| Customer portal routes (`/api/customer-portal/*`, `portalKey`) | backend | `SAP_JOB_RELAY_URL` → relay → SAP, guarded (read-only / own rows) | `.env` or built-in password |
| Maker portal routes (`/api/portal/*`), refund requests, agreement notice, table layouts, sent-to-checker, collateral/limit monitoring | backend | job relay | same |
| Schedulers (`server/index.mjs`): drawdown settler, collateral monitor, limit monitor, closure processor, sanction pipeline, portal events, agreement notices | backend, no user | job relay; **off entirely** when `SAP_JOB_RELAY_URL` is unset | same |
| Closure simulation (`/api/svc/closure-sim`, dev only) | backend | none (simulated) | n/a |
| CLI tools (`tools/probe-las-sanc.mjs`, `settle-deals.mjs`, `live-rejections.mjs`) | Node, operator | direct | `.env` |

With `SAP_TRANSPORT` unset ("server" mode, used by tests) all routes are mounted on the backend and go direct.

### 1.2 The browser-run SAP routes (all move to the backend)

Reads: `GET /api/state`, `/scenario`, `/sanctions`, `/tpi/collateral`, `/pledging/preview`, `/reports/dpd`,
`/reports/statement`, `/closure/check`, `/closure/ready`, `/pushback-history`, `/sap/connection`, `/sap/company-codes`,
`/sap/business-partners`, `/sap/product-types`, `/sap/sanction-collateral-types`, `/sap/drawdown-product-types`,
`/sap/drawdowns`, `/sap/trm-deal`, `/sap/trm-facility`, `/sap/fee-flow-types`, `/sap/collateral-master`,
`/sanction-documents`, `/sanction-documents/content`, `/key-individuals`, `/customer-documents` (+ `/types`,
`/checklist`, `/of-partner`, `/content`), `/customers/readiness`, `/sap/allocation-book`, `/sap/invoice-report`,
`/sap/customer-details`, `/sap/product-type`, `/sap/treasury-flows`, `/sap/penal-charges`, `/sap/journal-entry`,
`/sap/prepayment-book`, `/sap/prepayment-posting`, `/sap/payment-monitor`, `/sap/sale-requests`,
`/collateral-monitoring/live`.

Writes: `POST /api/command` (the big one: every maker/checker action), `/pledging/initiate`,
`/customers/complete-details`, `/customers/details-needed`, `/customer-documents/upload|replace|remove`,
`/sap/invoice-posting`, `/sap/penal-posting`, `/sap/flow-posting`, `/sap/journal-entry`,
`/sap/payment-monitor/initiate`, `/sap/receipt-refund`, `/sap/sale-request` (+ `/approve`, `/reject`, `/sync`,
`/settle`, `/initiate-sale`, `/approve-sale`, `/reject-sale`), `/vendor-request/submit`.

### 1.3 The SAP services behind them (`config/sap-services.json`, 43 entries, one host, client 100, user FS_DEV)

| Service key | OData | Main modules (`server/integrations/sap/…`) |
|---|---|---|
| `bp` | V2 API_BUSINESS_PARTNER | customer, bp-details, bp-update, pan-lookup |
| `lasSanc` | V2 ZFS_LAS_SANC_2026_SRV (read) | lookups |
| `lasSanction` / `lasSanctionDoc` / `lasDrawdownDoc` | V4 T001+T003 / T015 / T016 | loan-sanction, sanction-documents, memo-documents |
| `lasDrawdown`, `lasRepaySch`, `lasFee`, `lasInvoice` | V4 | drawdown, drawdown-settler, fee-register, invoice-register |
| `trmFac`, `trmSecDeal`, `trmSecClass`, `trmIrate`, `trmPosVal`, `trmDealItem`, `trmFlowPost`, `trmMaster` | V4 TRM | facility, security-deal, security-class, irate, trm-deal, fees, flow-posting |
| `lasReceipt`, `lasAllocation`, `lasAllocationHistory`, `lasPrepay`, `fiAccDoc`, `f110Payment` | V4 | receipt, allocation, accounting-document, payment-monitor |
| `lasSale`, `lasClosure` | V4 | sale-request, loan-closure |
| `lasWeb`, `lasCustomerDoc`, `lasKeyInd`, `bankMaster`, `bpSiAuth`, `lasDocTypes` | V4 | customer-requests, customer-documents, key-individuals, bank-key, si-authorizations |
| `lasDms` | V4 DMS (binary upload/download) | closure-dms, customer-documents, memo-documents, sanction-documents |
| `lasMon`, `lasReturn`, `lasPref`, `lasChangeReq`, `lasCore`, `lasComm`, `lasOnb`, `lasAgr`, `lasReq` | V4 LAS tables | monitoring, returns, table-layouts, change-requests, agreement/notice events, requests |
| `paymentMonitor`, `lasDoc` | V4 | **unreferenced** (candidates for removal) |

Every exchange is OData over HTTPS with Basic auth, a CSRF token fetch before writes (`sap-core.mjs`, retry once on
403), cookies kept per service session on the server (not in the browser), and `$metadata`/JSON bodies plus binary DMS
content. The logic is already transport-agnostic: `createSapClient(transport)` in `sap-core.mjs` takes any
`{ send(url, init) → { status, headers, raw } }`.

### 1.4 Problems this rework also has to fix

1. **The SAP password is hard-coded** in `server/integrations/sap/registry.mjs` (`BUILT_IN_PASSWORDS`) and, because
   the browser bundles that module, it is in the deployed static site. It is in git history too. It must be rotated
   regardless of this design.
2. The backend is deployed as an **Azure Function App** (`host.json` custom handler, `api/function.json` HTTP trigger).
   Function HTTP triggers do not accept WebSocket upgrades, so `bridge` cannot work there as-is (see Q2).
3. `SAP_TRANSPORT`, `SAP_RELAY_URL`, `SAP_JOB_RELAY_URL`, `VITE_SAP_RELAY_URL` and the "job relay" split all go away.

---

## Part 2. Backend design: the SAPConnector adapter

```
server/integrations/sap/connectors/
  sap-credentials.mjs    class SapCredentials            abstract: authorize(service, headers) → headers
                         class BasicEnvCredentials       user from sap-services.json, password from env ONLY
  sap-connector.mjs      class SapConnector              abstract: send(service, url, init), probe(), describe()
                                                         holds a SapCredentials; applies it before every send
  direct-connector.mjs   class DirectConnector           node:https keep-alive agents, per-service TLS (today's send())
  bridge-connector.mjs   class BridgeConnector           BridgeRegistry.request(email, …); email = the request's
                                                         X-Bridge-User (required for a user request); no user
                                                         (jobs, portal) → the longest-connected live bridge
  relay-connector.mjs    class RelayConnector            http(s) to SAP_RELAY_URL + same path/query
  index.mjs              createConnector(mode)            the one factory; reads SAP_CONNECTION_MODE, fails at startup
                                                          on an unknown value
```

`SapConnector` is the Target, each subclass is an Adapter over its middleware (Node https, the `ws` bridge registry,
the relay's HTTP forwarder). `sap-core.mjs` stays the Client: sessions, CSRF, OData errors, unchanged. The portal's
read-only / own-rows guards in `client.mjs` stay too; they are business rules, not transport, and apply in every mode.

Error mapping each connector owns: "could not reach" → status 502 contract of `sap-core.mjs`, with words specific to
the mode (VPN down / relay not running / nobody connected in SAP Bridge).

## Part 3. Frontend design

The frontend keeps calling the **same domain routes** (`/api/state`, `/api/command`, …) it calls today; they simply run
on the backend again. Authentication is the existing session (Bearer token + cookie). In bridge mode it also sends
`X-Bridge-User` and shows the SAP Bridge chip. No generic "send this OData request" endpoint (see Q4).

Removed: `src/local-api/**`, the `BROWSER`/`NODE` swaps in `vite.config.mjs`, `installLocalRouter` /
`isSapRoute` in `src/api/client.js`, `src/sap/relayTransport.js`, `src/sap/relayHealth.js`, `src/sap/tab.js` and
`x-las-tab`, `/api/sap-config` (replaced by a small `GET /api/sap/connection` answer: `{ mode, reachable, reason }`).

## Part 4. Re-route, step by step

1. **Credentials**: `SapCredentials` + `BasicEnvCredentials`; delete `BUILT_IN_PASSWORDS`; missing password = service
   unavailable (as the registry already supports). Rotate FS_DEV's password.
2. **Connectors**: the four classes + factory, with unit tests against a fake SAP, a fake relay and a fake bridge client.
3. **`client.mjs`**: one `createSapClient(connector)` instead of `direct` / `jobClient` / `noTab`; keep `runPortal*`
   guards; drop `relayMode`, `jobRelayUrl`, `inUserTab`, `NO_TAB`.
4. **Routes**: always mount `sap-routes.mjs` on the backend; remove the relay refusal in `routes/index.mjs`.
5. **Schedulers**: start in every mode; in bridge mode they ride on any connected bridge (Q3) and log and skip a run, not crash,
   while none is connected.
6. **Bridge plumbing** (bridge mode only): vendor `sapBridge.ts` compiled to `sapBridge.mjs` + `VENDORED.md`; pin
   `ws@8.22.0`; `installBridge(server)` in `server/index.mjs`; `/bridge/status` ahead of auth; `runWithBridgeUser`
   around each request in `app.mjs` after the body is read; CORS allows `X-Bridge-User`.
7. **Frontend**: delete the browser SAP code (Part 3); add `X-Bridge-User` + chip; VPN bar reads `/api/sap/connection`.
8. **Config/docs**: `.env.example` (`SAP_CONNECTION_MODE`, `SAP_RELAY_URL`), retire
   `SAP-RELAY-ARCHITECTURE.md`, `Start LAS.cmd`, `tools/pack-backend.mjs` (ship `ws`).
9. **Tests**: existing SAP tests run on `direct` against the fake gateway; new e2e per mode; delete the
   `sap-tunnel*`/`sap-relay` browser tests.
10. **Hosting**: per Q2.

---

## Decisions (human, 2026-12-08)

| # | Question | Decision |
|---|---|---|
| Q1 | What `relay` mode is | The backend runs on a VPN laptop with `sap-relay.exe` beside it (`SAP_RELAY_URL=http://localhost:3001`). Dev / fallback only. The browser→relay path is removed entirely. |
| Q2 | Where the backend runs for `bridge` | Move to **Azure App Service** (Linux Node), Web sockets On, **one instance, one process**, Always On. The Function App files (`host.json`, `api/function.json`) are retired with phase 2. |
| Q3 | Calls with no user (schedulers, customer portal) in `bridge` | **Any connected machine**. Policy: the longest-connected live bridge (stable, so one job run does not hop machines mid-flow); none connected → the job logs and skips this run, the portal call answers 503. Risk accepted: jobs ride on whichever teammate's laptop is up. |
| Q3b | A user request with no `X-Bridge-User` in `bridge` | **Refused** (503 "connect your machine in SAP Bridge"): users must name their own bridge; only no-user calls use "any". |
| Q3c | Which email names a user's bridge | **Per-browser chip** (localStorage, sent as `X-Bridge-User`), as in the Bridge guide. Known limit: any signed-in user can name any email. |
| Q4 | Frontend contract | **Keep the domain routes** (`/api/state`, `/api/command`, …), now served by the backend behind the existing session and role checks. No generic OData proxy. |
| Q5 | Credentials | **FS_DEV, password from the environment only** (`.env` / App Service setting). `BUILT_IN_PASSWORDS` deleted; a missing password marks services unavailable. The current password must be **rotated** (it is in git and in the deployed bundle). Same login in all three modes; the backend attaches it. |
| Q6 | `SAP_CONNECTION_MODE` unset / invalid | **Fail fast at startup** with a clear message. `SAP_TRANSPORT`, `SAP_JOB_RELAY_URL`, `VITE_SAP_RELAY_URL` are ignored with a startup warning naming the replacement. |
| Q7 | Rollout | **Two phases on a new branch off `Adil-dev`** (below). |

### Phase 1: connectors, direct + relay, SAP back on the backend

Steps 1–5, 7 (minus the chip), 8 (minus bridge settings) and 9 of Part 4. Done when: the app works end to end locally with
`SAP_CONNECTION_MODE=relay` and with `direct` against the fake gateway; no SAP code, relay URL or password is in the
frontend bundle (`grep` the built `dist/`); every existing SAP test passes.

### Phase 2: bridge

Step 6, the chip and `X-Bridge-User` (step 7), bridge settings (step 8), bridge tests, App Service move (step 10). Done
when: Part D of the Bridge guide passes locally (`ws://localhost:<PORT>/bridge/connect`), then on App Service.

#### What phase 2 built (2026-12-09)

| Piece | Where |
|---|---|
| The vendored relay (protocol v1), types stripped, untouched | `server/integrations/sap/connectors/bridge/sapBridge.mjs` + `VENDORED.md`; `ws` pinned to `8.22.0` |
| The hub: one registry, `/bridge/connect`, `/bridge/status`, who a call is for | `connectors/bridge/bridge-hub.mjs` (`BridgeHub`, `bridgeHub`) |
| The adapter | `connectors/bridge-connector.mjs` (`BridgeConnector`); `createConnector("bridge")` |
| Each request runs as its `X-Bridge-User` | `server/app.mjs` (`bridgeHub.runRequest`); the portal's calls run with no user (`client.mjs` `runPortal*`) |
| The WebSocket on the real server | `server/index.mjs` (`bridgeHub.install(server)`, bridge mode only) |
| The browser: email, header, chip | `src/sap/bridge.js`, `src/api/client.js`, `src/sap/SapBridgeChip.jsx` in `src/layout/Navbar.jsx` |
| Tests | `tests/sap-bridge.test.mjs` (fake desktop apps), `tests/sap-bridge-browser.test.mjs` |

Who a call goes to: a LAS user's request → the machine its `X-Bridge-User` names (none named: refused, "enter your SAP
Bridge email"; named but not connected: "connect your machine"); no user (schedulers outside any request, the
customer portal) → the machine connected longest, as LAS saw it; none connected: refused, and the job tries again at
its next run.

**Differs from Q3b:** a refused bridge call is status **502** from `sap-core.mjs`, with the bridge's words, not 503.
128 checks in 52 server files read 502 as "the call never completed" (and answer 503 themselves); a second status from one
connector would break that contract. The message tells the user what to do.

**Also changed:** `sap-core.mjs` now asks the transport for its own "unreachable" words by default; the closure
processor no longer crashes the server at start when SAP's password is missing (it logs and stays off); the server
binds every interface on Azure (`WEBSITE_SITE_NAME`, or `HOST`); `tools/pack-backend.mjs` ships `ws`.

**Verified locally (2026-12-09):** SAP Bridge v1.0.3 on a VPN laptop, entry `ws://127.0.0.1:3017/bridge/connect`,
allowed host `vhnlqds4ap01.sap.niififl.in:44300` (the name LAS calls, not the IP), skip TLS verification on. With the
chip's email set, Customer Requests loaded from SAP through the bridge; `/bridge/status` said `connected:true` for that
email and `false` for none. Pitfalls met: a `wss://` URL to the local server ("SSL connection could not be established"),
and an IP in the allowed hosts (refused as `host_not_allowed`).

**Not done here (Part D and step 10 need people and Azure):** registering LAS in the SAP Bridge desktop app (Manage apps:
`ws://localhost:<PORT>/bridge/connect`, allowed host the SAP server) and trying Part D with it; the App Service move and
retiring the Function App files (`host.json`, `api/function.json`).
