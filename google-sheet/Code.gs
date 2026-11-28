/**
 * Groceries app – Google Sheet backup.
 *
 * Paste this whole file into the sheet's Apps Script editor
 * (Extensions > Apps Script), then Deploy > New deployment > Web app,
 * Execute as: Me, Who has access: Anyone.
 *
 * The app sends:  { add: [{id, date, amount}], del: [id, ...] }
 *   amount is in cents, date is "YYYY-MM-DD".
 * It gets back:   { entries: [{id, date, amount}, ...] }  (everything in the sheet)
 */

var SHEET_NAME = 'Bills';
var HEADER = ['id', 'date', 'amount_eur', 'saved_at'];

function doGet() {
  return ContentService.createTextOutput('Groceries sync is running. Paste this page\'s link into the app.');
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var req = JSON.parse(e.postData.contents || '{}');
    var sh = getSheet_();
    var del = {};
    (req.del || []).forEach(function (id) { del[String(id)] = true; });

    // 1. deletes (bottom-up so row numbers stay valid)
    var data = sh.getDataRange().getValues();
    for (var i = data.length - 1; i >= 1; i--) {
      if (del[String(data[i][0])]) sh.deleteRow(i + 1);
    }

    // 2. adds (skip ids that already exist or were just deleted)
    data = sh.getDataRange().getValues();
    var have = {};
    for (var j = 1; j < data.length; j++) have[String(data[j][0])] = true;
    var rows = [];
    (req.add || []).forEach(function (x) {
      var id = String(x.id);
      if (have[id] || del[id]) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date) || !(x.amount > 0)) return;
      have[id] = true;
      rows.push([id, x.date, Math.round(x.amount) / 100, new Date()]);
    });
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);

    return json_({ entries: readAll_(sh) });
  } catch (err) {
    return json_({ error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.getRange(1, 1, 1, 4).setValues([HEADER]).setFontWeight('bold');
    sh.getRange('A:B').setNumberFormat('@');      // keep ids and dates as plain text
    sh.getRange('C:C').setNumberFormat('0.00');
    sh.setFrozenRows(1);
  }
  return sh;
}

function readAll_(sh) {
  var tz = Session.getScriptTimeZone();
  var data = sh.getDataRange().getValues();
  var out = [];
  for (var i = 1; i < data.length; i++) {
    var id = String(data[i][0]);
    var d = data[i][1];
    var date = d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : String(d).trim();
    var amount = Math.round(Number(String(data[i][2]).replace(',', '.')) * 100);
    if (id && /^\d{4}-\d{2}-\d{2}$/.test(date) && amount > 0) out.push({ id: id, date: date, amount: amount });
  }
  return out;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
