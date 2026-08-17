const fs = require("fs");
const path = require("path");

function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && next === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

function escapeMd(text) {
  return String(text ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\n/g, "<br>");
}

function toMarkdownTable(rows) {
  if (!rows.length) return "";

  const maxCols = Math.max(...rows.map(r => r.length));
  const normalized = rows.map(r => {
    const copy = [...r];
    while (copy.length < maxCols) copy.push("");
    return copy;
  });

  const header = normalized[0].map(escapeMd);
  const sep = new Array(maxCols).fill("---");
  const body = normalized.slice(1).map(r => r.map(escapeMd));

  return [
    `| ${header.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...body.map(r => `| ${r.join(" | ")} |`)
  ].join("\n");
}

const input = process.argv[2];
const output = process.argv[3] || path.resolve(process.cwd(), "output.md");

if (!input) {
  console.error("用法: node csv-to-md.js input.csv [output.md]");
  process.exit(1);
}

const text = fs.readFileSync(input, "utf8");
const rows = parseCSV(text);
const md = toMarkdownTable(rows);

fs.writeFileSync(output, md, "utf8");
console.log(`已生成: ${output}`);