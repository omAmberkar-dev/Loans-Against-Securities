import test from "node:test";
import assert from "node:assert/strict";
import { ALERT_STATUS, SAME_DAY, limitConfig, limitScheduleCheck, notifyLimitReport, runLimitMonitoring } from "../server/integrations/limit-monitor.mjs";
import { alertDue, breached, eodSnapshot } from "../server/services/limit-monitoring.mjs";
import { memoryLimitStore } from "../server/integrations/sap/limit-monitoring.mjs";
import { limitAlertEmail } from "../server/services/limit-alert-email.mjs";
import { limitRecords } from "../src/pages/reports/limitMonitoring/records.js";
import { facilitiesOf } from "../src/pages/reports/limitMonitoring/model.js";
import { actionLinks, actionTab, parseActionTab } from "../src/pages/reports/limitMonitoring/actionLinks.js";

/*
 * Limit monitoring's end-of-day alert (human, 2026-11-04): an e-mail when Sanctioned Amount >
 * Updated Max Loan Amount at three consecutive EOD checks. The facilities are built by the
 * Limit Monitoring Report's own code (records.js, model.js) from what its API answers, one line
 * each: 100 units at 50% LTV, so the Updated Max Loan is 50 × the day's price. Nothing here
 * reads SAP or FSDB or sends a real e-mail: the store is a temporary file, the mail a recorder.
 */
const MON = "2026-11-02",
  TUE = "2026-11-03",
  WED = "2026-11-04",
  THU = "2026-11-05",
  FRI = "2026-11-06",
  SAT = "2026-11-07",
  SUN = "2026-11-08",
  MON2 = "2026-11-09";
const at = (date, time = "19:00") => Date.parse(`${date}T${time}:00+05:30`);

/* The facilities of a day: [id, sanctioned, updated max loan, price day?] (null max loan: FSDB has
   no price; the price day is the day's unless given). */
function facilitiesOn(date, list, { priceDate: dayOfPrice = date } = {}) {
  const live = {
    loans: list.map(([id, sanctioned, maxLoan, own]) => ({
      // The rule compares the OUTSTANDING amount with the updated max loan (limit-monitoring.mjs eodSnapshot); the
      // scenarios here keep their meaning with the outstanding equal to the sanctioned amount.
      outstanding: sanctioned,
      loanKey: `9990/${id}`,
      companyCode: "9990",
      srNo: `1000${id}`,
      sanctionNo: id,
      customerNo: `70000${id}`,
      customerName: `Customer ${id}`,
      applicationId: `9990/1000${id}`,
      lines: [{ security: `30${id}`, name: "Equity", isin: `INE0000${id}`, quantity: 100, ltvPercent: 50, price: maxLoan == null ? null : maxLoan / 50, priceTimeIst: `${own || dayOfPrice} 15:29:00`, priceDate: maxLoan == null ? "" : own || dayOfPrice }],
      updated: { value: maxLoan, basis: "sanction" },
      previous: { value: null, basis: "sanction" },
    })),
  };
  const feed = list.map(([id, sanctioned]) => ({ CompanyCode: "9990", SrNo: `1000${id}`, SanctionNumber: id, LimitAmount: sanctioned, BusinessPartner: `70000${id}`, CollateralLines: [{ Security: `30${id}`, Quantity: 100, CollateralValue: 30000, LtvPct: 50 }] }));
  return facilitiesOf(limitRecords(live, feed));
}

/* A monitor on a temporary store; `days` maps a date to its facilities (or an Error to throw). */
function monitor({ emails = "on", send, emailOf, config = {}, pushPortal } = {}) {
  const store = memoryLimitStore();
  const sent = [];
  const days = new Map();
  let reads = 0;
  const deps = (ms) => ({
    store,
    now: () => ms,
    config: limitConfig({ ...config }),
    footer: { companyName: "Fourth Signal Capital", contactDetails: "las@example.com" },
    env: { LIMIT_MONITOR_EMAILS: emails },
    transportReady: () => true,
    emailOf: emailOf || (async (customer) => ({ email: `c${customer}@example.com` })),
    ...(pushPortal && { pushPortal }),
    send:
      send ||
      (async (m) => {
        sent.push(m);
        return { messageId: `<m${sent.length}@test>` };
      }),
    readFacilities: async () => {
      reads++;
      const d = days.get(new Date(ms + 5.5 * 3600000).toISOString().slice(0, 10));
      if (d instanceof Error) throw d;
      return d || { facilities: [], errors: [] };
    },
  });
  const m = {
    memory: store,
    sent,
    get reads() {
      return reads;
    },
    on(date, list, o) {
      days.set(date, list instanceof Error ? list : { facilities: facilitiesOn(date, list, o), errors: o?.errors || [] });
      return m;
    },
    run: (date, time) => runLimitMonitoring({ trigger: "test", by: "tester" }, deps(at(date, time))),
    // The Limit Monitoring Report run (human, 2026-11-11): today's alerts at once.
    report: (date, time = "11:00") => notifyLimitReport({ by: "tester" }, deps(at(date, time))),
    deps: (date, time = "11:00") => deps(at(date, time)),
    store: () => store.data(),
    close: () => {},
  };
  return m;
}
const BELOW = 900000,
  ABOVE = 1100000,
  SANCTION = 1000000;

test("1: below on Monday, Tuesday and Wednesday: one e-mail, on Wednesday, with the three EOD values", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100091", SANCTION, 950000]]).on(TUE, [["100091", SANCTION, BELOW]]).on(WED, [["100091", SANCTION, 850000]]);
  await m.run(MON);
  await m.run(TUE);
  assert.equal(m.sent.length, 0, "not before the third day");
  const { run } = await m.run(WED);
  assert.equal(m.sent.length, 1);
  const mail = m.sent[0];
  assert.equal(mail.to, "c70000100091@example.com", "the customer's registered address in SAP");
  assert.equal(mail.subject, "Action Required: Collateral Value Monitoring Alert – Facility 100091");
  for (const s of ["Customer 100091", "Sanction Number: 100091", "Facility ID: 100091", "Sanctioned Amount: ₹10,00,000.00", "Monday 02-11-2026 EOD Updated Max Loan Amount: ₹9,50,000.00", "Tuesday 03-11-2026 EOD Updated Max Loan Amount: ₹9,00,000.00", "Wednesday 04-11-2026 EOD Updated Max Loan Amount: ₹8,50,000.00", "LAS Monitoring System"])
    assert.ok(mail.text.includes(s), s);
  assert.match(mail.html, /Wednesday 04-11-2026 EOD Updated Max Loan Amount/);
  const [alert] = m.store().alerts;
  assert.deepEqual(
    [alert.facilityId, alert.windowStart, alert.windowEnd, alert.status, alert.attempts[0].status, alert.attempts[0].messageId],
    ["100091", MON, WED, ALERT_STATUS.accepted, "Accepted by mail server", "<m1@test>"],
  );
  assert.deepEqual(run.sent.map((x) => x.status), ["Accepted by mail server"]);
});

for (const [n, label, values] of [
  [2, "TRUE, FALSE, TRUE", [BELOW, ABOVE, BELOW]],
  [3, "FALSE, TRUE, TRUE", [ABOVE, BELOW, BELOW]],
  [4, "TRUE, TRUE, FALSE", [BELOW, BELOW, ABOVE]],
  [5, "equal on Monday, then TRUE, TRUE", [SANCTION, BELOW, BELOW]],
])
  test(`${n}: ${label}: no e-mail`, async (t) => {
    const m = monitor();
    t.after(m.close);
    [MON, TUE, WED].forEach((d, i) => m.on(d, [["100091", SANCTION, values[i]]]));
    for (const d of [MON, TUE, WED]) await m.run(d);
    assert.equal(m.sent.length, 0);
    assert.deepEqual(m.store().alerts, []);
  });

test("6: a missing EOD day breaks the run: not run on Tuesday, or Tuesday's price not of Tuesday", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100091", SANCTION, BELOW]]).on(WED, [["100091", SANCTION, BELOW]]);
  await m.run(MON);
  await m.run(WED);
  assert.equal(m.sent.length, 0, "Tuesday has no record at all");
  // Tuesday ran, but FSDB's price for the line was Monday's: incomplete, unknown, never TRUE.
  const n = monitor();
  t.after(n.close);
  // Another facility priced on Tuesday makes Tuesday a market day; 100091's price is Monday's.
  n.on(MON, [["100091", SANCTION, BELOW]]).on(TUE, [["100091", SANCTION, BELOW, MON], ["100092", SANCTION, ABOVE]]).on(WED, [["100091", SANCTION, BELOW]]);
  await n.run(MON);
  await n.run(TUE);
  await n.run(WED);
  const tuesday = n.store().days.find((d) => d.date === TUE);
  assert.equal(tuesday.status, "captured");
  assert.deepEqual([tuesday.snapshots["9990/100091"].complete, tuesday.snapshots["9990/100091"].updatedMaxLoan], [false, BELOW]);
  assert.match(tuesday.snapshots["9990/100091"].reason, /no price for 30100091 on 2026-11-03; the latest is from 2026-11-02/);
  assert.equal(n.sent.length, 0);
  // A facility FSDB cannot price is unknown: no snapshot counts.
  const snap = eodSnapshot(facilitiesOn(WED, [["100091", SANCTION, null]])[0], WED);
  assert.deepEqual([snap.complete, breached(snap)], [false, null]);
});

test("7: SAP or FSDB unreadable: the day fails, nothing is kept, no e-mail; tried again later", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100091", SANCTION, BELOW]]).on(TUE, [["100091", SANCTION, BELOW]]).on(WED, new Error("SAP could not be reached (FortiVPN down)"));
  await m.run(MON);
  await m.run(TUE);
  const { run } = await m.run(WED);
  assert.equal(run.captured, "failed");
  assert.match(run.errors[0], /SAP could not be reached/);
  assert.equal(m.sent.length, 0);
  assert.equal(m.store().days.find((d) => d.date === WED).status, "failed");
  // FSDB unreadable (the API answers, its prices do not): failed too, never a value of 0.
  const n = monitor();
  t.after(n.close);
  n.on(WED, [["100091", SANCTION, null]], { errors: ["FSDB: FSDB did not answer within 15000 ms."] });
  assert.equal((await n.run(WED)).run.captured, "failed");
  // Later the same day SAP answers: the day is captured then (the scheduler's retry).
  m.on(WED, [["100091", SANCTION, BELOW]]);
  await m.run(WED, "19:45");
  assert.equal(m.store().days.find((d) => d.date === WED).status, "captured");
  assert.equal(m.sent.length, 1, "the run of three is complete once Wednesday is captured");
});

test("8: run again, restarted or the next day of the same breach: never a second e-mail; a new breach is a new one", async (t) => {
  const m = monitor();
  t.after(m.close);
  for (const d of [MON, TUE, WED, THU]) m.on(d, [["100091", SANCTION, BELOW]]);
  for (const d of [MON, TUE, WED]) await m.run(d);
  await m.run(WED, "20:00");
  await m.run(WED, "23:00");
  const reads = m.reads;
  await m.run(WED, "23:30");
  assert.equal(m.reads, reads, "Wednesday's EOD is captured once, never read or overwritten again");
  await m.run(THU);
  assert.equal(m.sent.length, 1, "Thursday is the same breach");
  // Friday above, then three days below again: a new breach, a new e-mail.
  m.on(FRI, [["100091", SANCTION, ABOVE]]).on(SAT, [["100091", SANCTION, ABOVE]], { priceDate: FRI }).on(SUN, [["100091", SANCTION, ABOVE]], { priceDate: FRI });
  m.on(MON2, [["100091", SANCTION, BELOW]]);
  for (const d of [FRI, SAT, SUN, MON2]) await m.run(d);
  m.on("2026-11-10", [["100091", SANCTION, BELOW]]).on("2026-11-11", [["100091", SANCTION, BELOW]]);
  await m.run("2026-11-10");
  await m.run("2026-11-11");
  assert.equal(m.sent.length, 2);
  assert.deepEqual(m.store().alerts.map((a) => [a.windowStart, a.windowEnd]), [["2026-11-09", "2026-11-11"], [MON, WED]]);
});

test("9: the mail server refuses: recorded Failed, tried again after the retry time, at most maxEmailAttempts times", async (t) => {
  let fail = 0;
  const m = monitor({
    config: { retryMinutes: 30, maxEmailAttempts: 3 },
    send: async () => {
      fail++;
      throw new Error("The email could not be sent (ECONNREFUSED).");
    },
  });
  t.after(m.close);
  for (const d of [MON, TUE, WED]) m.on(d, [["100091", SANCTION, BELOW]]);
  for (const d of [MON, TUE, WED]) await m.run(d);
  let [alert] = m.store().alerts;
  assert.deepEqual([alert.status, alert.attempts.length, alert.attempts[0].status], [ALERT_STATUS.owed, 1, "Failed"]);
  assert.match(alert.attempts[0].error, /ECONNREFUSED/);
  await m.run(WED, "19:10");
  assert.equal(fail, 1, "not before the retry time");
  await m.run(WED, "19:31");
  await m.run(WED, "20:02");
  [alert] = m.store().alerts;
  assert.deepEqual([fail, alert.status], [3, ALERT_STATUS.exhausted]);
  await m.run(WED, "21:00");
  assert.equal(fail, 3, "no more after the last attempt");
  // The scheduler comes back for a failed e-mail only once its retry time has come.
  const cfg = limitConfig({ retryMinutes: 30, maxEmailAttempts: 5 });
  const data = { days: [{ date: WED, status: "captured" }], runs: [{ date: WED, startedAt: new Date(at(WED)).toISOString() }], alerts: [{ status: ALERT_STATUS.owed, attempts: [{ status: "Failed", at: new Date(at(WED)).toISOString() }] }] };
  assert.equal(limitScheduleCheck(data, cfg, at(WED, "19:20")), "already done today");
  assert.equal(limitScheduleCheck(data, cfg, at(WED, "19:31")), "run");
});

test("weekends and market holidays are not EOD cycles and do not break the run", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(THU, [["100091", SANCTION, BELOW]]).on(FRI, [["100091", SANCTION, BELOW]]);
  // Saturday and Sunday: FSDB's latest price is Friday's.
  m.on(SAT, [["100091", SANCTION, BELOW]], { priceDate: FRI }).on(SUN, [["100091", SANCTION, BELOW]], { priceDate: FRI });
  m.on(MON2, [["100091", SANCTION, BELOW]]);
  for (const d of [THU, FRI, SAT, SUN, MON2]) await m.run(d);
  assert.deepEqual(m.store().days.map((d) => [d.date, d.status]).slice(0, 3), [[MON2, "captured"], [SUN, "noMarket"], [SAT, "noMarket"]]);
  assert.equal(m.sent.length, 1);
  assert.match(m.sent[0].text, /Thursday 05-11-2026 .*\n.*Friday 06-11-2026 .*\n.*Monday 09-11-2026/);
});

test("several facilities, each on its own: one breached, one not, one whose e-mail cannot be read", async (t) => {
  const m = monitor({
    emailOf: async (customer) => {
      if (customer === "70000100093") throw new Error("SAP business partner service timed out");
      return { email: `c${customer}@example.com` };
    },
  });
  t.after(m.close);
  for (const d of [MON, TUE, WED])
    m.on(d, [
      ["100091", SANCTION, BELOW],
      ["100092", SANCTION, ABOVE],
      ["100093", SANCTION, BELOW],
    ]);
  for (const d of [MON, TUE, WED]) await m.run(d);
  assert.deepEqual(m.sent.map((x) => x.to), ["c70000100091@example.com"]);
  const alerts = Object.fromEntries(m.store().alerts.map((a) => [a.facilityId, a]));
  assert.equal(alerts["100092"], undefined);
  assert.deepEqual([alerts["100093"].status, alerts["100093"].attempts[0].status], [ALERT_STATUS.owed, "Not sent"]);
  assert.match(alerts["100093"].attempts[0].reason, /could not be read from SAP: SAP business partner service timed out/);
});

test("e-mails off (LIMIT_MONITOR_EMAILS, its own switch): recorded Not sent with the reason, still owed, never marked sent", async (t) => {
  const m = monitor({ emails: "" });
  t.after(m.close);
  for (const d of [MON, TUE, WED, THU]) m.on(d, [["100091", SANCTION, BELOW]]);
  for (const d of [MON, TUE, WED]) await m.run(d);
  await m.run(WED, "21:00");
  let [alert] = m.store().alerts;
  assert.deepEqual([m.sent.length, alert.status, alert.attempts.length, alert.attempts[0].status], [0, ALERT_STATUS.owed, 1, "Not sent"]);
  assert.match(alert.attempts[0].reason, /LIMIT_MONITOR_EMAILS/);
  // The next day's run tries again (once a day while not sent).
  await m.run(THU);
  [alert] = m.store().alerts;
  assert.equal(alert.attempts.length, 2);
});

test("before the run time the EOD values are not complete: refused, nothing captured", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(WED, [["100091", SANCTION, BELOW]]);
  await assert.rejects(m.run(WED, "15:00"), (e) => e.status === 409 && /after 18:30 IST/.test(e.message));
  assert.equal(m.reads, 0);
});

test("the rule: Outstanding > Updated Max Loan in whole paise; equal and unknown are not TRUE", () => {
  const snap = (outstanding, updatedMaxLoan, complete = true) => ({ outstanding, updatedMaxLoan, complete });
  assert.equal(breached(snap(1000000, 999999.99)), true);
  assert.equal(breached(snap(1000000, 1000000)), false);
  assert.equal(breached(snap(1000000.001, 1000000)), false, "a fraction of a paisa is not a fall");
  assert.equal(breached(snap(1000000, null)), null);
  assert.equal(breached(snap(null, 5)), null);
  assert.equal(breached(snap(1000000, 5, false)), null);
  assert.equal(breached(undefined), null);
  // The facility's figures are the screen's: its lines' max loans added up.
  const [f] = facilitiesOn(WED, [["100091", SANCTION, 850000]]);
  assert.deepEqual([f.sanctionAmount, f.maxLoanNow], [SANCTION, 850000]);
  // Three days are needed; the window is the breach's first three.
  const days = [MON, TUE, WED].map((date) => ({ date, status: "captured", snapshots: { "9990/100091": { ...snap(SANCTION, BELOW), facilityKey: "9990/100091" } } }));
  assert.equal(alertDue(days.slice(0, 2), "9990/100091", TUE).due, false);
  assert.deepEqual(alertDue(days, "9990/100091", WED).window.map((d) => d.date), [MON, TUE, WED]);
});

test("the e-mail refuses to go with a field it cannot fill", () => {
  const d = { customerName: "Osprey", sanctionNo: "100091", facilityId: "100091", sanctionAmount: SANCTION, outstanding: SANCTION, window: [{ date: MON, updatedMaxLoan: 1 }, { date: TUE, updatedMaxLoan: 2 }, { date: WED, updatedMaxLoan: 3 }], companyName: "FS", contactDetails: "x" };
  assert.equal(limitAlertEmail(d).subject, "Action Required: Collateral Value Monitoring Alert – Facility 100091");
  assert.throws(() => limitAlertEmail({ ...d, window: d.window.slice(0, 2) }), (e) => e.status === 422 && /three EOD/.test(e.message));
  assert.throws(() => limitAlertEmail({ ...d, customerName: "" }), (e) => e.status === 422 && /Customer Name/.test(e.message));
  assert.throws(() => limitAlertEmail({ ...d, outstanding: null }), (e) => e.status === 422 && /Outstanding Amount/.test(e.message));
});

test("the report run (human, 2026-11-11): today's alert at once, before the EOD time, once per facility per day", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100091", SANCTION, BELOW], ["100092", SANCTION, ABOVE]]);
  // 11:00 IST, long before the EOD run: sent now, only for the facility below its sanctioned amount.
  const first = await m.report(MON);
  assert.equal(first.raised, 1);
  assert.deepEqual(first.sent.map((x) => [x.facilityId, x.status]), [["100091", "Accepted by mail server"]]);
  assert.equal(m.sent.length, 1);
  const mail = m.sent[0];
  assert.equal(mail.to, "c70000100091@example.com");
  assert.equal(mail.subject, "Action Required: Collateral Value Monitoring Alert – Facility 100091");
  assert.match(mail.text, /as of the Limit Monitoring Report run on 02-11-2026, the outstanding balance on your facility is above the updated maximum loan amount/);
  assert.match(mail.text, /Monday 02-11-2026 Updated Max Loan Amount: ₹9,00,000\.00/);
  // Run again the same day (another user, a Refresh): nothing new.
  const again = await m.report(MON, "15:00");
  assert.equal(again.raised, 0);
  assert.deepEqual(again.sent, []);
  assert.equal(m.sent.length, 1, "no duplicate");
  // The next day is its own event.
  m.on(TUE, [["100091", SANCTION, BELOW]]);
  await m.report(TUE);
  assert.equal(m.sent.length, 2);
  const alerts = m.store().alerts.filter((a) => a.kind === SAME_DAY);
  assert.deepEqual(alerts.map((a) => [a.facilityId, a.raisedOn, a.status]).sort(), [["100091", MON, ALERT_STATUS.accepted], ["100091", TUE, ALERT_STATUS.accepted]]);
});

test("the report run's alerts stay apart from the EOD three-day alert: neither stands in for the other", async (t) => {
  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100091", SANCTION, BELOW]]).on(TUE, [["100091", SANCTION, BELOW]]).on(WED, [["100091", SANCTION, BELOW]]);
  for (const d of [MON, TUE, WED]) await m.report(d);
  assert.equal(m.sent.length, 3, "one report alert a day");
  for (const d of [MON, TUE, WED]) await m.run(d);
  // The EOD breach of three days still raises and sends its own alert, once.
  assert.equal(m.sent.length, 4);
  assert.match(m.sent[3].text, /three consecutive End-of-Day monitoring cycles/);
  // A report alert not sent (e-mails off) is never picked up by a later EOD run.
  const off = monitor({ emails: "off" });
  t.after(off.close);
  off.on(MON, [["100093", SANCTION, BELOW]]).on(TUE, [["100093", SANCTION, ABOVE]]);
  const r = await off.report(MON);
  assert.equal(r.sent[0].status, "Not sent");
  await off.run(TUE);
  const alert = off.store().alerts.find((a) => a.kind === SAME_DAY);
  assert.equal(alert.attempts.length, 1, "EOD did not try it");
});

test("consecutiveDays 1 (human, 2026-11-11, for testing): the EOD e-mail goes the first day a facility is short, once per shortfall", async (t) => {
  const m = monitor({ config: { consecutiveDays: 1 } });
  t.after(m.close);
  m.on(MON, [["100094", SANCTION, BELOW]]).on(TUE, [["100094", SANCTION, BELOW]]);
  await m.run(MON);
  assert.equal(m.sent.length, 1, "on the first day");
  assert.match(m.sent[0].text, /the outstanding balance on your facility was above the updated maximum loan amount at the End-of-Day monitoring cycle of 02-11-2026/);
  assert.match(m.sent[0].text, /Monday 02-11-2026 EOD Updated Max Loan Amount: ₹9,00,000\.00/);
  await m.run(TUE);
  assert.equal(m.sent.length, 1, "the same shortfall is not alerted again");
});

test("a report alert not sent for a missing setting goes on the next run of the report once it is set, still only once", async (t) => {
  const m = monitor({ emails: "off" });
  t.after(m.close);
  m.on(MON, [["100095", SANCTION, BELOW]]);
  assert.equal((await m.report(MON, "10:00")).sent[0].status, "Not sent");
  assert.equal(m.sent.length, 0);
  // The setting is fixed: the next run sends it, and a run after that sends nothing new.
  const on = { ...m, report: (date, time) => notifyLimitReport({ by: "tester" }, { ...m.deps(date, time), env: { LIMIT_MONITOR_EMAILS: "on" } }) };
  assert.equal((await on.report(MON, "10:05")).sent[0].status, "Accepted by mail server");
  assert.equal(m.sent.length, 1);
  assert.deepEqual((await on.report(MON, "10:10")).sent, []);
  assert.equal(m.sent.length, 1, "never twice");
});

test("the alert e-mail carries the report's three options as links to the facility in LAS (human, 2026-11-11)", async (t) => {
  // The format the report reads back: #limits/<action>.<company code>.<facility>.
  assert.equal(actionTab("pledge", "9990", "100105"), "pledge.9990.100105");
  assert.deepEqual(parseActionTab("prepayment.9990.100105"), { id: "prepayment", companyCode: "9990", facilityId: "100105" });
  assert.equal(parseActionTab("delete.9990.100105"), null, "only the three actions");
  assert.equal(actionTab("sell", "99/90", "1"), "", "nothing that could break out of the link");
  assert.deepEqual(actionLinks("", "9990", "100105"), [], "no address, no links");

  const m = monitor();
  t.after(m.close);
  m.on(MON, [["100096", SANCTION, BELOW]]);
  await notifyLimitReport({ by: "tester" }, { ...m.deps(MON), appUrl: () => "https://las.example.com/" });
  const mail = m.sent[0];
  for (const [label, action] of [["Do Prepayment", "prepayment"], ["Pledge Extra Collateral", "pledge"], ["Authority to Sell the Collateral", "sell"]]) {
    const url = `https://las.example.com/#limits/${action}.9990.100096`;
    assert.ok(mail.text.includes(`${label}: ${url}`), label);
    assert.ok(mail.html.includes(`href="${url}"`) && mail.html.includes(`>${label}</a>`), label + " button");
  }
});

/* A portal customer (PORTAL-<id> on its business partner, human 2026-11-16) finds the alert in the
   portal's Notification Center too: told once with the email as sent, keyed by the alert. */
test("a portal customer's alert is told to the portal once, keyed by the alert; another customer's is not", async (t) => {
  const told = [];
  const m = monitor({
    emailOf: async (customer) => ({ email: `c${customer}@example.com`, externalId: customer === "70000100091" ? "PORTAL-84" : "" }),
    pushPortal: async (mail, notice, copy) => {
      told.push({ mail, notice, copy });
      return { pushed: true };
    },
  });
  t.after(m.close);
  for (const d of [MON, TUE, WED]) m.on(d, [["100091", SANCTION, BELOW], ["100092", SANCTION, BELOW]]);
  for (const d of [MON, TUE, WED]) await m.run(d);
  await m.run(WED, "20:00");
  assert.equal(m.sent.length, 2);
  // Both emails are offered; only the portal customer's carries its external id (pushPortalNotice skips the other).
  const mine = told.filter((x) => x.mail.externalId === "PORTAL-84");
  assert.equal(mine.length, 1);
  const [{ mail, notice, copy }] = mine;
  const alert = m.store().alerts.find((a) => a.facilityId === "100091");
  assert.deepEqual(notice, { type: "email", source_key: `limit-alert:${alert.id}`, sanction_no: "100091", sent_by: "LAS" });
  assert.deepEqual([mail.to, mail.subject], ["c70000100091@example.com", "Action Required: Collateral Value Monitoring Alert – Facility 100091"]);
  assert.match(copy.body, /Wednesday 04-11-2026 EOD Updated Max Loan Amount/);
  assert.match(copy.body, /src="data:image\/png;base64,/);
  assert.doesNotMatch(copy.body, /cid:/);
  assert.match(copy.summary, /facility 100091/);
});

/* The Action button (POST /api/limit-monitoring/report-run): the browser sends each customer's external id with its e-mail, so a
   portal customer's alert reaches the portal like the scheduled one's. The store, the mail and the push are test doubles. */
async function reportRun(t, body) {
  const { postLimitReportRun } = await import("../server/controllers/limit-monitoring.controller.mjs");
  const sent = [],
    told = [];
  const req = { headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
  let out;
  const res = { writeHead() {}, end(b) { out = JSON.parse(b); } };
  await postLimitReportRun({ req, res, user: { username: "maker1", role: "admin" } }, {
    store: memoryLimitStore(),
    now: () => at(MON, "11:00"),
    config: limitConfig({}),
    footer: { companyName: "Fourth Signal Capital", contactDetails: "las@example.com" },
    env: { LIMIT_MONITOR_EMAILS: "on" },
    transportReady: () => true,
    appUrl: () => "http://las.test",
    send: async (m) => (sent.push(m), { messageId: "<m@test>" }),
    pushPortal: async (mail, notice, copy) => (told.push({ mail, notice, copy }), { pushed: true }),
  });
  return { out, sent, told };
}
const runBody = (extra = {}) => ({
  // The rule is the Outstanding against the Updated Max Loan Amount: the fixtures carry none, so one is given (above BELOW).
  facilities: facilitiesOn(MON, [["0800", SANCTION, BELOW]]).map((f) => ({ ...f, outstanding: SANCTION })),
  emails: { 700000800: "c800@example.com" },
  emailErrors: {},
  ...extra,
});

test("report run: the customer's external id from the browser reaches the portal push, keyed by the alert", async (t) => {
  const { out, sent, told } = await reportRun(t, runBody({ externalIds: { 700000800: "PORTAL-84" } }));
  assert.equal(sent.length, 1);
  assert.equal(told.length, 1);
  assert.equal(told[0].mail.externalId, "PORTAL-84");
  assert.equal(told[0].notice.type, "email");
  assert.equal(out.raised, 1);
  assert.match(told[0].notice.source_key, /^limit-alert:LMA-/);
});

test("report run: an older browser sends no externalIds: the mail goes, the id is empty, nothing throws", async (t) => {
  const { sent, told } = await reportRun(t, runBody());
  assert.equal(sent.length, 1);
  assert.equal(told.length, 1);
  assert.equal(told[0].mail.externalId, "");
});

test("report run: a malformed external id is dropped", async (t) => {
  for (const bad of ["../x", "PORTAL-", "PORTAL-12345678901", "portal-1", "PORTAL-1\n", 7]) {
    const { sent, told } = await reportRun(t, runBody({ externalIds: { 700000800: bad } }));
    assert.equal(sent.length, 1);
    assert.equal(told[0].mail.externalId, "", String(bad));
  }
});
