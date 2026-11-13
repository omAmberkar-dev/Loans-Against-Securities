/*
 * Runs the SAP routes in this tab (router.js; human, 2026-11-13: "FE is the only thing that should
 * ever call SAP but only via the 3001"). Its own entry, loaded by index.html before the app, so the
 * SAP code (a bundle of its own, loaded on the first SAP route) is never part of the screen tests'
 * builds of src/main.jsx, which fake the API themselves.
 */
import { installLocalRouter } from "../api/client.js";

installLocalRouter(() => import("./router.js"));
