'use strict';

class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const badRequest = (msg, details) => new AppError(400, msg, details);
const unauthorized = (msg) => new AppError(401, msg || 'Please log in.');
const forbidden = (msg) => new AppError(403, msg || 'You do not have permission to do this.');
const notFound = (msg) => new AppError(404, msg || 'Not found.');
const conflict = (msg, details) => new AppError(409, msg, details);

// Wraps an async express handler so thrown errors reach the error middleware.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, wrap };
