/* A command is refused for a user without its grant before anything reaches SAP (command.controller.mjs). */
import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { runCommand } from "../server/controllers/command.controller.mjs";

const call = (user, action) => {
  const req = Readable.from([Buffer.from(JSON.stringify({ action, payload: {} }))]);
  req.headers = {};
  return runCommand({ req, res: {}, user });
};

test("a maker whose proposal:create grant was unticked cannot create an application", async () => {
  const user = { username: "m", roles: ["MAKER"], grants: ["session:login", "proposal:display", "customerRequest:submit"] };
  await assert.rejects(call(user, "proposalCreate"), (e) => e.status === 403 && /cannot perform/.test(e.message));
});
