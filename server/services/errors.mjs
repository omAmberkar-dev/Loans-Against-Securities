/* The error a business rule raises. Its status becomes the HTTP status. */
export class DomainError extends Error {
  /* `field`: the form field the message is about, so the screen can take the user to it. */
  constructor(message, status = 400, { field } = {}) {
    super(message);
    this.status = status;
    if (field) this.field = field;
  }
}
