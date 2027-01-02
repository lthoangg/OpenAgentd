import { describe, it, expect, spyOn, mock } from "bun:test";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { fixNestedFences, MarkdownBlock, tableToMarkdown } from "@/utils/markdown";

// ---------------------------------------------------------------------------
// fixNestedFences
// ---------------------------------------------------------------------------

describe("fixNestedFences", () => {
  // ── Plain text ─────────────────────────────────────────────────────────────

  it("passes plain text through unchanged", () => {
    const input = "Hello, world!\nThis is plain text.\nNo fences here.";
    expect(fixNestedFences(input)).toBe(input);
  });

  it("does not split streaming prose that contains no fenced code", () => {
    const split = spyOn(String.prototype, "split");
    try {
      expect(fixNestedFences("A long streamed markdown response without code fences.")).toBe(
        "A long streamed markdown response without code fences.",
      );
      expect(split).not.toHaveBeenCalled();
    } finally {
      split.mockRestore();
    }
  });

  it("passes empty string through unchanged", () => {
    expect(fixNestedFences("")).toBe("");
  });

  // ── Simple fence (no nesting) ──────────────────────────────────────────────

  it("passes a simple code fence through unchanged when body has no long backtick runs", () => {
    // Body contains no backtick runs >= 3, so maxInner < openLen — no re-fencing
    const input = ["```python", "x = 1", "print(x)", "```"].join("\n");
    expect(fixNestedFences(input)).toBe(input);
  });

  it("passes a 4-backtick fence through unchanged when body has no long backtick runs", () => {
    const input = ["````js", "const x = 1;", "````"].join("\n");
    expect(fixNestedFences(input)).toBe(input);
  });

  it("preserves text before and after a simple fence", () => {
    const input = [
      "intro text",
      "```",
      "code here",
      "```",
      "outro text",
    ].join("\n");
    expect(fixNestedFences(input)).toBe(input);
  });

  // ── Unclosed fence — lines 63-65 ───────────────────────────────────────────

  it("emits unclosed fence opener as-is and continues (depth never reaches 0)", () => {
    // The opening ``` is never closed — depth stays at 1 after scanning all lines.
    // The opener line is pushed to result and i advances by 1 (lines 63-65).
    const input = ["```python", "x = 1", "y = 2"].join("\n");
    expect(fixNestedFences(input)).toBe(input);
  });

  it("emits unclosed fence opener as-is when j reaches end of lines", () => {
    // Opener with no closer at all — j hits lines.length, depth !== 0 branch fires.
    const input = "```\nsome code";
    expect(fixNestedFences(input)).toBe(input);
  });

  it("handles multiple lines after an unclosed fence opener", () => {
    // After emitting the unclosed opener, the loop continues with i++ and
    // processes the remaining lines as plain text.
    const input = ["```", "line one", "line two", "line three"].join("\n");
    expect(fixNestedFences(input)).toBe(input);
  });

  // ── Nested opener of same length — line 53 (depth++) ──────────────────────

  it("increments depth when a same-length fence with a language tag is encountered (line 53)", () => {
    // Inner ``` python (has lang tag → depth++) then bare ``` (depth--) then bare ``` (depth-- → 0).
    // Body contains no backtick runs >= openLen, so the block passes through unchanged.
    const input = [
      "```",           // outer opener, openLen=3, depth=1
      "```python",     // same length + lang → depth++ → 2  (line 53)
      "x = 1",
      "```",           // same length + no lang → depth-- → 1
      "more text",
      "```",           // same length + no lang → depth-- → 0 → break (true closer)
    ].join("\n");

    // Body = ["```python", "x = 1", "```", "more text"]
    // maxInner: longest backtick run in body = 3 (the inner ``` lines)
    // maxInner (3) >= openLen (3) → re-fence with 4 backticks
    const expected = [
      "````",          // newFence = 4 backticks
      "```python",
      "x = 1",
      "```",
      "more text",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  it("handles two nested openers of same length before closing (depth reaches 3)", () => {
    // Two same-length+lang openers push depth to 3; two bare closers bring it to 1;
    // final bare closer brings it to 0.
    const input = [
      "```",           // outer opener, depth=1
      "```md",         // same length + lang → depth=2  (line 53)
      "```js",         // same length + lang → depth=3  (line 53)
      "code",
      "```",           // bare → depth=2
      "```",           // bare → depth=1
      "```",           // bare → depth=0 → break
    ].join("\n");

    // Body = ["```md", "```js", "code", "```", "```"]
    // maxInner = 3 >= openLen 3 → re-fence with 4 backticks
    const expected = [
      "````",
      "```md",
      "```js",
      "code",
      "```",
      "```",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  // ── Re-fence with longer backtick run — lines 74-77 ───────────────────────

  it("re-fences when body contains a backtick run equal to openLen (lines 74-77)", () => {
    // Body has ``` (3 backticks) which equals openLen=3 → maxInner=3 >= 3 → re-fence with 4
    const input = [
      "```markdown",
      "Here is some code:",
      "```python",
      "print('hello')",
      "```",
      "End of example.",
      "```",
    ].join("\n");

    // The inner ```python (lang tag) → depth++; inner bare ``` → depth--; back to 1.
    // Then outer bare ``` → depth-- → 0 → break.
    // Body = ["Here is some code:", "```python", "print('hello')", "```", "End of example."]
    // maxInner = 3 (from ``` runs) >= openLen 3 → re-fence with 4 backticks
    const expected = [
      "````markdown",
      "Here is some code:",
      "```python",
      "print('hello')",
      "```",
      "End of example.",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  it("re-fences with maxInner+1 when body has a 4-backtick run inside a 3-backtick outer fence", () => {
    // Body contains ```` (4 backticks) → maxInner=4 >= openLen=3 → newFence = 5 backticks
    const input = [
      "```",
      "some text with ```` four backticks",
      "```",
    ].join("\n");

    const expected = [
      "`````",
      "some text with ```` four backticks",
      "`````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  it("re-fences with maxInner+1 when body has inline backtick runs longer than the fence", () => {
    // Body has ````` (5 backticks) → maxInner=5 >= openLen=3 → newFence = 6 backticks
    const input = [
      "```",
      "text with ````` five backticks inside",
      "```",
    ].join("\n");

    const expected = [
      "``````",
      "text with ````` five backticks inside",
      "``````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  it("preserves lang and rest on the re-fenced opener line (lines 75)", () => {
    // Verifies newFence + lang + rest is assembled correctly
    const input = [
      "```markdown extra-info",
      "```python",
      "x = 1",
      "```",
      "```",
    ].join("\n");

    // openFence="```", lang="markdown", rest=" extra-info"
    // inner ```python → depth++; inner bare ``` → depth--; outer bare ``` → depth=0 break
    // Body = ["```python", "x = 1", "```"]
    // maxInner=3 >= 3 → newFence="````"
    const expected = [
      "````markdown extra-info",
      "```python",
      "x = 1",
      "```",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  // ── Different fence lengths — no re-fencing needed ─────────────────────────

  it("does not re-fence when inner fence is shorter than outer (4 outer, 3 inner)", () => {
    // openLen=4; inner ``` has fLen=3 ≠ openLen → not counted for depth, pushed to body.
    // maxInner from body: 3 backtick run < openLen 4 → no re-fencing, passes through unchanged.
    const input = [
      "````",
      "```python",
      "x = 1",
      "```",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(input);
  });

  it("does not re-fence when body backtick runs are all shorter than openLen", () => {
    // Body has `` (2 backticks) → maxInner=2 < openLen=3 → no re-fencing
    const input = [
      "```",
      "use ``inline`` code",
      "```",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(input);
  });

  // ── Multiple separate code blocks ──────────────────────────────────────────

  it("handles multiple separate code blocks independently", () => {
    // First block: simple, no re-fencing needed.
    // Second block: body has ``` → re-fenced with 4 backticks.
    const input = [
      "```js",
      "const x = 1;",
      "```",
      "some text between",
      "```markdown",
      "```python",
      "y = 2",
      "```",
      "```",
    ].join("\n");

    // First block: body="const x = 1;" → maxInner=0 < 3 → unchanged
    // Second block: ```python (lang → depth++), bare ``` (depth--), outer bare ``` (depth=0 break)
    //   body=["```python","y = 2","```"] → maxInner=3 >= 3 → re-fence with 4
    const expected = [
      "```js",
      "const x = 1;",
      "```",
      "some text between",
      "````markdown",
      "```python",
      "y = 2",
      "```",
      "````",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(expected);
  });

  it("handles two consecutive simple blocks both passing through unchanged", () => {
    const input = [
      "```",
      "block one",
      "```",
      "```",
      "block two",
      "```",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(input);
  });

  it("handles plain text mixed with fenced blocks", () => {
    const input = [
      "Before",
      "```",
      "code",
      "```",
      "After",
    ].join("\n");

    expect(fixNestedFences(input)).toBe(input);
  });
});

// ---------------------------------------------------------------------------
// MarkdownBlock GFM tables
// ---------------------------------------------------------------------------

describe("MarkdownBlock tables", () => {
  // A wide table scrolls sideways; while its right edge cuts content off,
  // the wrap says so (the CSS fades that edge off a phone; desktop mockup 7.7).
  it("marks the scroll container while the table runs past its right edge", () => {
    render(
      <MarkdownBlock
        content={["| A | B | C |", "|---|---|---|", "| 1 | 2 | 3 |"].join("\n")}
      />,
    );
    const wrap = document.querySelector<HTMLElement>(".oa-table-wrap")!;
    Object.defineProperty(wrap, "scrollWidth", { configurable: true, get: () => 900 });
    Object.defineProperty(wrap, "clientWidth", { configurable: true, get: () => 600 });

    fireEvent.scroll(wrap);
    expect(wrap.hasAttribute("data-clipped-end")).toBe(true);

    wrap.scrollLeft = 300;
    fireEvent.scroll(wrap);
    expect(wrap.hasAttribute("data-clipped-end")).toBe(false);
  });

  it("leaves a table that fits unmarked", () => {
    render(
      <MarkdownBlock
        content={["| A | B |", "|---|---|", "| 1 | 2 |"].join("\n")}
      />,
    );
    const wrap = document.querySelector<HTMLElement>(".oa-table-wrap")!;
    Object.defineProperty(wrap, "scrollWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(wrap, "clientWidth", { configurable: true, get: () => 600 });

    fireEvent.scroll(wrap);
    expect(wrap.hasAttribute("data-clipped-end")).toBe(false);
  });

  it("wraps table in a scroll container with oa-table-wrap class", () => {
    render(
      <MarkdownBlock
        content={["| A | B |", "|---|---|", "| 1 | 2 |"].join("\n")}
      />,
    );

    const table = document.querySelector("table");
    expect(table).not.toBeNull();
    expect(table!.parentElement?.className).toContain("oa-table-wrap");
  });

  it("renders table headers and cells correctly", () => {
    render(
      <MarkdownBlock
        content={["| Name | Age |", "|------|-----|", "| Alice | 30 |"].join("\n")}
      />,
    );

    expect(screen.getByText("Name")).toBeTruthy();
    expect(screen.getByText("Age")).toBeTruthy();
    expect(screen.getByText("Alice")).toBeTruthy();
    expect(screen.getByText("30")).toBeTruthy();
  });

  it("scroll container is a direct div parent of the table", () => {
    render(
      <MarkdownBlock
        content={["| X |", "|---|", "| Y |"].join("\n")}
      />,
    );

    const wrapper = document.querySelector(".oa-table-wrap");
    expect(wrapper?.tagName.toLowerCase()).toBe("div");
    expect(wrapper?.querySelector("table")).not.toBeNull();
  });

  it("supports <br> tags inside table cells", () => {
    render(
      <MarkdownBlock
        content={[
          "| col1 |",
          "|---|",
          "| line1 <br> line2 <br/> line3 <br /> line4 |",
        ].join("\n")}
      />,
    );

    const td = document.querySelector("td");
    expect(td).not.toBeNull();
    expect(td!.querySelectorAll("br").length).toBe(3);
  });

  it("renders a copy button in the top right of the table wrap, revealed on hover, focus and touch", () => {
    render(
      <MarkdownBlock
        content={["| A | B |", "|---|---|", "| 1 | 2 |"].join("\n")}
      />,
    );

    const container = document.querySelector(".oa-table-container");
    expect(container).not.toBeNull();
    expect(container?.className.split(/\s+/)).toContain("group/table");
    expect(container?.className).toContain("relative");

    const copyBtn = screen.getByRole("button", { name: /copy table/i });
    expect(copyBtn).toBeTruthy();

    const btnContainer = copyBtn.closest(".absolute");
    expect(btnContainer).not.toBeNull();
    expect(btnContainer?.className).toContain("top-1");
    expect(btnContainer?.className).toContain("right-1");
    // Hidden at rest; hovering this table (its own named `group/table`, so a
    // hovered message row does not leak in) or focusing the button reveals
    // it. Touch has no hover, so it always shows there.
    const classes = btnContainer!.className.split(/\s+/);
    expect(classes).toContain("opacity-0");
    expect(classes).toContain("group-hover/table:opacity-100");
    expect(classes).toContain("focus-within:opacity-100");
    expect(classes).toContain("pointer-coarse:opacity-100");
    // Once shown it is fully opaque, never a partial fade (a 60% wrapper left
    // the icon at 2.4:1); the button's own muted tone is its colour.
    expect(classes.some((c) => /^(?:[\w-]+:)*opacity-(?!0$|100$)\d+$/.test(c))).toBe(false);
    expect(copyBtn.className).toContain("text-(--color-text-muted)");
    // On touch the row also names the table; a mouse never sees the name, and
    // a copied selection leaves the row out.
    const name = btnContainer!.querySelector("span")!;
    expect(name.textContent).toBe("Table");
    expect(name.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "pointer-coarse:inline"]));
    expect(btnContainer!.hasAttribute("data-copy-skip")).toBe(true);
  });

  it("keeps copy button outside the horizontal scroll container so it stays fixed during scroll", () => {
    render(
      <MarkdownBlock
        content={["| Col 1 | Col 2 | Col 3 |", "|---|---|---|", "| A | B | C |"].join("\n")}
      />,
    );

    const container = document.querySelector(".oa-table-container");
    const scrollWrap = document.querySelector(".oa-table-wrap");
    const copyBtn = screen.getByRole("button", { name: /copy table/i });
    const btnContainer = copyBtn.closest(".absolute");

    expect(container).not.toBeNull();
    expect(scrollWrap).not.toBeNull();
    expect(btnContainer).not.toBeNull();

    // Container hosts both the fixed copy button and the scrolling table wrapper
    expect(container?.contains(btnContainer!)).toBe(true);
    expect(container?.contains(scrollWrap!)).toBe(true);

    // Button is not inside the scrollable wrapper, preventing scroll drift
    expect(scrollWrap?.contains(btnContainer!)).toBe(false);
  });

  it("copies table content as formatted markdown when copy button is clicked", async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MarkdownBlock
        content={["| Name | Age |", "|---|---|", "| Alice | 30 |", "| Bob | 25 |"].join("\n")}
      />,
    );

    const copyBtn = screen.getByRole("button", { name: /copy table/i });
    fireEvent.click(copyBtn);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        ["| Name | Age |", "| --- | --- |", "| Alice | 30 |", "| Bob | 25 |"].join("\n"),
      ),
    );
    // CopyButton keeps its name and says "Copied" through its live region.
    await waitFor(() => expect(screen.getByText("Copied")).toBeTruthy());
  });

  it("copies column alignments in the separator row", async () => {
    const writeText = mock(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(
      <MarkdownBlock
        content={[
          "| Left | Center | Right | Default |",
          "|:---|:---:|---:|---|",
          "| 1 | 2 | 3 | 4 |",
        ].join("\n")}
      />,
    );

    const copyBtn = screen.getByRole("button", { name: /copy table/i });
    fireEvent.click(copyBtn);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        [
          "| Left | Center | Right | Default |",
          "| :--- | :---: | ---: | --- |",
          "| 1 | 2 | 3 | 4 |",
        ].join("\n"),
      ),
    );
  });

  it("tableToMarkdown handles cells with line breaks and empty tables", () => {
    const div = document.createElement("div");
    div.innerHTML = "<table><thead><tr><th>Col</th></tr></thead><tbody><tr><td>Line 1<br>Line 2</td></tr></tbody></table>";
    const table = div.querySelector("table")!;
    expect(tableToMarkdown(table)).toBe(
      ["| Col |", "| --- |", "| Line 1<br>Line 2 |"].join("\n"),
    );

    const emptyDiv = document.createElement("div");
    emptyDiv.innerHTML = "<table></table>";
    expect(tableToMarkdown(emptyDiv.querySelector("table")!)).toBe("");
  });
});

// ---------------------------------------------------------------------------
// MarkdownBlock code fences
// ---------------------------------------------------------------------------

describe("MarkdownBlock code fences", () => {
  it("shows the fenced language in the code block header", () => {
    render(<MarkdownBlock content={["```ts", "const answer = 42", "```"].join("\n")} />);

    expect(screen.getByText("ts")).toBeTruthy();
    expect(document.querySelector("pre")?.textContent).toContain("const answer = 42");
  });

  it("does not show a code block header for an unlabeled fence", () => {
    render(<MarkdownBlock content={["```", "plain text", "```"].join("\n")} />);

    const pre = screen.getByText("plain text").closest("pre");
    expect(pre?.previousElementSibling?.textContent).not.toBe("plain text");
  });

  it("applies token classes to a fence with a known grammar", () => {
    render(
      <MarkdownBlock content={["```python", "def go(x):", "    return None", "```"].join("\n")} />,
    );

    const pre = document.querySelector("pre");
    expect(pre?.querySelector(".th-keyword")?.textContent).toBe("def");
    expect(pre?.textContent).toContain("def go(x):");
  });

  it("renders a fence whose grammar is not registered as plain text", () => {
    render(
      <MarkdownBlock content={["```brainfuck", "++[->+<]", "```"].join("\n")} />,
    );

    const pre = document.querySelector("pre");
    expect(pre?.textContent).toBe("++[->+<]");
    expect(pre?.querySelector(".th-token")).toBeNull();
  });

  it("escapes markup in an unhighlighted fence instead of injecting it", () => {
    render(
      <MarkdownBlock
        content={["```brainfuck", '<img src=x onerror="boom">', "```"].join("\n")}
      />,
    );

    const pre = document.querySelector("pre");
    expect(pre?.querySelector("img")).toBeNull();
    expect(pre?.textContent).toBe('<img src=x onerror="boom">');
  });

  it("escapes markup inside a highlighted fence", () => {
    render(
      <MarkdownBlock
        content={["```yaml", 'key: <img src=x onerror="boom">', "```"].join("\n")}
      />,
    );

    const pre = document.querySelector("pre");
    expect(pre?.querySelector("img")).toBeNull();
    expect(pre?.textContent).toBe('key: <img src=x onerror="boom">');
  });

  it("resolves fence aliases to their grammar", () => {
    render(<MarkdownBlock content={["```py", "import os", "```"].join("\n")} />);

    expect(document.querySelector("pre .th-keyword")?.textContent).toBe("import");
  });

});
