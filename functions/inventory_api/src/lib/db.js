'use strict';
// Thin wrapper over Catalyst DataStore + ZCQL.
// ZCQL returns at most 300 rows per query, so queryAll() pages by ROWID.

function q(value) {
  // Values used inside ZCQL are IDs, codes and statuses. Quotes/backslashes are
  // stripped rather than escaped so user text can never change a query.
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

// Catalyst does not hand out ROWIDs in time order, so lists are sorted by a
// time column (the first of `fields` that a row has). Newest first.
function newestFirst(rows, ...fields) {
  const at = (r) => { for (const f of fields) if (r[f]) return String(r[f]); return ''; };
  return rows.slice().sort((a, b) => at(b).localeCompare(at(a)));
}

class Db {
  constructor(capp) {
    this.ds = capp.datastore();
    this.zcql = capp.zcql();
  }

  table(name) {
    return this.ds.table(name);
  }

  async query(sql) {
    const rows = await this.zcql.executeZCQLQuery(sql);
    return (rows || []).map((r) => r[Object.keys(r)[0]]);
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
    const rows = await this.query(`SELECT * FROM ${tableName} WHERE ROWID = ${id(rowId)}`);
    return rows[0] || null;
  }

  insert(tableName, row) {
    return this.table(tableName).insertRow(row);
  }

  async insertMany(tableName, rows) {
    const out = [];
    for (let i = 0; i < rows.length; i += 200) {
      if (!rows.slice(i, i + 200).length) continue;
      out.push(...(await this.table(tableName).insertRows(rows.slice(i, i + 200))));
    }
    return out;
  }

  update(tableName, rowId, fields) {
    return this.table(tableName).updateRow({ ROWID: rowId, ...fields });
  }

  async updateMany(tableName, rows) {
    for (let i = 0; i < rows.length; i += 200) {
      if (rows.slice(i, i + 200).length) await this.table(tableName).updateRows(rows.slice(i, i + 200));
    }
  }

  async deleteMany(tableName, rowIds) {
    const t = this.table(tableName);
    for (const id of rowIds) await t.deleteRow(id);
  }
}

module.exports = { Db, q, inList, id, idList, bool, num, newestFirst };
