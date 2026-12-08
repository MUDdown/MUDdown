import type { DrawStep } from "@muddown/client";

/** The elements a block has open, innermost last. */
export interface BlockCursor { root: HTMLElement; open: HTMLElement[] }

const HEX_MARK = /^[0-9a-fA-F]{6}$/;

/**
 * Shows a message's mark on its first block, as a dot in the gutter, or takes it away for `none`.
 * `mark` has been checked by the transcript: one of MARK_NAMES or six hexadecimal digits.
 */
export function setMark(block: HTMLElement, mark: string): void {
  const first = block.firstElementChild;
  let dot = first instanceof HTMLElement && first.classList.contains("md-mark") ? first : null;
  if (mark === "none") {
    dot?.remove();
    block.removeAttribute("data-mark");
    block.style.removeProperty("--mark");
    return;
  }
  const custom = HEX_MARK.test(mark);
  const name = custom ? "marked" : mark;
  block.setAttribute("data-mark", custom ? "custom" : mark);
  if (custom) block.style.setProperty("--mark", `#${mark}`);
  else block.style.removeProperty("--mark");
  if (dot === null) {
    dot = document.createElement("span");
    dot.className = "md-mark";
    dot.setAttribute("role", "img");
    block.prepend(dot);
  }
  dot.setAttribute("aria-label", `Status: ${name}`);
  dot.setAttribute("title", name);
}

/**
 * Applies a drawer's steps to a block. Leaf HTML comes only from the drawer, which has escaped it.
 * `previous` is the message's block before this one, which a `dropPrevious` step removes its last leaf from.
 */
export function applySteps(cursor: BlockCursor, steps: DrawStep[], previous?: BlockCursor): void {
  for (const step of steps) {
    const parent = cursor.open[cursor.open.length - 1] ?? cursor.root;
    switch (step.op) {
      case "open": {
        const element = document.createElement(step.tag);
        for (const [name, value] of Object.entries(step.attrs ?? {})) element.setAttribute(name, value);
        parent.append(element);
        cursor.open.push(element);
        break;
      }
      case "close":
        cursor.open.pop();
        break;
      case "leaf":
        parent.insertAdjacentHTML("beforeend", step.html);
        break;
      case "drop":
        parent.lastChild?.remove();
        break;
      case "dropPrevious":
        if (previous !== undefined) (previous.open[previous.open.length - 1] ?? previous.root).lastChild?.remove();
        break;
    }
  }
}
