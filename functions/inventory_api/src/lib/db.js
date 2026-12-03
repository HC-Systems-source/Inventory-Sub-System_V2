'use strict';
// Thin wrapper over Postgres (was: Catalyst DataStore + ZCQL). The public
// surface (Db, q, inList, id, idList, bool, num, newestFirst) is unchanged on
// purpose -- every caller elsewhere builds raw SELECT strings with q() /
// inList() / idList() / id(), and those are already plain ANSI SQL, so they
// run against Postgres with no changes at the call sites.

function q(value) {
  // Values used inside queries are IDs, codes and statuses. Quotes/backslashes
  // are stripped rather than escaped so user text can never change a query.
  return `'${String(value === undefined || value === null ? '' : value).replace(/['\\]/g, '')}'`;
}

function inList(values) {
  const uniq = [...new Set(values.filter((v) => v !== undefined && v !== null && v !== ''))];
  return uniq.length ? `(${uniq.map(q).join(',')})` : "('__none__')";
}

// ROWIDs are numeric; they are written unquoted and reduced to digits.
function id(value) {
  const d = String(value === undefined || value === null ? '' : value).replace(/\D/g, '');
  return d || '0';
}

function idList(values) {
  const uniq = [...new Set(values.map((v) => String(v || '').replace(/\D/g, '')).filter(Boolean))];
  return uniq.length ? `(${uniq.join(',')})` : '(0)';
}

function bool(v) {
  return v === true || v === 'true' || v === 1 || v === '1';
}

function num(v) {
  const n = Number(v);
  return isNaN(n) ? 0 : n;
}

// Rows are not handed out in time order, so lists are sorted by a time
// column (the first of `fields` that a row has). Newest first.
function newestFirst(rows, ...fields) {
  const at = (r) => { for (const f of fields) if (r[f]) return String(r[f]); return ''; };
  return rows.slice().sort((a, b) => at(b).localeCompare(at(a)));
}

// Postgres always returns the system id column as `rowid` (unquoted
// identifiers fold to lowercase). Every caller elsewhere reads `.ROWID`
// (a string, as Catalyst returned it), so that is the one translation point.
function mapRow(r) {
  if (!r || !Object.prototype.hasOwnProperty.call(r, 'rowid')) return r;
  const { rowid, ...rest } = r;
  return { ROWID: String(rowid), ...rest };
}

class Db {
  constructor(pool) {
    this.pool = pool;
  }

  async query(sql) {
    const { rows } = await this.pool.query(sql);
    return rows.map(mapRow);
  }

  // Pages through every matching row. `where` must not contain ORDER BY / LIMIT.
  async queryAll(tableName, where = '', maxPages = 50) {
    const out = [];
    let lastId = '0';
    for (let i = 0; i < maxPages; i++) {
      const cond = [`ROWID > ${lastId}`];
      if (where) cond.push(`(${where})`);
      const rows = await this.query(`SELECT * FROM ${tableName} WHERE ${cond.join(' AND ')} ORDER BY ROWID ASC`);
      out.push(...rows);
      if (rows.length < 300) break;
      lastId = rows[rows.length - 1].ROWID;
    }
    return out;
  }

  async get(tableName, rowId) {
    const { rows } = await this.pool.query(`SELECT * FROM ${tableName} WHERE ROWID = $1`, [id(rowId)]);
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async insert(tableName, row) {
    const cols = Object.keys(row);
    const params = cols.map((c) => row[c]);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
    const { rows } = await this.pool.query(
      `INSERT INTO ${tableName} (${cols.join(',')}) VALUES (${placeholders}) RETURNING *`,
      params,
    );
    return mapRow(rows[0]);
  }

  async insertMany(tableName, rows) {
    if (!rows.length) return [];
    const out = [];
    for (let i = 0; i < rows.length; i += 200) {
      const batch = rows.slice(i, i + 200);
      if (!batch.length) continue;
      const cols = [...new Set(batch.flatMap((r) => Object.keys(r)))];
      const params = [];
      const valueGroups = batch.map((r) => {
        const placeholders = cols.map((c) => {
          params.push(c in r ? r[c] : null);
          return `$${params.length}`;
        });
        return `(${placeholders.join(',')})`;
      });
      // eslint-disable-next-line no-await-in-loop
      const { rows: inserted } = await this.pool.query(
        `INSERT INTO ${tableName} (${cols.join(',')}) VALUES ${valueGroups.join(',')} RETURNING *`,
        params,
      );
      out.push(...inserted.map(mapRow));
    }
    return out;
  }

  async update(tableName, rowId, fields) {
    const cols = Object.keys(fields).filter((c) => c !== 'ROWID');
    if (!cols.length) return this.get(tableName, rowId);
    const params = cols.map((c) => fields[c]);
    const sets = cols.map((c, i) => `${c} = $${i + 1}`).join(',');
    const { rows } = await this.pool.query(
      `UPDATE ${tableName} SET ${sets} WHERE ROWID = $${params.length + 1} RETURNING *`,
      [...params, id(rowId)],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async updateMany(tableName, rows) {
    for (const row of rows) {
      const { ROWID, ...fields } = row;
      // eslint-disable-next-line no-await-in-loop
      await this.update(tableName, ROWID, fields);
    }
  }

  async deleteMany(tableName, rowIds) {
    for (const rowId of rowIds) {
      // eslint-disable-next-line no-await-in-loop
      await this.pool.query(`DELETE FROM ${tableName} WHERE ROWID = $1`, [id(rowId)]);
    }
  }
}

module.exports = { Db, q, inList, id, idList, bool, num, newestFirst };
