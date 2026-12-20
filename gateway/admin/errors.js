export const DEFAULT_WRITE_FREEZE_REASON = 'Body Gateway writes are frozen for plugin update';

export function createStoppingError() {
  const error = new Error('Body registry is stopping');
  error.code = 'dsh-body/stopping';
  return error;
}

export function createWriteFrozenError(reason) {
  const error = new Error(reason || DEFAULT_WRITE_FREEZE_REASON);
  error.code = 'DSH_WRITE_FROZEN';
  error.statusCode = 503;
  return error;
}

export function createValidationError(message) {
  const error = new Error(message);
  error.code = 'dsh-body/validation-failed';
  return error;
}

export function formatPreflightError(error) {
  const msg = error instanceof Error ? error.message : String(error);
  const causeMsg = error?.cause instanceof Error ? error.cause.message : '';
  return causeMsg && !msg.includes(causeMsg) ? `${msg}: ${causeMsg}` : msg;
}
