/*
 * Command handlers for master data and policy maintenance.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { marginScan } from "../margin.mjs";
import { check, date, id, number, text, today } from "../validation.mjs";
export const settingsCommands = {
  securitySave(s, u, b) {
    let sec = s.securities.find((x) => x.id === b.id);
    check(
      [
        "Equity",
        "Equity MF",
        "Debt MF",
        "Insurance",
        "Fixed Deposit",
        "Bank Guarantee",
      ].includes(b.type),
      "Invalid security type.",
    );
    check(
      ["Group 1", "Group 2", "Group 3"].includes(b.group),
      "Choose a SEBI classification group.",
    );
    const v = {
      name: text(b.name, "Security name"),
      isin: text(b.isin, "ISIN / identifier"),
      classId: text(b.classId, "Class ID"),
      type: b.type,
      price: number(b.price, 0.001),
      priceDate: date(b.priceDate),
      eligible: !!b.eligible,
      // Shared credit risk, for the issuer concentration cap.
      issuer: text(b.issuer || b.name, "Issuer"),
      group: b.group,
    };
    check(v.priceDate <= today(), "Price date cannot be in the future.");
    check(
      !s.securities.some((x) => x.id !== b.id && x.isin === v.isin),
      "ISIN already exists.",
    );
    if (sec) Object.assign(sec, v);
    else {
      s.securities.unshift({ id: id("SEC"), ...v });
    }
    marginScan(s);
  },
  settingsSave(s, u, b) {
    for (const k of ["equityLtv", "equityMfLtv", "debtLtv", "insuranceLtv"])
      s.settings[k] = number(b[k], 1, 95);
    s.settings.priceMaxAge = number(b.priceMaxAge, 0, 30);
    s.settings.marginDays = number(b.marginDays, 1, 30);
    check(
      Number.isInteger(s.settings.marginDays),
      "Margin days must be an integer.",
    );
    s.settings.maintenanceBuffer = number(b.maintenanceBuffer, 0, 45);
    s.settings.penalRate = number(b.penalRate, 0, 30);
    s.settings.group1Threshold = number(b.group1Threshold, 0);
    s.settings.bounceCharge = number(b.bounceCharge, 0, 100000);
    for (const k of ["concentrationLimit", "issuerConcentrationLimit"])
      s.settings[k] = number(b[k], 1, 100);
    check(
      s.settings.issuerConcentrationLimit >= s.settings.concentrationLimit,
      "The issuer cap cannot be tighter than the single-security cap.",
    );
    /*
     * Cure bands arrive as a list and are stored sorted, because the lookup returns
     * the first band the LTV fits inside — unsorted bands would silently hand a
     * severe breach the window meant for a mild one.
     */
    if (b.marginBands !== undefined) {
      const bands = (
        typeof b.marginBands === "string"
          ? b.marginBands
              .split(",")
              .map((pair) => pair.split(":"))
              .map(([upto, days]) => ({ upto, days }))
          : b.marginBands
      ).map((band) => ({
        upto: number(band.upto, 0.1, 999),
        days: number(band.days, 1, 90),
      }));
      check(bands.length > 0, "Configure at least one cure band.");
      check(
        bands.every((band) => Number.isInteger(band.days)),
        "Cure days must be whole working days.",
      );
      bands.sort((x, y) => x.upto - y.upto);
      check(
        bands.every((band, i) => i === 0 || band.upto > bands[i - 1].upto),
        "Each cure band must start above the one before it.",
      );
      s.settings.marginBands = bands;
    }
    check(
      ["FIFO", "Proportional"].includes(b.allocation),
      "Invalid allocation method.",
    );
    s.settings.allocation = b.allocation;
    s.settings.company = text(b.company, "Company");
    s.settings.lenderDemat = text(b.lenderDemat, "Lender demat");
    s.settings.holidays = (b.holidays || "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean)
      .map(date);
    marginScan(s);
  },
};
