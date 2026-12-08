// Tables for a spreadsheet. Where numbers are written with a decimal comma (`decimal` is
// ',') spreadsheets expect the columns to be separated by semicolons.

export const csvNumber = (decimal) => (value, places = 2) => (Number.isFinite(value) ? value.toFixed(places).replace('.', decimal) : '');

export function csvText(rows, decimal) {
  const separator = decimal === ',' ? ';' : ',';
  const cell = (value) => {
    const s = String(value);
    return s.includes(separator) || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // The mark at the start tells spreadsheets the letters are UTF-8.
  return `﻿${rows.map((row) => row.map(cell).join(separator)).join('\r\n')}\r\n`;
}
