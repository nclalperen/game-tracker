/** An error whose message is written for the user. `cause` keeps what really went wrong. */
export class UserError extends Error {
  constructor(message: string, readonly cause: unknown) {
    super(message);
    this.name = "UserError";
  }
}
