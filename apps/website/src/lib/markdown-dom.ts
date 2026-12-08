import type { DrawStep } from "@muddown/client";

/** The elements a block has open, innermost last. */
export interface BlockCursor { root: HTMLElement; open: HTMLElement[] }

/** Applies a drawer's steps to a block. Leaf HTML comes only from the drawer, which has escaped it. */
export function applySteps(cursor: BlockCursor, steps: DrawStep[]): void {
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
    }
  }
}
