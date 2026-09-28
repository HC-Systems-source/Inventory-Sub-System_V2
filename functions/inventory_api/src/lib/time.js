'use strict';
// All time windows (24 hours, 3 days, ...) run on Philippine time (Section 13).
// DataStore datetime columns are written as 'YYYY-MM-DD HH:mm:ss' Manila time.
const config = require('./config');

function fmt(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone(),
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const hour = p.hour === '24' ? '00' : p.hour;
  return `${p.year}-${p.month}-${p.day} ${hour}:${p.minute}:${p.second}`;
}

const now = () => fmt(new Date());
const today = () => now().slice(0, 10);
const hoursAgo = (h) => fmt(new Date(Date.now() - h * 3600 * 1000));
const daysAgo = (d) => hoursAgo(d * 24);

// Parses a DataStore datetime (Manila) or a Zoho date ('YYYY-MM-DD') into a Date.
function parse(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00+08:00`);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  if (m) return new Date(`${m[1]}T${m[2]}+08:00`);
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

function ageDays(value) {
  const d = parse(value);
  return d ? (Date.now() - d.getTime()) / 86400000 : null;
}

module.exports = { fmt, now, today, hoursAgo, daysAgo, parse, ageDays };
