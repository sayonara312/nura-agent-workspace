import assert from "node:assert/strict";
import {
  isSafeHttpUrl,
  parseInlineTokens,
  parseRichBlocks,
} from "./rich-markdown";

// 1. GFM multiline table
{
  const blocks = parseRichBlocks(
    "| Chủ đề | Số tin |\n| --- | --- |\n| AI | 5 |\n| Kinh tế | 4 |",
  );
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "table");
  if (blocks[0].type === "table") {
    assert.deepEqual(blocks[0].headers, ["Chủ đề", "Số tin"]);
    assert.deepEqual(blocks[0].rows, [
      ["AI", "5"],
      ["Kinh tế", "4"],
    ]);
  }
}

// 2. Collapsed single-line table (from user screenshot)
{
  const blocks = parseRichBlocks(
    "| Chủ đề | Số tin | |---|---| | AI | 5 | | VN | 3 |",
  );
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "table");
  if (blocks[0].type === "table") {
    assert.equal(blocks[0].rows.length, 2);
  }
}

// 3. Fenced code block
{
  const blocks = parseRichBlocks("```ts\nconst x = 1;\n```");
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0], {
    type: "code",
    lang: "ts",
    code: "const x = 1;",
  });
}

// 4. Headings, blockquote, ordered & unordered lists
{
  const blocks = parseRichBlocks(
    "## Tiêu đề\n\n> Ghi chú\n\n1. Một\n2. Hai\n\n- A\n- B",
  );
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "blockquote", "list", "list"],
  );
}

// 5. Inline tokens: strong, em, code, citation (grouped/case-insensitive), badge, safe/unsafe link
{
  assert.equal(isSafeHttpUrl("https://example.com"), true);
  assert.equal(isSafeHttpUrl("http://example.com"), true);
  assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHttpUrl("data:text/html,hi"), false);

  const tokens = parseInlineTokens(
    "**Đậm** *nghiêng* `code` [c1, C2] [Chưa kiểm chứng chéo] [ok](https://example.com) [bad](javascript:alert(1))",
  );
  assert.equal(tokens.some((t) => t.type === "strong" && t.value === "Đậm"), true);
  assert.equal(tokens.some((t) => t.type === "em" && t.value === "nghiêng"), true);
  assert.equal(tokens.some((t) => t.type === "code" && t.value === "code"), true);
  assert.equal(
    tokens.filter((t) => t.type === "citation").map((t) => t.id).join(","),
    "C1,C2",
  );
  assert.equal(
    tokens.some((t) => t.type === "badge" && t.label === "Chưa kiểm chứng chéo"),
    true,
  );
  assert.equal(
    tokens.some((t) => t.type === "link" && t.href === "https://example.com"),
    true,
  );
  assert.equal(
    tokens.some((t) => t.type === "link" && t.href.startsWith("javascript:")),
    false,
  );
}

console.log("rich-markdown tests passed");
