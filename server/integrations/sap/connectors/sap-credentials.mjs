/*
 * The SAP login of a connector (docs/SAP-CONNECTION-MODES.md, Q5): who LAS signs in to SAP as, and
 * how that login is put on a request. The connector owns one; the registry asks it for each "auth"
 * block's header when config/sap-services.json is read, and sap-core.mjs asks the connector (which
 * asks this) to authorize every request it sends.
 *
 *   SapCredentials        the contract: headerFor(authName, authDef) → "Basic …" (or throws
 *                         MissingCredentialError: that block's services are marked unavailable,
 *                         LAS still starts), authorize(service, headers) → headers
 *   BasicEnvCredentials   user from config/sap-services.json, password from the environment ONLY
 *                         (.env locally, an App Service setting when hosted). Never a built-in value:
 *                         a password in the code reaches git and, once, reached the browser bundle.
 *
 * Never logs or returns the password; error messages name the variable, not its value.
 */

export class MissingCredentialError extends Error {
  constructor(message) {
    super(message);
    this.name = "MissingCredentialError";
  }
}

export class SapCredentials {
  constructor() {
    if (new.target === SapCredentials) throw new TypeError("SapCredentials is abstract: use a subclass such as BasicEnvCredentials.");
  }

  /** The Authorization header value for one "auth" block of config/sap-services.json. */
  // eslint-disable-next-line no-unused-vars
  headerFor(authName, authDef) {
    throw new TypeError(`${this.constructor.name} does not implement headerFor().`);
  }

  /** Puts the service's login on an outgoing request's headers (mutates and returns them). */
  authorize(service, headers) {
    if (service?.authHeader) headers.authorization = service.authHeader;
    return headers;
  }
}

export class BasicEnvCredentials extends SapCredentials {
  /** @param {Record<string, string | undefined>} env where passwords are read (process.env by default) */
  constructor(env = typeof process !== "undefined" ? process.env : {}) {
    super();
    this.env = env;
  }

  headerFor(authName, authDef) {
    if (authDef?.kind !== "basic") throw new Error(`auth "${authName}": only kind "basic" is supported.`);
    if (!authDef.user || !authDef.passwordEnv) throw new Error(`auth "${authName}": kind "basic" needs both "user" and "passwordEnv".`);
    const password = this.env[authDef.passwordEnv];
    if (!password)
      throw new MissingCredentialError(
        `SAP password not set: environment variable ${authDef.passwordEnv} is empty. Put the SAP password in .env (copy .env.example) or the host's app settings and restart the LAS server; the password is never stored in code or config/.`,
      );
    return "Basic " + Buffer.from(`${authDef.user}:${password}`).toString("base64");
  }
}
