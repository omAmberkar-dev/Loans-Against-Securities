# SAP only through the SAP local relay

Decided 2026-11-12 (human): the LAS server will be hosted where SAP DS4 is **not reachable**; only users' laptops
on the NIIF VPN reach it, through the **SAP local relay** (`sap-relay.exe`, http://localhost:3001). The SAP login is
the technical user in the server's `.env` (FS_DEV), as before ("we will have SAP signing details as we are having in
the .env"): there is no SAP sign-in in the browser. Built the same day; `.env` `SAP_TRANSPORT=relay` turns it on.

```
 server mode   browser ──/api──▶ LAS server ──https + FS_DEV──▶ SAP DS4          (SAP_TRANSPORT unset / server)

 relay mode    browser ──/api (x-las-tab)──▶ LAS server           every rule, check and posting, unchanged
               LAS server ──"sap" event on the tab's line (path + FS_DEV login)──▶ browser tab
               browser tab ──▶ relay (localhost:3001) ──https──▶ SAP DS4
               browser tab ──answer──▶ LAS server
               job runner (scheduled jobs, portal calls) ──FS_DEV──▶ its relay (SAP_JOB_RELAY_URL) ──▶ SAP DS4
```

## 1. Why a tunnel, not the logic in the browser

The server's code is what makes the SAP calls: the drawdown approval (IRATE, disbursement, invoice numbers, e-mail),
receipts with their all-or-nothing rollback, prepayment, allocation, invoicing, sanctions with TPI. In relay mode
that code is unchanged and still runs on the server; only the road to SAP changes. Each SAP call is handed to the
browser tab that made the API request, which sends it through the relay on its laptop and hands the answer back.

- every SAP byte goes browser → relay → SAP; the server needs no network path to SAP
- LAS's rules stay on the server, where a user cannot bypass them
- the 8,000 lines of SAP code and their tests are reused, not rewritten

## 2. The SAP login

The relay adds no credentials, so the `.env` login travels with each call down the tab's line (an `authorization`
header the server adds, as it always did); the tab passes it to the relay unchanged and keeps nothing.

- **Exposure**: any LAS user can see that login in their browser's developer tools while LAS is open. The clean fix
  is the relay adding the login itself (its owner: credentials in the relay's own config, the server then sending
  none). Until then, keep LAS users to people trusted with FS_DEV.
- **Lock-out guard**: SAP refusing the login (HTTP 401) stops **every** SAP call from every tab until the server
  restarts (`tunnel.mjs`), and the job runner's own client stops likewise: many tabs retrying a wrong password would
  lock FS_DEV.

## 3. The pieces

| Piece | File | What it does |
|---|---|---|
| Shared client logic | `server/integrations/sap/sap-core.mjs` | `createSapClient(transport, options)`: sessions, CSRF (fetch, retry once on 403), OData errors, the messages; no `node:*`. `blocked()` stops every call, `onStatus()` sees a 401, `missingTokenMessage()` refuses a save the transport cannot sign |
| Which road | `server/integrations/sap/client.mjs` | `sapRequest` picks: server mode → https straight to SAP; relay mode → the request's tab (`tunnel.mjs`), or, with no tab, the job runner's relay (`SAP_JOB_RELAY_URL`; a 401 stops it until restart), else refused in words |
| The tunnel | `server/integrations/sap/tunnel.mjs` | each tab's line (`GET /api/sap-tunnel?tab=`, Server-Sent Events), its answers (`POST /api/sap-tunnel/reply`, up to 30 MB), one client per tab; `runInTab` (in `app.mjs`) binds an API request's SAP calls to its `x-las-tab`. Only the tab's own LAS user may open or answer it |
| Browser config | `GET /api/sap-config` (`server/controllers/sap-config.controller.mjs`) | relay address, mode, each service's path, client, timeout and defaults; never the host, user or password variable |
| Tab id | `src/sap/tab.js`, `src/api/client.js` | a new id per page load, sent as `x-las-tab` with every API call |
| The tab's end | `src/sap/tunnel.js` | takes each call (SAP paths only), sends it through the relay as given, answers |
| Relay transport | `src/sap/relayTransport.js` | `fetch` to the relay; relay down / VPN down / timeout in words; a hidden `x-csrf-token` refuses saves |
| Start-up | `src/sap/useSapTunnel.js` (in `App.jsx`) | signed in to LAS, the tab opens its line before the workspace is first read |
| Status | Settings & integrations → **SAP connection** | the mode, the relay check (a preflight: never SAP), whether this tab is connected |
| Schedulers | `server/index.mjs` | relay mode without `SAP_JOB_RELAY_URL`: off, and said at start |

## 4. Checked 2026-11-12

- **The relay** (`TL/sap-relay-final`): CORS preflight 204 with authorization, x-csrf-token, if-match, sap-client;
  `Access-Control-Allow-Private-Network: true`; on a successful answer `Access-Control-Expose-Headers` lists
  `x-csrf-token`, so saves work. `etag` is not exposed: LAS reads `@odata.etag` from the body. Nothing in LAS reads
  `location` or `sap-messages`.
- **Live** through the running relay as FS_DEV: the whole workspace (`/api/state`) through the tunnel: HTTP 200 in
  0.8 s, 11 SAP calls carried by the tab, the server reaching SAP directly: never; the same counts as server mode
  (applications 2, drawdowns 3, receipts 8, customers 754).
- **Tests**: `sap-relay.test.mjs` (core, relay transport against a fake relay, config), `sap-tunnel.test.mjs` (saves
  through a tab: CSRF both ways, the .env login, hidden token, a tab leaving, a 401 stopping every tab),
  `sap-tunnel-e2e.test.mjs` (the real server in relay mode with SAP unreachable: reads through a tab, a call with no
  tab refused, tabs owned by their user, the app's own browser modules end to end). The existing SAP tests pass
  unchanged in server mode.

## 5. Setting it up

1. Each user's laptop: `sap-relay.exe` running (VPN connected) while LAS is open.
2. **Relay owner**: `allowedOrigins` in the relay's `config.json` is `["*"]`: any page open on a laptop could use the
   relay to reach SAP. List only the LAS address(es) once it is hosted (and `appUrl`). Left as is here: another
   application uses the same relay. Better still: the relay adds the SAP login itself (§2).
3. **The job runner**: one always-on VPN machine with the relay running and `SAP_JOB_RELAY_URL` +
   `SAP_DS4_100_NIIF_PASSWORD` for the auto-settler, the 18:30 limit run, the collateral monitor and the Customer
   Onboarding portal's calls. On this laptop `.env` points it at the same local relay.
4. `.env`: `SAP_TRANSPORT=relay`, `SAP_RELAY_URL=http://localhost:3001`, `SAP_JOB_RELAY_URL=…`, and the SAP password
   as before.

## 6. Open points

- **One server process**: the tabs' lines are held in memory; a second instance behind a load balancer would need
  sticky sessions.
- **A tab closed mid-posting**: the call fails in words ("check the result in SAP, then try again"); the postings that
  resume safely on a second try (drawdown and sanction approval reuse what SAP already made) are unchanged.
