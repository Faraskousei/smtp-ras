const zlib = require("node:zlib");

const headerMap = new Map([
  ["nama", "name"],
  ["name", "name"],
  ["penerima", "name"],
  ["nama penerima", "name"],
  ["email", "email"],
  ["alamat email", "email"],
  ["kode id", "codeId"],
  ["kode-id", "codeId"],
  ["kodeid", "codeId"],
  ["code id", "codeId"],
  ["kategori", "category"],
  ["jenis dagangan", "category"],
  ["category", "category"],
  ["alamat", "address"],
  ["address", "address"],
  ["link drive", "linkDrive"],
  ["linkdrive", "linkDrive"],
  ["drive", "linkDrive"],
]);

function normalizeHeader(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, " ")
    .replace(/\s*-\s*/g, "-");
}

function mapHeader(value) {
  const normalized = normalizeHeader(value);
  return headerMap.get(normalized) || "";
}

function emptyRecipient() {
  return {
    name: "",
    email: "",
    codeId: "",
    category: "",
    address: "",
    linkDrive: "",
  };
}

function rowsToRecipients(rows) {
  const cleanRows = rows.filter((row) => row.some((cell) => String(cell || "").trim()));
  if (!cleanRows.length) return [];

  const headers = cleanRows[0].map(mapHeader);
  const hasKnownHeaders = headers.filter(Boolean).length >= 2;
  const fallbackHeaders = ["name", "email", "codeId", "category", "address", "linkDrive"];
  const keys = hasKnownHeaders ? headers : fallbackHeaders;
  const dataRows = hasKnownHeaders ? cleanRows.slice(1) : cleanRows;

  return dataRows
    .map((row) => {
      const recipient = emptyRecipient();
      keys.forEach((key, index) => {
        if (!key) return;
        recipient[key] = String(row[index] ?? "").trim();
      });
      return recipient;
    })
    .filter((recipient) => Object.values(recipient).some(Boolean));
}

function parseCsv(text) {
  const rows = [];
  let current = "";
  let row = [];
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === '"' && quoted && next === '"') {
      current += '"';
      index += 1;
      continue;
    }

    if (char === '"') {
      quoted = !quoted;
      continue;
    }

    if (char === "," && !quoted) {
      row.push(current);
      current = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(current);
      rows.push(row);
      row = [];
      current = "";
      continue;
    }

    current += char;
  }

  row.push(current);
  rows.push(row);
  return rowsToRecipients(rows);
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function columnIndex(ref) {
  const letters = String(ref || "").replace(/[^A-Z]/gi, "").toUpperCase();
  let index = 0;
  for (const letter of letters) {
    index = index * 26 + letter.charCodeAt(0) - 64;
  }
  return Math.max(0, index - 1);
}

function parseZip(buffer) {
  const entries = new Map();
  let eocd = -1;

  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }

  if (eocd === -1) {
    throw new Error("File XLSX tidak valid: ZIP directory tidak ditemukan.");
  }

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  let offset = centralOffset;

  for (let count = 0; count < totalEntries; count += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;

    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const fileName = buffer.toString("utf8", offset + 46, offset + 46 + fileNameLength).replace(/\\/g, "/");

    const localFileNameLength = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localFileNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      entries.set(fileName, compressed);
    } else if (method === 8) {
      entries.set(fileName, zlib.inflateRawSync(compressed));
    }

    offset += 46 + fileNameLength + extraLength + commentLength;
  }

  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let match;
  while ((match = siRegex.exec(xml))) {
    const item = match[1];
    const parts = [...item.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((part) => decodeXml(part[1]));
    strings.push(parts.join(""));
  }
  return strings;
}

function getFirstSheetPath(entries) {
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8");
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
  if (!workbookXml || !relsXml) return "xl/worksheets/sheet1.xml";

  const sheetMatch = workbookXml.match(/<(?:\w+:)?sheet\b[^>]*r:id="([^"]+)"/);
  const relId = sheetMatch?.[1];
  if (!relId) return "xl/worksheets/sheet1.xml";

  const relRegex = /<Relationship\b([^>]+)>/g;
  let match;
  while ((match = relRegex.exec(relsXml))) {
    const attrs = match[1];
    const id = attrs.match(/\bId="([^"]+)"/)?.[1];
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
    if (id === relId && target) {
      const cleanTarget = target.replace(/^\/+/, "");
      return cleanTarget.startsWith("xl/") ? cleanTarget : `xl/${cleanTarget}`;
    }
  }

  return "xl/worksheets/sheet1.xml";
}

function parseSheetRows(xml, sharedStrings) {
  const rows = [];
  const rowRegex = /<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(xml))) {
    const cells = [];
    const cellRegex = /<(?:\w+:)?c\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?c>/g;
    let cellMatch;

    while ((cellMatch = cellRegex.exec(rowMatch[1]))) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const ref = attrs.match(/\br="([^"]+)"/)?.[1] || "";
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "";
      const valueMatch = body.match(/<(?:\w+:)?v[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/);
      const inlineMatch = body.match(/<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/);
      const index = columnIndex(ref);
      let value = "";

      if (type === "s" && valueMatch) {
        value = sharedStrings[Number(valueMatch[1])] || "";
      } else if (type === "inlineStr" && inlineMatch) {
        value = [...inlineMatch[1].matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)]
          .map((part) => decodeXml(part[1]))
          .join("");
      } else if (valueMatch) {
        value = decodeXml(valueMatch[1]);
      }

      cells[index] = value;
    }

    rows.push(cells.map((cell) => cell ?? ""));
  }

  return rows;
}

function parseXlsx(buffer) {
  const entries = parseZip(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheetPath = getFirstSheetPath(entries);
  const sheetXml = entries.get(sheetPath)?.toString("utf8");

  if (!sheetXml) {
    throw new Error("Sheet pertama tidak ditemukan di file XLSX.");
  }

  return rowsToRecipients(parseSheetRows(sheetXml, sharedStrings));
}

function parseRecipientsFile({ fileName, contentBase64 }) {
  const buffer = Buffer.from(contentBase64 || "", "base64");
  const lowerName = String(fileName || "").toLowerCase();

  if (lowerName.endsWith(".csv")) {
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    return parseCsv(text);
  }

  if (lowerName.endsWith(".xlsx")) {
    return parseXlsx(buffer);
  }

  throw new Error("Format file harus .csv atau .xlsx.");
}

module.exports = {
  parseCsv,
  parseRecipientsFile,
  parseXlsx,
};
