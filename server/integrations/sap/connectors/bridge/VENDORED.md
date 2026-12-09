# Vendored: `sapBridge.mjs`

`sapBridge.mjs` is a copy of the SAP Bridge relay for Node (`relay-node/sapBridge.ts` in the `sap-bridge` repo), as
published in section A2 of *ADD-SAP-BRIDGE-TO-A-NODE-APP.md* (protocol v1). **Do not edit it here.** Change it in the
`sap-bridge` repo first, then copy it again.

| | |
|---|---|
| Source | *ADD-SAP-BRIDGE-TO-A-NODE-APP.md*, section A2 (`sapBridge.ts`, 438 lines) |
| SHA-256 of that `sapBridge.ts` | `4ebecf34ca411f67d2c206b509259024d42fa6fd341b1ee66874841788a2a42d` |
| Copied | 2026-12-09 |
| Dependency | `ws`, pinned to exactly `8.22.0` in `package.json` (the version the guide was tested with) |
| How it became `.mjs` | Node 24's `module.stripTypeScriptTypes(ts, { mode: "strip" })`: types are erased, nothing is rewritten; a two-line header was added at the top |

## Re-copying

1. Take `sapBridge.ts` from the guide's section A2 (or `relay-node/` in the `sap-bridge` repo).
2. Strip its types the same way:
   `node -e "const {stripTypeScriptTypes}=require('node:module');const fs=require('fs');fs.writeFileSync('sapBridge.mjs',stripTypeScriptTypes(fs.readFileSync('sapBridge.ts','utf8'),{mode:'strip'}))"`
3. Put the two header lines back, update the hash and date above, and run `node --test tests/sap-bridge.test.mjs`.

LAS's own code is beside it: `../bridge-connector.mjs` (the connector) and `bridge-hub.mjs` (the one registry, the
`/bridge/connect` WebSocket, `/bridge/status` and who a call is for).
