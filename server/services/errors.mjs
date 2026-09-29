/* The error a business rule raises. Its status becomes the HTTP status. */
export class DomainError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
