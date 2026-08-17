const fs = require("fs/promises");
const path = require("path");

const DEFAULT_SHARE_URL = "https://www.kdocs.cn/view/l/cagctbjlGpM5";
const REQUEST_TIMEOUT_MS = 30_000;

function extractShareId(input) {
  if (!input) {
    throw new Error("Missing share link.");
  }

  const trimmed = input.trim();
  const directMatch = trimmed.match(/\/(?:view\/)?l\/([^/?#]+)/i);
  if (directMatch) {
    return directMatch[1];
  }

  if (/^[A-Za-z0-9]+$/.test(trimmed)) {
    return trimmed;
  }

  throw new Error(`Unsupported KDocs share link: ${input}`);
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      accept: "application/json, text/plain, */*",
      "user-agent": "Mozilla/5.0 (Codex KDocs Exporter)",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Request failed for ${url}: ${response.status} ${response.statusText}${
        body ? `\n${body.slice(0, 500)}` : ""
      }`
    );
  }

  return response.json();
}

function decodeHtmlEntities(text) {
  const named = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };

  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const normalized = entity.toLowerCase();

    if (normalized[0] === "#") {
      const isHex = normalized[1] === "x";
      const rawValue = isHex ? normalized.slice(2) : normalized.slice(1);
      const codePoint = Number.parseInt(rawValue, isHex ? 16 : 10);
      return Number.isFinite(codePoint) ? String.fromCodePoint(codePoint) : match;
    }

    return Object.prototype.hasOwnProperty.call(named, normalized)
      ? named[normalized]
      : match;
  });
}

function normalizeText(raw) {
  if (raw == null) {
    return "";
  }

  let text = String(raw);
  text = text.replace(/\r\n?/g, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/?[^>]+>/g, "");
  text = decodeHtmlEntities(text);
  text = text.replace(/\u00a0/g, " ");
  text = text.replace(/\t/g, " ");

  const lines = text.split("\n").map((line) => line.trim());
  while (lines.length && lines[0] === "") {
    lines.shift();
  }
  while (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.join("\n");
}

function escapeInlineMarkdown(text) {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/([`*_{}\[\]()|])/g, "\\$1");
}

function escapeStructuralLine(text) {
  let escaped = escapeInlineMarkdown(text);
  escaped = escaped.replace(/^([#>+\-*])/, "\\$1");
  escaped = escaped.replace(/^(\d+)\.\s/, "$1\\. ");
  return escaped;
}

function getChildren(node) {
  return [...(node.children || []), ...(node.freeChildren || [])];
}

function renderHeader(text, level) {
  const lines = text.split("\n");
  const firstLine = lines[0] || "";
  const remainder = lines.slice(1);
  const output = [`${"#".repeat(level)} ${escapeInlineMarkdown(firstLine)}`];

  if (remainder.length) {
    output.push(remainder.map((line) => escapeStructuralLine(line)).join("  \n"));
  }

  output.push("");
  return output;
}

function renderBullet(text, depth) {
  const indent = "  ".repeat(Math.max(0, depth - 4));
  const continuationIndent = `${indent}  `;
  const lines = text.split("\n");
  const firstLine = lines[0] || "";
  const remainder = lines.slice(1);
  const bulletLines = [`${indent}- ${escapeInlineMarkdown(firstLine)}`];

  for (const line of remainder) {
    bulletLines.push(`${continuationIndent}${escapeStructuralLine(line)}`);
  }

  return bulletLines.join("  \n");
}

function renderNodes(nodes, depth, output) {
  for (const node of nodes) {
    const text = normalizeText(node.title);
    if (!text) {
      renderNodes(getChildren(node), depth + 1, output);
      continue;
    }

    if (depth <= 3) {
      output.push(...renderHeader(text, depth));
    } else {
      output.push(renderBullet(text, depth));
    }

    renderNodes(getChildren(node), depth + 1, output);

    if (depth <= 3) {
      output.push("");
    }
  }
}

function safeFileName(name) {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
}

function buildMarkdown(definition) {
  const title = normalizeText(definition.title);
  if (!title) {
    throw new Error("Mindmap definition did not contain a title.");
  }

  const output = [`# ${escapeInlineMarkdown(title)}`, ""];
  renderNodes(getChildren(definition), 2, output);

  return output.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

async function loadDefinition(shareUrl) {
  const shareId = extractShareId(shareUrl);
  const linkInfoUrl = `https://drive.kdocs.cn/api/v5/links/${shareId}?review=true`;
  const linkInfo = await fetchJson(linkInfoUrl);

  const fileId = linkInfo?.fileinfo?.id;
  const groupId = linkInfo?.fileinfo?.groupid;

  if (!fileId || !groupId) {
    throw new Error(`Could not resolve file_id/group_id from ${linkInfoUrl}`);
  }

  const definitionUrl =
    "https://wps.processon.com/wpsapi/diagrams/view/api" +
    `?file_id=${fileId}` +
    `&group_id=${groupId}` +
    "&is_recycle=false" +
    "&user_id=0" +
    "&product=kdocs_web" +
    "&platform=" +
    "&lang=zh-CN";
  const definitionResponse = await fetchJson(definitionUrl);

  if (!definitionResponse.definition) {
    throw new Error(`No definition payload found in ${definitionUrl}`);
  }

  return {
    definition: JSON.parse(definitionResponse.definition),
    meta: {
      shareId,
      fileId,
      groupId,
      title: linkInfo?.fileinfo?.fname || "",
    },
  };
}

async function main() {
  const shareUrl = process.argv[2] || DEFAULT_SHARE_URL;
  const { definition, meta } = await loadDefinition(shareUrl);
  const markdown = buildMarkdown(definition);
  const title = normalizeText(definition.title);
  const outputPath =
    process.argv[3] ||
    path.resolve(process.cwd(), "exports", `${safeFileName(title)}.md`);

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, markdown, "utf8");

  let nodeCount = 0;
  const walk = (node) => {
    nodeCount += 1;
    for (const child of getChildren(node)) {
      walk(child);
    }
  };
  walk(definition);

  console.log(
    JSON.stringify(
      {
        shareUrl,
        shareId: meta.shareId,
        fileId: meta.fileId,
        groupId: meta.groupId,
        title,
        nodeCount,
        outputPath,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
