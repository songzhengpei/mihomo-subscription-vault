import { describe, expect, it, vi } from "vitest";
import { sortingScript } from "../src/ui/sorting.ts";

function listFixture() {
  const rows = ["a", "b", "c"].map((slug, rowIndex) => ({
    rowIndex,
    dataset: { providerSlug: slug },
    isConnected: true,
    classList: { add: vi.fn(), remove: vi.fn() },
    parentElement: {} as { rows: unknown[] },
    getBoundingClientRect: () => ({
      top: rowIndex * 80,
      bottom: (rowIndex + 1) * 80,
    }),
  }));
  for (const row of rows) row.parentElement.rows = rows;
  const api = vi.fn().mockResolvedValue({ ok: true });
  const eventTarget = { addEventListener: vi.fn() };
  const handlers = new Map<string, (event: unknown) => void>();
  const doc = {
    addEventListener: (name: string, handler: (event: unknown) => void) =>
      handlers.set(name, handler),
  };
  const page = new Function(
    "document",
    "window",
    "byId",
    "api",
    "initial",
    "cancelAnimationFrame",
    `let cachedProviders=initial,sessionGeneration=0;
     const renderProviders=rows=>cachedProviders=rows;
     function closeMenu() {} function showToast() {} function invalidateSecondaryViews() {}
    ` +
      sortingScript +
      ";return {startProviderDrag, reorderProviders, list:()=>cachedProviders}",
  )(
    doc,
    eventTarget,
    () => eventTarget,
    api,
    rows.map((row) => ({ slug: row.dataset.providerSlug })),
    vi.fn(),
  );
  return {
    rows,
    api,
    page,
    dispatch: (name: string, event: object) => handlers.get(name)!(event),
  };
}

describe("subscription ordering", () => {
  it.each([4, 1436])("accepts a drop at x=%i in the page gutter", (clientX) => {
    const { page, rows, api, dispatch } = listFixture();
    page.startProviderDrag(rows[0]);
    const event = {
      clientX,
      clientY: 200,
      preventDefault: vi.fn(),
      dataTransfer: {},
    };
    dispatch("dragover", event);
    expect(rows[2]!.classList.add).toHaveBeenCalledWith("drop-after");
    dispatch("drop", event);
    dispatch("dragend", {});
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith("/api/providers/order", {
      method: "PUT",
      body: JSON.stringify({ slugs: ["b", "c", "a"] }),
    });
  });
  it("cancels touch sorting without committing a move", () => {
    const { page, rows, api, dispatch } = listFixture();
    page.startProviderDrag(rows[2], 7);
    dispatch("touchcancel", {});
    dispatch("touchend", { changedTouches: [{ identifier: 7, clientY: 20 }] });
    expect(api).not.toHaveBeenCalled();
  });
  it("rolls back only the order on failure, keeping newer row data", async () => {
    const { page, api } = listFixture();
    api.mockResolvedValueOnce({ ok: false });
    const pending = page.reorderProviders("c", "a");
    page.list()[0].nodeCount = 42;
    await page.reorderProviders("b", "a");
    await pending;
    expect(api).toHaveBeenCalledTimes(1);
    expect(page.list()).toEqual([
      { slug: "a" },
      { slug: "b" },
      { slug: "c", nodeCount: 42 },
    ]);
  });
});
