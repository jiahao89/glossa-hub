/**
 * Robust RFC 4180-compliant CSV parser.
 * Properly handles quoted fields, commas inside quotes, escaped double quotes (""), and line breaks.
 * @param {string} text - The raw CSV string.
 * @returns {string[][]} Array of rows, where each row is an array of string values.
 */
/**
 * Parse RFC 4180 CSV text and collect integrity diagnostics (unclosed quotes,
 * stray mid-cell quotes, column mismatches, and suspected swallowed multi-line rows).
 * @param {string} text
 * @returns {{ rows: string[][], diagnostics: object }}
 */
export function parseCSVWithDiagnostics(text) {
  if (!text) {
    return {
      rows: [],
      diagnostics: {
        physicalLineCount: 0,
        parsedRowCount: 0,
        expectedColCount: 0,
        unclosedQuote: false,
        strayQuotes: [],
        suspiciousMultilineRows: [],
        columnMismatchRows: [],
        hasSevereIssues: false,
        hasWarnings: false,
      },
    };
  }

  const result = [];
  const rowMeta = [];
  const strayQuotes = [];
  let row = [''];
  let inQuotes = false;
  let currentLine = 1;
  let rowStartLine = 1;
  let rowHadStrayQuote = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];

    if (c === '"') {
      if (inQuotes && next === '"') {
        // Escaped double quote inside quotes -> "" represents a single "
        row[row.length - 1] += '"';
        i++; // skip next quote
      } else if (inQuotes) {
        // Closing quote
        inQuotes = false;
      } else if (row[row.length - 1] === '') {
        // Opening quote at the start of a cell
        inQuotes = true;
      } else {
        // Unescaped quote inside an unquoted cell: keep literal instead of swallowing subsequent rows
        row[row.length - 1] += '"';
        rowHadStrayQuote = true;
        strayQuotes.push({ line: currentLine, column: row.length });
      }
    } else if (c === ',' && !inQuotes) {
      // Cell delimiter
      row.push('');
    } else if ((c === '\r' || c === '\n') && !inQuotes) {
      // Row delimiter
      if (c === '\r' && next === '\n') {
        i++; // skip \n in \r\n
      }
      result.push(row);
      rowMeta.push({
        startLine: rowStartLine,
        endLine: currentLine,
        hasStrayQuote: rowHadStrayQuote,
      });
      currentLine++;
      rowStartLine = currentLine;
      rowHadStrayQuote = false;
      row = [''];
    } else {
      // Regular character (track physical newlines inside quoted cells)
      if (c === '\n' || (c === '\r' && next !== '\n')) {
        currentLine++;
      }
      row[row.length - 1] += c;
    }
  }

  // Push the final row if it has content
  if (row.length > 1 || row[0] !== '') {
    result.push(row);
    rowMeta.push({
      startLine: rowStartLine,
      endLine: currentLine,
      hasStrayQuote: rowHadStrayQuote,
    });
  }

  const headerColCount = result[0]?.length || 0;
  const minSwallowedCommas = headerColCount >= 4 ? Math.max(3, Math.floor(headerColCount / 2)) : Infinity;
  const suspiciousMultilineRows = [];
  const columnMismatchRows = [];

  for (let idx = 1; idx < result.length; idx++) {
    const parsedRow = result[idx];
    const meta = rowMeta[idx];
    const isEmptyLine = parsedRow.length === 1 && parsedRow[0].trim() === '';
    if (isEmptyLine) continue;

    const colMismatch = headerColCount > 1 && parsedRow.length !== headerColCount;
    const preview = String(parsedRow.find(cell => cell && cell.trim()) || '').trim().slice(0, 60);

    if (colMismatch) {
      columnMismatchRows.push({
        line: meta.startLine,
        colCount: parsedRow.length,
        expectedColCount: headerColCount,
        preview,
      });
    }

    if (meta.endLine > meta.startLine) {
      const isUnclosedTrailingRow = inQuotes && idx === result.length - 1;
      const hasSwallowedCsvLine = parsedRow.some(cell => {
        if (!cell || (!cell.includes('\n') && !cell.includes('\r'))) return false;
        const lines = cell.split(/\r?\n/);
        return lines.slice(1).some(subLine => {
          if (/(?:^|,)KW_[A-Za-z0-9_]+,/i.test(subLine)) return true;
          const commaCount = (subLine.match(/,/g) || []).length;
          return commaCount >= minSwallowedCommas;
        });
      });

      if (isUnclosedTrailingRow || colMismatch || hasSwallowedCsvLine) {
        suspiciousMultilineRows.push({
          startLine: meta.startLine,
          endLine: meta.endLine,
          lineCount: meta.endLine - meta.startLine + 1,
          colCount: parsedRow.length,
          expectedColCount: headerColCount,
          preview,
        });
      }
    }
  }

  const physicalLineCount = rowMeta.length > 0 ? rowMeta[rowMeta.length - 1].endLine : 0;
  const hasSevereIssues = inQuotes || suspiciousMultilineRows.length > 0;
  const hasWarnings = hasSevereIssues || strayQuotes.length > 0 || columnMismatchRows.length > 0;

  return {
    rows: result,
    diagnostics: {
      physicalLineCount,
      parsedRowCount: result.length,
      expectedColCount: headerColCount,
      unclosedQuote: inQuotes,
      strayQuotes,
      suspiciousMultilineRows,
      columnMismatchRows,
      hasSevereIssues,
      hasWarnings,
    },
  };
}

export function parseCSV(text) {
  return parseCSVWithDiagnostics(text).rows;
}

/**
 * Finds the index of a column in headers using exact matches and fallback fuzzy keyword matches.
 * @param {string[]} headers - The CSV headers.
 * @param {string[]} exactMatches - Array of strings for exact matching.
 * @param {string[]} fuzzyKeywords - Array of substrings for fuzzy matching (case-insensitive).
 * @returns {number} The index of the matched header, or -1 if not found.
 */
export function fuzzyFindIndex(headers, exactMatches, fuzzyKeywords) {
  // 1. Exact match (case-insensitive, ignore surrounding whitespace)
  //    e.g. header "CN" must match exact keyword "cn"
  for (const match of exactMatches) {
    const target = match.trim().toLowerCase();
    const idx = headers.findIndex(h => (h || '').trim().toLowerCase() === target);
    if (idx !== -1) return idx;
  }
  // 2. Fuzzy match
  return headers.findIndex(h => {
    const lowerH = (h || '').toLowerCase();
    return fuzzyKeywords.some(kw => lowerH.includes(kw.toLowerCase()));
  });
}

/**
 * Converts a 2D array of rows to a CSV string.
 * Automatically wraps cells containing commas, quotes, or newlines in double quotes.
 * Prepends the UTF-8 Byte Order Mark (BOM) \ufeff for Excel compatibility.
 * @param {string[]} headers - The headers for the CSV file.
 * @param {string[][]} dataRows - The rows of data.
 * @returns {string} The formatted CSV string with UTF-8 BOM.
 */
export function arrayToCSV(headers, dataRows) {
  const escapeField = (val) => {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    headers.map(escapeField).join(',')
  ];
  
  dataRows.forEach(row => {
    lines.push(row.map(escapeField).join(','));
  });

  return '\ufeff' + lines.join('\r\n');
}
