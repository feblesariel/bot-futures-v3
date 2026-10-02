// Transport/database failures never invalidate a browser's authentication.
export function isSessionFailure(error) {
  return (
    error.status === 401 &&
    ["UNAUTHORIZED", "INVALID_CREDENTIALS"].includes(error.code)
  );
}
