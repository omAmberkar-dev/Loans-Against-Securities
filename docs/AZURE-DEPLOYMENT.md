# LAS Central: Azure deployment (status as of 2026-11-13)

Backend runs in an Azure **Function App**, the frontend (`dist/`) in a **Storage account** static website.
SAP is reached only through the **SAP local relay** (see `docs/SAP-RELAY-ARCHITECTURE.md`).

## 1. Architecture

```
 browser ──▶ Storage static website (https://fslasweb.z29.web.core.windows.net)   index.html + assets/
    │
    └──/api (cross-origin, cookie, CORS)──▶ Function App fs-las-api (custom handler: node server/index.mjs)
                                                     │
        SAP calls (relay mode): server ──tunnel──▶ browser tab ──▶ SAP local relay (localhost:3001) ──VPN──▶ SAP
```

| Resource | Name / value |
|---|---|
| Resource group | `tst_adil` |
| Region | Central India |
| Function App (backend) | `fs-las-api`, URL `https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net` |
| Storage account (frontend) | `fslasweb`, static website primary endpoint `https://fslasweb.z29.web.core.windows.net` |
| Storage redundancy | GRS (not RA-GRS: the `-secondary` endpoint is read-only and not used) |

## 2. Code changes made for this deployment

| File | Change |
|---|---|
| `host.json`, `api/function.json` | Azure Functions **custom handler**: one catch-all anonymous HTTP route (`{*route}`, empty route prefix, so `/api/...` is unchanged) forwarded to `node server/index.mjs`. |
| `server/index.mjs` | Listens on `FUNCTIONS_CUSTOMHANDLER_PORT` when Azure sets it, else `.env` `PORT`. |
| `server/middleware/cors.mjs` (new) | `ALLOWED_ORIGINS`: CORS headers and preflight for the frontend's origin. |
| `server/middleware/same-origin.mjs` | The POST Origin check also accepts `ALLOWED_ORIGINS`. |
| `server/controllers/auth.controller.mjs` | Session cookie is `SameSite=None; Secure` for an allowed origin (else `Strict`, as before). |
| `server/app.mjs` | Applies CORS first. |
| `src/api/base.js` (new), `src/api/client.js`, `src/sap/tunnel.js` | API calls go to `VITE_API_BASE` (with credentials) when set; unset means same origin, as before. |
| `.env.production` | `VITE_API_BASE=<Function App URL>`. Read by `npm run build` only. |
| `.funcignore` | Files left out of a `func publish`. |
| `tools/pack-backend.mjs`, `package.json` | `npm run pack:backend`: builds `las-backend.zip` fast (server code + `nodemailer` only). |

## 3. Azure configuration

### Function App: Environment variables (App settings)
Names only; take the values from the `.env` / the people who own each system. Put secrets in Key Vault when possible.

| Setting | Purpose |
|---|---|
| `ALLOWED_ORIGINS` | The frontend origin, `https://fslasweb.z29.web.core.windows.net` (comma-separated for more; no trailing slash). Drives the Origin check, the cookie rules and the server's CORS headers. |
| `APP_URL` | Same frontend URL (links in e-mails). |
| `SAP_TRANSPORT` | `relay` (SAP through the user's browser and the local relay). |
| `SAP_RELAY_URL` | Only if the relay is not at `http://localhost:3001`. |
| `SAP_DS4_100_NIIF_PASSWORD` | SAP technical user's password (secret). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_BCC` | Mail (`SMTP_PASS` is a secret). |
| `PORTAL_API_URL`, `PORTAL_LAS_KEY`, `PORTAL_JOURNEY_KEY` | Customer Onboarding portal integration (keys are secrets). |
| `FSDB_RATES_CODE` | FSDB market rates key (secret). |
| `COLLATERAL_MONITOR_EMAILS` | `on` only when real customer e-mails should be sent. |
| `LAS_DEMO_PASSWORD` | Set a strong value; the default is public. |

Do **not** set `SAP_SERVICES_CONFIG` unless the path really exists. The server then uses the deployed `config/sap-services.json` (an unset-path error "SAP service registry could not be loaded" was caused by a wrong value here: delete the setting).
`PORT` is not needed on Azure.

### Function App: API → CORS (Portal blade)
- Allowed origins: `https://fslasweb.z29.web.core.windows.net` (and nothing else you do not use).
- **Enable Access-Control-Allow-Credentials**: ticked.
- The default `https://portal.azure.com` entry was removed. Azure answers the browser's preflight from this blade, so it must list the frontend origin. The change takes about a minute to apply.
- The server also sends its own CORS headers (via `ALLOWED_ORIGINS`); tested: no duplicate headers.

### Function App: shared tunnel storage (required on Flex Consumption)
Flex Consumption can answer one URL from **several server processes at once** (seen in `/api/health`: two different `process.pid`). The SAP tunnel's tab list lived in one process's memory, so a browser's `reply` reaching the other process got **404** and the page kept loading. `FUNCTIONS_WORKER_PROCESS_COUNT` is rejected on Flex, and App Service is not available here, so the tunnel now keeps its state in Azure Blob storage:

| Setting | Value |
|---|---|
| `TUNNEL_STORAGE_CONNECTION` | A storage account **connection string** (Storage account → Security + networking → Access keys → Connection string). Secret. The `fslasweb` account can be used. |
| `TUNNEL_STORAGE_CONTAINER` | Optional; default `las-tunnel` (created automatically; keep it private). |

Without `TUNNEL_STORAGE_CONNECTION` the tunnel stays in memory (local dev, tests). Cost: a few storage transactions per second per open tab (cents per day) and about half a second more per SAP call.
Still per process (not shared): the `data/` monitor files and the background monitors. Keep `COLLATERAL_MONITOR_EMAILS` off until that is addressed, or set the three `*_STORE` paths to one shared location.

### Function App: scale (to do)
- Set **maximum instances to 1** (Scale and concurrency). Sessions and the SAP tunnel's tab list are held in memory; more than one instance causes random "Please sign in" and lost SAP calls.
- Turn **Always On** on if the plan allows, so the background monitors (drawdown settler, collateral and limit monitors) keep running.

### Storage account
- Static website enabled: index document `index.html`, error document `index.html`.
- Files are in the `$web` container: `index.html` and the `assets/` folder.

## 4. Deploying changes

### Frontend (anything in `src/`, or `.env.production`)
```
npm ci
npm run build
az storage blob upload-batch --account-name fslasweb -s dist -d '$web' --overwrite --auth-mode key
```
Then hard-refresh the site (Ctrl+Shift+R). The portal's file picker cannot upload folders, hence the CLI.

### Backend (anything in `server/`, `config/`, `host.json`, `api/`; also `src/` files the server imports)
```
npm run pack:backend
```
Upload `las-backend.zip`: Function App → Deployment Center → Manual Deployment → Browse → Save. Then check
`https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net/api/health` (expect `{"status":"ok", ...}`).

- Settings-only changes need no zip (edit the setting, Apply, Confirm).
- If the old `las-backend.zip` is locked (open in Explorer), close it or pass another name: `node tools/pack-backend.mjs las-backend-v2.zip`.
- If `npm ci` fails with a locked `esbuild.exe`: close `npm run dev` and run `Get-Process esbuild | Stop-Process -Force`.

## 5. Current status

| Item | State |
|---|---|
| Frontend loads from storage | Working |
| Backend `/api/health` | Working |
| Sign-in across origins (CORS, cookie, Origin check) | Working |
| SAP data on the screens | **Not loading from the deployer's laptop**: relay mode needs the SAP local relay (`localhost:3001`) running and FortiVPN connected on the laptop that opens the site. The log shows `SAP service "..." did not complete: no answer after 30000ms`. |

## 6. Open items

1. **Test SAP data** on a laptop that has the relay running and the VPN connected, using the deployed frontend URL. If it fails, collect the failing request (F12 → Network, e.g. `0001/?sap-client=100`) status or error.
2. Confirm `SAP_TRANSPORT=relay` (and `SAP_RELAY_URL` if not localhost) are set on the Function App.
3. Set the Function App to **one instance** and **Always On** (section 3).
4. Set a strong `LAS_DEMO_PASSWORD`; move secrets to Key Vault references.
5. Sessions are in memory: a restart or redeploy signs everyone out.
6. In relay mode the SAP login travels to the browser with each call (see `docs/SAP-RELAY-ARCHITECTURE.md`, "The SAP login"): restrict LAS users to people trusted with the technical user.
7. Commit the deployment changes to Git (not `las-backend.zip`, `dist/`, `.env`). Add `las-backend.zip` to `.gitignore`.

## 7. Troubleshooting log (what we hit and why)

| Symptom | Cause | Fix |
|---|---|---|
| `DNS_PROBE_FINISHED_NXDOMAIN` for `fs-las-api.azurewebsites.net` | New Function Apps get a unique default hostname | Use the Default domain from the app's Overview page |
| Login POST returned 405 `UnsupportedHttpVerb` | The frontend still called a relative `/api` on the storage site | `VITE_API_BASE` + `src/api/base.js` |
| Requests failed with no response (provisional headers) | CORS preflight blocked: Azure's CORS blade listed only `portal.azure.com` | Put the frontend origin in the blade, enable credentials |
| 403 "Cross-origin requests are not allowed" | Page opened on the `-secondary` endpoint, not in `ALLOWED_ORIGINS` | Use the primary endpoint; switch storage from RA-GRS to GRS |
| `npm ci` EPERM on `esbuild.exe` | Leftover esbuild processes | Stop them, retry |
| `The SAP service registry could not be loaded: the file is missing` | `SAP_SERVICES_CONFIG` set to a path that does not exist | Delete the setting |
| Zip was slow to build | All of `node_modules` (about 3,800 files) packed | `npm run pack:backend` (server code + `nodemailer`, about 1.5 MB) |
