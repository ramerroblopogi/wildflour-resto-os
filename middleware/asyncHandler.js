/**
 * Express 4 does not forward rejected promises to error middleware.
 * Wrap every async controller handler with this.
 */
export const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

export default asyncHandler;
