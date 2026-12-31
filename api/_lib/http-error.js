// The error every handler throws on purpose, and the one place it becomes a
// response. Its own file so a handler can use it without loading an auth SDK.
// NOT an endpoint itself.
class HttpError extends Error {
  constructor(status, payload) {
    super(payload.error || "HTTP error");
    this.status = status;
    this.payload = payload;
  }
}

/** Translate a requireUser() throw into a JSON response. */
function sendAuthError(res, err) {
  if (err instanceof HttpError) {
    return res.status(err.status).json(err.payload);
  }
  console.error("Auth error:", err);
  return res.status(500).json({ error: "Something went wrong." });
}

module.exports = { HttpError, sendAuthError };
