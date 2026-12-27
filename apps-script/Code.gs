/**
 * MTF Hurdle Tracker — Google Apps Script Live NSE LTP Endpoint
 * ============================================================================
 * Serves Google Sheet symbols (Column A) and GOOGLEFINANCE prices (Column B)
 * as a clean, CORS-friendly JSON map: { "POWERGRID": 312.45, "CAMS": 4180.00 }
 *
 * SETUP:
 *   1. Open a new Google Sheet.
 *   2. Put headers in Row 1 (or run `setupSheet()` once from this editor):
 *        A1: Symbol    |    B1: LTP
 *   3. Enter NSE symbols in Column A starting at A2 (e.g., POWERGRID, CAMS, RELIANCE).
 *   4. In Column B (B2 downward), enter:
 *        =IF(A2="","",GOOGLEFINANCE("NSE:"&A2))
 *   5. Extensions -> Apps Script -> paste this file -> Save.
 *   6. Deploy -> New deployment -> Select type: Web app
 *        - Execute as: Me
 *        - Who has access: Anyone
 *   7. Copy the deployed Web App `/exec` URL into MTF Hurdle Tracker -> Settings.
 *
 * NOTE ON CORS:
 *   Google Apps Script Web Apps deployed as "Anyone" return JSON with
 *   redirect + permissive CORS headers for simple GET requests (no custom headers).
 */

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetName = (e && e.parameter && e.parameter.sheet) ? String(e.parameter.sheet) : null;
    var sheet = sheetName ? ss.getSheetByName(sheetName) : ss.getSheets()[0];

    if (!sheet) {
      return jsonResponse({ error: 'Sheet not found' });
    }

    var lastRow = sheet.getLastRow();
    var prices = {};

    if (lastRow >= 2) {
      // Read Columns A (Symbol) and B (LTP) from row 2 to lastRow
      var rows = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

      for (var i = 0; i < rows.length; i++) {
        var rawSymbol = String(rows[i][0] || '')
          .trim()
          .toUpperCase()
          .replace(/^NSE:\s*/i, '')
          .replace(/^BSE:\s*/i, '');

        if (!rawSymbol) continue;

        var rawPrice = rows[i][1];

        // Skip Google Finance transient errors/loading strings
        if (
          rawPrice === '' ||
          rawPrice === null ||
          rawPrice === undefined ||
          (typeof rawPrice === 'string' && /^(#N\/A|#REF!|#VALUE!|#ERROR!|Loading)/i.test(rawPrice.trim()))
        ) {
          continue;
        }

        var parsed = typeof rawPrice === 'number'
          ? rawPrice
          : parseFloat(String(rawPrice).replace(/[^0-9.-]/g, ''));

        if (isFinite(parsed) && parsed > 0) {
          prices[rawSymbol] = Math.round(parsed * 100) / 100;
        }
      }
    }

    return jsonResponse(prices);
  } catch (err) {
    return jsonResponse({ error: String(err && err.message ? err.message : err) });
  }
}

/**
 * Helper to return clean JSON via ContentService.
 */
function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Optional one-time helper: run `setupSheet()` from the Apps Script editor
 * to populate headers, sample NSE tickers, and GOOGLEFINANCE formulas.
 */
function setupSheet() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  sheet.getRange('A1:B1').setValues([['Symbol', 'LTP']]).setFontWeight('bold');

  var samples = [['POWERGRID'], ['CAMS'], ['RELIANCE']];
  sheet.getRange(2, 1, samples.length, 1).setValues(samples);

  var formulas = [];
  for (var r = 2; r <= 50; r++) {
    formulas.push(['=IF(A' + r + '="","",GOOGLEFINANCE("NSE:"&A' + r + '))']);
  }
  sheet.getRange(2, 2, formulas.length, 1).setFormulas(formulas);
  sheet.autoResizeColumns(1, 2);
}
